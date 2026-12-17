/**
 * Web Push 구독 보호와 잠금화면 미리보기 숨기기 시험. 임시 데이터 폴더만 쓴다.
 * 실행: tsx test/push_protection.ts
 */
import assert from "node:assert";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import express from "express";

process.env.AETHER_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "aether-push-protection-"));
process.env.AETHER_AUTH_MODE = "off"; // 자격 지문이 필요 없는 모드로 고정
const { config } = await import("../config");
const push = await import("../push");
const { pushRouter, validSubscription } = await import("../routes/push");

let failed = 0;
function ok(name: string, fn: () => void) {
  try { fn(); console.log(`PASS ${name}`); } catch (e) { console.error(`FAIL ${name}\n  ${(e as Error).message}`); failed++; }
}

const HOST = "https://fcm.googleapis.com/fcm/send/";
const sub = (id: string, extra: Record<string, unknown> = {}) => ({ endpoint: HOST + id, keys: { p256dh: "p-" + id, auth: "a-" + id }, ...extra });
const stored = (): any[] => JSON.parse(fs.readFileSync(path.join(config.dataDir, "push-subs.json"), "utf8"));

ok("정상 구독은 통과", () => assert.ok(validSubscription(sub("ok"))));
ok("긴 endpoint 거절", () => assert.ok(!validSubscription({ ...sub("x"), endpoint: HOST + "a".repeat(2100) })));
ok("긴 키 거절", () => {
  assert.ok(!validSubscription({ endpoint: HOST + "x", keys: { p256dh: "k".repeat(513), auth: "a" } }));
  assert.ok(!validSubscription({ endpoint: HOST + "x", keys: { p256dh: "k", auth: "a".repeat(513) } }));
});
ok("username 포함 거절", () => assert.ok(!validSubscription({ ...sub("x"), endpoint: "https://user:pw" + "@" + "fcm.googleapis.com/x" })));
ok("비표준 포트 거절, 443은 허용", () => {
  assert.ok(!validSubscription({ ...sub("x"), endpoint: "https://fcm.googleapis.com:8443/x" }));
  assert.ok(validSubscription({ ...sub("x"), endpoint: "https://fcm.googleapis.com:443/x" }));
});

ok("여분 필드는 저장하지 않는다", () => {
  push.addSubscription({ ...sub("a1"), expirationTime: 5, extra: "x", keys: { p256dh: "p", auth: "a", more: "y" } } as any, "t1");
  const s = stored().find((x) => x.endpoint === HOST + "a1");
  assert.deepStrictEqual(Object.keys(s).sort(), ["endpoint", "expirationTime", "keys", "tokenId"].sort());
  assert.deepStrictEqual(s.keys, { p256dh: "p", auth: "a" });
});

ok("같은 endpoint 재등록이면 keys를 갱신한다", () => {
  push.addSubscription(sub("a1", { keys: { p256dh: "new-p", auth: "new-a" } }) as any, "t1");
  const s = stored().filter((x) => x.endpoint === HOST + "a1");
  assert.strictEqual(s.length, 1);
  assert.deepStrictEqual(s[0].keys, { p256dh: "new-p", auth: "new-a" });
});

ok("tokenId당 2개 상한, 가장 오래된 것만 지우고 다른 기기는 남긴다", () => {
  push.addSubscription(sub("b1") as any, "t2");
  push.addSubscription(sub("a2") as any, "t1");
  push.addSubscription(sub("a3") as any, "t1");
  const eps = stored().map((x) => x.endpoint.slice(HOST.length));
  assert.deepStrictEqual(eps.filter((e) => e.startsWith("a")), ["a2", "a3"]);
  assert.ok(eps.includes("b1"));
});

ok("privacy 기본값 false, 저장 시 0600과 재읽기", () => {
  assert.strictEqual(push.getPushPrivacy().hidePreview, false);
  push.setPushPrivacy({ hidePreview: true });
  const f = path.join(config.dataDir, "push-privacy.json");
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(f, "utf8")), { hidePreview: true });
  if (process.platform !== "win32") assert.strictEqual(fs.statSync(f).mode & 0o777, 0o600);
  assert.strictEqual(push.getPushPrivacy().hidePreview, true);
});

ok("hidePreview면 payload에서 원문과 세션 이름이 사라지고 이동 정보는 남는다", () => {
  const base = { sessionId: "s1", seq: 7, title: "비밀 작업 · 권한 요청", body: "Bash · rm -rf secret" };
  for (const [kind, key] of [["permission", "permission"], ["plan", "permission"], ["question", "question"], ["done", "done"], ["failed", "attention"], ["rate_limit", "attention"], [undefined, "attention"]] as const) {
    const p = push.toBrowserPayload({ ...base, kind } as any);
    assert.ok(!JSON.stringify(p).includes("secret") && !JSON.stringify(p).includes("비밀"), String(kind));
    assert.strictEqual(p.sessionId, "s1"); assert.strictEqual(p.seq, 7); assert.strictEqual(p.tag, "s1");
    assert.ok(p.body && p.title, key);
  }
  assert.notStrictEqual(push.toBrowserPayload({ ...base, kind: "done" } as any).body, push.toBrowserPayload({ ...base, kind: "question" } as any).body);
  push.setPushPrivacy({ hidePreview: false });
  assert.strictEqual(push.toBrowserPayload(base as any).body, base.body);
});

// 라우트
const app = express();
app.use(express.json());
app.use("/api/push", pushRouter);
const server = http.createServer(app);
await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/api/push`;
const call = (m: string, p: string, body?: unknown) => fetch(base + p, { method: m, headers: { "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });

const r1 = await call("GET", "/privacy");
ok("GET /privacy", () => assert.strictEqual(r1.status, 200));
const r2 = await call("PUT", "/privacy", { hidePreview: "yes" });
ok("boolean 아니면 400", () => assert.strictEqual(r2.status, 400));
const r3 = await call("PUT", "/privacy", { hidePreview: true });
ok("PUT 저장 후 GET 반영", () => { assert.strictEqual(r3.status, 200); assert.strictEqual(push.getPushPrivacy().hidePreview, true); });
const r4 = await call("POST", "/subscribe", { subscription: { ...sub("r1"), endpoint: "https://fcm.googleapis.com:99/x" } });
ok("비표준 포트 구독은 400", () => assert.strictEqual(r4.status, 400));

server.close();
fs.rmSync(process.env.AETHER_DATA_DIR!, { recursive: true, force: true });
console.log(failed ? `실패 ${failed}건` : "모두 통과");
process.exit(failed ? 1 : 0);
