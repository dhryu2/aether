/**
 * 외부 연결 현황과 전체 기록 내보내기. 임시 데이터 폴더만 쓰고 모델을 부르지 않는다.
 * 실행: tsx test/export_and_trust.ts
 */
import assert from "node:assert";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

process.env.AETHER_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "aether-export-"));
const ROOT = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "aether-export-root-")));
process.env.AETHER_PROJECT_ROOT = ROOT;

const express = (await import("express")).default;
const { config } = await import("../config");
const { grantReauth, clearReauth } = await import("../auth/reauth");
await (await import("./support/tempDb")).useTempDiary("export_and_trust");
const store = await import("../sessions/persistence");
const { sessionManager } = await import("../sessions/SessionManager");
const { codecFor } = await import("../providers/registry");
const { writeChannels } = await import("../notify/channels");
const { EXPORT_PAGE } = await import("../sessions/exportArchive");
const { systemRouter } = await import("../routes/system");

let failed = 0;
async function ok(name: string, fn: () => Promise<void> | void) {
  try { await fn(); console.log(`✅ ${name}`); } catch (e) { console.error(`❌ ${name}\n  ${(e as Error).message}`); failed++; }
}

const ARCHIVED_AT = 1_700_000_000_000;
const SECRETS = ["fake-resume-key-zz1", "fake-token-zz2", "fake-mcp-url-zz3", "zz4-hidden-env-value"];

function meta(id: string, extra: Record<string, unknown> = {}) {
  store.saveMeta({ id, cwd: ROOT, provider: "claude", name: id, createdAt: 1, resumeKey: SECRETS[0], token: SECRETS[1], mcpUrl: SECRETS[2], ...extra } as never);
}
const assistant = (text: string) => ({ kind: "sdk", msg: { type: "assistant", message: { role: "assistant", content: [{ type: "text", text }] } } });
const put = (id: string, seq: number, body: object) => store.appendEvent(id, { seq, ts: seq, ...body } as never);

// claude 모양: 페이지 크기를 넘는 사건, 가려진 도구 결과, 숨긴 구간
meta("plain", { hiddenRanges: [{ after: 2, until: 3 }] });
const TOTAL = EXPORT_PAGE * 2 + 7;
const filter = codecFor("claude").persistFilter();
put("plain", 1, { kind: "user_msg", text: "사람이 친 말" });
for (const [seq, msg] of [
  [2, { type: "assistant", message: { role: "assistant", content: [{ type: "tool_use", id: "t1", name: "Read", input: { file_path: `${ROOT}/.env` } }] } }],
  [3, { type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "t1", content: SECRETS[3] }] } }],
] as const) store.appendEvent("plain", filter.apply({ seq, ts: seq, kind: "sdk", msg } as never)!);
for (let seq = 4; seq < TOTAL; seq++) put("plain", seq, { kind: "user_msg", text: `m${seq}` });
put("plain", TOTAL, { kind: "status", status: "completed" }); // 턴이 닫혀 있어야 복원 때 중단 상태가 덧붙지 않는다

// codex 모양 + 보관
meta("archived", { provider: "codex", archivedAt: ARCHIVED_AT });
put("archived", 1, { kind: "user_msg", text: "보관한 말" });
put("archived", 2, { kind: "codex", msg: { method: "item/completed", params: { item: { type: "agentMessage", id: "a1", text: "보관한 답" } } } });
put("archived", 3, { kind: "questionnaire_skipped", id: "q1" });

meta("external", { isolation: { mcpServers: {} } });
put("external", 1, { kind: "user_msg", text: "격리 세션의 말" });
meta("broken", { cwd: path.join(ROOT, "없는-폴더") });
put("broken", 1, { kind: "user_msg", text: "손상 세션의 말" });
meta("answer");
put("answer", 1, { kind: "user_msg", text: "q" });
put("answer", 2, assistant("AI가 한 말"));
sessionManager.restoreFromDisk();

writeChannels({
  webhook: { enabled: true, url: "https://hook.example.test/zz-path", secretHeaderName: "X-Key", secretHeaderValue: "zz-header-value", includeBody: false },
  ntfy: { enabled: false, serverUrl: "https://ntfy.example.test", topic: "zz-topic", token: "zz-ntfy-token", includeBody: true },
});

const app = express();
app.use((req, _res, next) => { req.auth = { login: "owner", via: "password", tokenId: "t1" } as typeof req.auth; next(); });
app.use("/api/system", systemRouter);
const server = http.createServer(app);
await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/api/system`;
const cfg = config as { authMode: string };
const savedMode = cfg.authMode;

try {
  await ok("network-policy는 설정 상태만 주고 주소·토픽·토큰은 없다", async () => {
    const text = await (await fetch(`${base}/network-policy`)).text();
    const body = JSON.parse(text);
    assert.strictEqual(body.telemetry, false);
    assert.deepStrictEqual(body.externalNotify, { webhook: true, ntfy: false, includeBody: false });
    assert.strictEqual(body.webPush.enabled, false);
    assert.strictEqual(typeof body.updateCheck.enabled, "boolean");
    assert.strictEqual(typeof body.remoteAccess.tailscale, "boolean");
    assert.ok(body.providers.length >= 2);
    assert.ok(!text.includes("zz-") && !text.includes("example.test"), text);
  });

  cfg.authMode = "password";
  clearReauth();
  await ok("재확인이 없으면 403, HEAD도 헤더로 이유를 안다", async () => {
    assert.strictEqual((await fetch(`${base}/export-all`)).status, 403);
    const head = await fetch(`${base}/export-all`, { method: "HEAD" });
    assert.strictEqual(head.status, 403);
    assert.strictEqual(head.headers.get("x-aether-code"), "reauth_required");
  });

  grantReauth("t1");
  await ok("HEAD는 본문 없이 200", async () => {
    const r = await fetch(`${base}/export-all`, { method: "HEAD" });
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.headers.get("content-disposition"), null);
    assert.strictEqual(await r.text(), "");
  });

  const res = await fetch(`${base}/export-all`);
  const text = await res.text();
  await ok("내려받기 헤더와 유효한 JSON", () => {
    assert.strictEqual(res.status, 200);
    assert.strictEqual(res.headers.get("content-type"), "application/json; charset=utf-8");
    assert.match(res.headers.get("content-disposition")!, /^attachment; filename="aether-export-\d{4}-\d{2}-\d{2}\.json"$/);
    assert.strictEqual(res.headers.get("cache-control"), "no-store");
    assert.strictEqual(JSON.parse(text).formatVersion, 1);
  });
  const sessions = JSON.parse(text).sessions as { id: string; provider: string; archivedAt?: number; hiddenRanges?: unknown; error?: string; events: { seq: number; kind: string; text?: string }[] }[];
  const byId = Object.fromEntries(sessions.map((s) => [s.id, s]));
  await ok("보관 세션은 넣고 격리·손상 세션은 뺀다", () => {
    assert.deepStrictEqual(Object.keys(byId).sort(), ["answer", "archived", "plain"]);
    assert.strictEqual(byId.archived.archivedAt, ARCHIVED_AT);
    assert.strictEqual(byId.archived.provider, "codex");
    assert.ok(sessions.every((s) => !s.error));
  });
  await ok("사람 말, AI 말, 제어 사건이 들어간다", () => {
    for (const word of ["사람이 친 말", "보관한 말", "보관한 답", "AI가 한 말"]) assert.ok(text.includes(word), word);
    assert.ok(byId.archived.events.some((e) => e.kind === "questionnaire_skipped"));
    assert.ok(!text.includes('"msg"'), "원본 모양이 나갔다");
  });
  await ok("메타의 비밀과 가려진 기록은 나가지 않는다", () => {
    for (const secret of SECRETS) assert.ok(!text.includes(secret), secret);
  });
  await ok("숨긴 구간은 사건을 두고 표시한다", () => {
    assert.deepStrictEqual(byId.plain.hiddenRanges, [{ after: 2, until: 3 }]);
    assert.ok(byId.plain.events.some((e) => e.seq === 3));
  });
  await ok("페이지를 넘는 사건의 순서와 개수", () => {
    assert.deepStrictEqual(byId.plain.events.map((e) => e.seq), Array.from({ length: TOTAL }, (_, i) => i + 1));
  });
} finally {
  cfg.authMode = savedMode;
  clearReauth();
  server.closeAllConnections();
  server.close();
}
console.log(failed ? `\n${failed}개 실패` : "\n모두 통과");
process.exit(failed ? 1 : 0);
