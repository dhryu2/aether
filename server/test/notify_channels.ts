/**
 * 외부 알림 출구(웹훅·ntfy) — 로컬 모의 서버로 실제 POST를 확인한다. 모델 호출 0.
 * 실행: tsx test/notify_channels.ts
 */
import assert from "node:assert";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import express from "express";
import type { AddressInfo } from "node:net";

process.env.AETHER_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "aether-notify-channels-"));
process.env.AETHER_AUTH_MODE = "off";
const { config } = await import("../config");
const channels = await import("../notify/channels");
const { notifyChannelsRouter } = await import("../routes/notifyChannels");
const { worthNotifying } = await import("../notify/worthNotifying");

let failed = 0;
async function ok(name: string, fn: () => unknown) {
  try { await fn(); console.log(`✅ ${name}`); } catch (e) { console.log(`❌ ${name} — ${(e as Error).message}`); failed++; }
}

type Hit = { path: string; headers: http.IncomingHttpHeaders; raw: string; body: any };
const hits: Hit[] = [];
const mock = http.createServer((req, res) => {
  let raw = "";
  req.setEncoding("utf8");
  req.on("data", (c) => (raw += c));
  req.on("end", () => {
    hits.push({ path: req.url!, headers: req.headers, raw, body: JSON.parse(raw || "null") });
    if (req.url === "/redirect") return res.writeHead(307, { location: "/hook" }).end();
    res.writeHead(req.url === "/fail" ? 500 : 200).end("x");
  });
});
const app = express();
app.use(express.json());
app.use("/api/notify-channels", notifyChannelsRouter);
const server = app.listen(0, "127.0.0.1");
mock.listen(0, "127.0.0.1");
await Promise.all([server, mock].map((s) => new Promise((r) => (s.listening ? r(null) : s.once("listening", r)))));
const base = `http://127.0.0.1:${(mock.address() as AddressInfo).port}`;
const api = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/notify-channels`;
const call = async (method: string, sub = "", body?: unknown) => {
  const res = await fetch(api + sub, { method, headers: { "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, body: (await res.json()) as any };
};

const webhook = (extra: Record<string, unknown> = {}) => ({ enabled: true, url: `${base}/hook`, secretHeaderName: "X-Secret", includeBody: false, ...extra });
const ntfy = (extra: Record<string, unknown> = {}) => ({ enabled: true, serverUrl: `${base}/sub/ntfy`, topic: "my-topic", includeBody: false, ...extra });

const intent = worthNotifying(
  { seq: 1, ts: 1, kind: "permission_request", req: { toolName: "Bash", input: { command: "echo private-argument" }, createdAt: 1 } } as never,
  [],
  { id: "s1", name: "배포 작업", providerName: "Mock" },
)!;

await ok("저장: 파일 0600, 응답에 비밀값 없음", async () => {
  const file = path.join(config.dataDir, "notify-channels.json");
  fs.writeFileSync(file, "{broken", { mode: 0o644 });
  assert.equal((await call("GET")).body.webhook.enabled, false); // 깨진 파일은 꺼진 기본값
  const put = await call("PUT", "", { webhook: webhook({ secretHeaderValue: "hook-secret" }), ntfy: ntfy({ token: "ntfy-secret" }) });
  assert.equal(put.status, 200, JSON.stringify(put.body));
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  const got = (await call("GET")).body;
  assert.ok(got.webhook.hasSecret && got.ntfy.hasSecret);
  assert.ok(!JSON.stringify([put.body, got]).includes("-secret"));
});

await ok("기본값은 이름·종류·시각만 보낸다", async () => {
  hits.length = 0;
  await channels.deliverExternalNotify(intent);
  assert.equal(hits.length, 2);
  const hook = hits.find((h) => h.path === "/hook")!;
  assert.equal(hook.headers["x-secret"], "hook-secret");
  assert.deepEqual(Object.keys(hook.body).sort(), ["at", "kind", "session"]);
  assert.deepEqual(hook.body.session, { id: "s1", name: "배포 작업" });
  const pub = hits.find((h) => h.path === "/sub/ntfy")!;
  assert.equal(pub.headers.authorization, "Bearer ntfy-secret");
  assert.equal(pub.body.topic, "my-topic");
  assert.equal(pub.body.title, "배포 작업");
  assert.match(pub.body.message, /^권한 요청 · \d{4}-/);
  for (const h of hits) assert.ok(!(h.raw + JSON.stringify(h.headers)).includes("private-argument"));
});

await ok("비밀값 칸이 없으면 유지하고, includeBody를 켜면 본문을 싣는다", async () => {
  const put = await call("PUT", "", { webhook: webhook({ includeBody: true }), ntfy: ntfy({ includeBody: true }) });
  assert.equal(put.status, 200, JSON.stringify(put.body));
  hits.length = 0;
  await channels.deliverExternalNotify(intent);
  assert.equal(hits.length, 2);
  for (const h of hits) assert.ok(h.raw.includes("private-argument"));
  assert.equal(hits.find((h) => h.path === "/hook")!.headers["x-secret"], "hook-secret");
});

await ok("보낼 서버가 바뀌면 비밀값을 유지하지 않는다", async () => {
  for (const body of [
    { webhook: webhook({ url: "https://other.example.com/hook" }), ntfy: ntfy() },
    { webhook: webhook(), ntfy: ntfy({ serverUrl: "https://other.example.com" }) },
  ]) assert.equal((await call("PUT", "", body)).status, 400);
  assert.equal(channels.readChannels().webhook.url, `${base}/hook`);
});

await ok("잘못된 주소·메타데이터 주소·헤더·토픽을 거절한다", async () => {
  const bad = [
    "ftp://example.com", "not a url", "http://user:pw" + "@" + "example.com",
    "http://169.254.169.254/latest", "http://2852039166/", "http://0xa9fea9fe/", "http://[::ffff:169.254.169.254]/",
    "http://[fe80::1]/", "http://[fd00:ec2::254]/", "http://metadata.google.internal./",
  ];
  for (const url of bad) {
    const res = await call("PUT", "", { webhook: webhook({ url, secretHeaderValue: "v" }), ntfy: ntfy() });
    assert.equal(res.status, 400, url);
    assert.equal(res.body.channel, "webhook", url);
  }
  for (const patch of [{ secretHeaderName: "Host" }, { secretHeaderName: "a b" }, { secretHeaderValue: "a\r\nb" }, { url: "" }]) {
    assert.equal((await call("PUT", "", { webhook: webhook(patch), ntfy: ntfy() })).status, 400, JSON.stringify(patch));
  }
  assert.equal((await call("PUT", "", { webhook: webhook(), ntfy: ntfy({ topic: "a/b" }) })).status, 400);
});

await ok("빈 문자열은 비밀값을 지운다", async () => {
  const put = await call("PUT", "", { webhook: webhook({ secretHeaderName: "", secretHeaderValue: "" }), ntfy: ntfy({ token: "" }) });
  assert.equal(put.status, 200, JSON.stringify(put.body));
  assert.ok(!put.body.webhook.hasSecret && !put.body.ntfy.hasSecret);
});

await ok("리다이렉트를 따라가지 않고, 한 출구 실패가 다른 출구를 막지 않는다", async () => {
  await call("PUT", "", { webhook: webhook({ url: `${base}/redirect`, secretHeaderName: "" }), ntfy: ntfy() });
  hits.length = 0;
  await channels.deliverExternalNotify(intent);
  assert.deepEqual(hits.map((h) => h.path).sort(), ["/redirect", "/sub/ntfy"]);
  const res = await call("POST", "/test", { channel: "webhook" });
  assert.deepEqual([res.body.ok, typeof res.body.reason], [false, "string"]);
});

await ok("시험 전송은 꺼져 있어도 저장된 주소로 보내고, 실패 이유를 돌려준다", async () => {
  await call("PUT", "", { webhook: webhook({ enabled: false, url: `${base}/fail`, secretHeaderName: "" }), ntfy: ntfy({ enabled: false }) });
  hits.length = 0;
  await channels.deliverExternalNotify(intent);
  assert.equal(hits.length, 0);
  assert.deepEqual((await call("POST", "/test", { channel: "ntfy", serverUrl: "https://other.example.com" })).body, { ok: true });
  assert.match((await call("POST", "/test", { channel: "webhook" })).body.reason, /500/);
  assert.equal(hits.length, 2);
  assert.equal((await call("POST", "/test", { channel: "nope" })).status, 400);
});

server.close();
mock.close();
console.log(failed ? `❌ 실패 ${failed}건` : "✅ 모두 통과");
process.exit(failed ? 1 : 0);
