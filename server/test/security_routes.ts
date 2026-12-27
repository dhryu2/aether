/**
 * 고위험 경로의 재확인·원격 스위치, 스트림 즉시 종료, 서버 정보의 allowedRoots 시험. 임시 데이터 폴더만 쓴다.
 * 실행: tsx test/security_routes.ts
 */
import assert from "node:assert";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import express from "express";

process.env.AETHER_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "aether-security-routes-"));
const { config } = await import("../config");
const { grantReauth, clearReauth } = await import("../auth/reauth");
const { closeLiveStreamsFor, liveStreamCount } = await import("../auth/liveStreams");
const { systemRouter } = await import("../routes/system");
const { projectRouter } = await import("../routes/project");
const { terminalRouter } = await import("../routes/terminal");
const { serverTerminalRouter } = await import("../routes/serverTerminal");
const { providerCredentialsRouter } = await import("../routes/providerCredentials");
const { presenceRouter } = await import("../routes/presence");
const { sessionsRouter } = await import("../routes/sessions");

let failed = 0;
async function ok(name: string, fn: () => Promise<void> | void) {
  try { await fn(); console.log(`PASS ${name}`); } catch (e) { console.error(`FAIL ${name}\n  ${(e as Error).message}`); failed++; }
}

const app = express();
app.use(express.json());
app.use((req, _res, next) => { req.auth = { login: "owner", via: "password", tokenId: "t1" } as typeof req.auth; next(); });
app.use("/api/system", systemRouter);
app.use("/api/project", projectRouter);
app.use("/api/sessions", terminalRouter);
app.use("/api/server-terminal", serverTerminalRouter);
app.use("/api/provider-credentials", providerCredentialsRouter);
app.use("/api/presence", presenceRouter);
app.use("/api/sessions", sessionsRouter);
const server = http.createServer(app);
await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
const port = (server.address() as { port: number }).port;

function call(method: string, url: string, opts: { headers?: Record<string, string>; body?: unknown } = {}) {
  return new Promise<{ status: number; json: any }>((resolve, reject) => {
    const data = JSON.stringify(opts.body ?? {});
    const req = http.request({ host: "127.0.0.1", port, method, path: url, headers: { "content-type": "application/json", "content-length": Buffer.byteLength(data), ...opts.headers } }, (res) => {
      let text = "";
      res.on("data", (c) => (text += c));
      res.on("end", () => { let json: any = null; try { json = JSON.parse(text); } catch { /* 본문 없음 */ } resolve({ status: res.statusCode ?? 0, json }); });
    });
    req.on("error", reject);
    req.end(data);
  });
}

const cfg = config as { authMode: string; remoteShellCommands: boolean; remoteTerminal: boolean; allowedRoots: string[] };
const saved = { authMode: cfg.authMode, remoteShellCommands: cfg.remoteShellCommands, remoteTerminal: cfg.remoteTerminal, allowedRoots: cfg.allowedRoots };
const risky: [string, string][] = [
  ["POST", "/api/project/x/commands/run"],
  ["POST", "/api/sessions/x/terminal"],
  ["POST", "/api/server-terminal"],
  ["POST", "/api/system/backups/restore"],
  ["POST", "/api/system/update/install"],
  ["POST", "/api/system/remote-access"],
  ["DELETE", "/api/system/remote-access"],
  ["PUT", "/api/provider-credentials/p/api-key"],
  ["DELETE", "/api/provider-credentials/p/api-key"],
  ["PUT", "/api/provider-credentials/p/mode"],
];
// 승인 뒤에도 실제 망 설정을 바꾸는 경로는 호출하지 않는다.
const safeAfterGrant = risky.filter(([, p]) => !p.endsWith("/remote-access"));

try {
  cfg.authMode = "password";
  cfg.remoteShellCommands = true;
  cfg.remoteTerminal = true;
  clearReauth();
  await ok("승인 없으면 모든 고위험 경로가 reauth_required", async () => {
    for (const [m, p] of risky) {
      const r = await call(m, p, { body: { id: "x" } });
      assert.strictEqual(r.status, 403, `${m} ${p}`);
      assert.strictEqual(r.json?.code, "reauth_required", `${m} ${p}`);
    }
  });
  grantReauth("t1");
  await ok("승인 뒤에는 미들웨어를 통과", async () => {
    for (const [m, p] of safeAfterGrant) {
      const r = await call(m, p, { body: {} });
      assert.notStrictEqual(r.json?.code, "reauth_required", `${m} ${p}`);
    }
  });
  clearReauth();
  cfg.authMode = "off";
  await ok("off 모드는 재확인 없이 통과", async () => {
    for (const [m, p] of safeAfterGrant) {
      const r = await call(m, p, { body: {} });
      assert.notStrictEqual(r.json?.code, "reauth_required", `${m} ${p}`);
    }
  });

  // 사람 승인 없이 실행하는 권한 모드(자동·권한 무시)는 만들거나 바꿀 때 재확인이 필요하다. 수동·편집 자동 수락은 제외.
  cfg.authMode = "password";
  clearReauth();
  await ok("자동·권한 무시 모드로 바꾸거나 만들려면 재확인이 필요하다", async () => {
    for (const mode of ["auto", "full"]) {
      const change = await call("POST", "/api/sessions/x/permissions", { body: { permissionMode: mode } });
      assert.strictEqual(change.json?.code, "reauth_required", `변경 ${mode}`);
      const create = await call("POST", "/api/sessions", { body: { cwd: "/repo/alpha", permissionMode: mode } });
      assert.strictEqual(create.json?.code, "reauth_required", `생성 ${mode}`);
    }
    for (const mode of ["manual", "edits"]) {
      const r = await call("POST", "/api/sessions/x/permissions", { body: { permissionMode: mode } });
      assert.notStrictEqual(r.json?.code, "reauth_required", `수동·편집 ${mode}`);
    }
  });
  grantReauth("t1");
  await ok("재확인 뒤에는 자동·권한 무시 모드 변경이 재확인에 막히지 않는다", async () => {
    const r = await call("POST", "/api/sessions/x/permissions", { body: { permissionMode: "full" } });
    assert.notStrictEqual(r.json?.code, "reauth_required");
  });
  clearReauth();
  cfg.authMode = "off";
  await ok("off 모드는 권한 모드 변경에 재확인을 요구하지 않는다", async () => {
    const r = await call("POST", "/api/sessions/x/permissions", { body: { permissionMode: "full" } });
    assert.notStrictEqual(r.json?.code, "reauth_required");
  });

  cfg.remoteShellCommands = false;
  cfg.remoteTerminal = false;
  await ok("스위치 꺼짐 + 프록시 머리글이면 remote_disabled", async () => {
    for (const p of ["/api/project/x/commands/run", "/api/sessions/x/terminal", "/api/sessions/x/terminal/input", "/api/sessions/x/terminal/resize"]) {
      const r = await call("POST", p, { headers: { "x-forwarded-for": "203.0.113.5" }, body: {} });
      assert.strictEqual(r.status, 403, p);
      assert.strictEqual(r.json?.code, "remote_disabled", p);
    }
    // 이미 열린 터미널도 원격에서 출력을 받거나 입력할 수 없다
    const st = await call("GET", "/api/sessions/x/terminal/stream", { headers: { "x-forwarded-for": "203.0.113.5" } });
    assert.strictEqual(st.json?.code, "remote_disabled");
  });
  await ok("스위치 꺼짐이어도 직접 루프백은 통과", async () => {
    for (const p of ["/api/project/x/commands/run", "/api/sessions/x/terminal"]) {
      const r = await call("POST", p, { body: {} });
      assert.notStrictEqual(r.json?.code, "remote_disabled", p);
    }
  });

  await ok("서버 정보는 allowedRoots가 있을 때만 싣는다", async () => {
    cfg.allowedRoots = [];
    assert.ok(!("allowedRoots" in (await call("GET", "/api/system/info")).json));
    cfg.allowedRoots = ["/repo/alpha"];
    assert.deepStrictEqual((await call("GET", "/api/system/info")).json.allowedRoots, ["/repo/alpha"]);
  });

  // 스트림: 열면 등록되고, 폐기하면 응답이 끝나며, 클라이언트가 끊어도 등록이 빠진다.
  const openStream = () => new Promise<http.ClientRequest & { res: http.IncomingMessage }>((resolve, reject) => {
    const req = http.get({ host: "127.0.0.1", port, path: "/api/presence/stream" }, (res) => {
      res.once("data", () => resolve(Object.assign(req, { res })));
    });
    req.on("error", () => {});
    setTimeout(() => reject(new Error("스트림이 열리지 않음")), 3000).unref();
  });
  const until = async (cond: () => boolean) => { for (let i = 0; i < 100 && !cond(); i++) await new Promise((r) => setTimeout(r, 20)); };
  const base = liveStreamCount();
  await ok("토큰 폐기 시 스트림이 바로 끝나고 등록이 빠진다", async () => {
    const s = await openStream();
    assert.strictEqual(liveStreamCount(), base + 1);
    const ended = new Promise<void>((r) => s.res.on("end", r));
    closeLiveStreamsFor("t1");
    await ended;
    assert.strictEqual(liveStreamCount(), base);
  });
  await ok("클라이언트가 끊어도 등록이 빠진다(누수 없음)", async () => {
    const s = await openStream();
    assert.strictEqual(liveStreamCount(), base + 1);
    s.destroy();
    await until(() => liveStreamCount() === base);
    assert.strictEqual(liveStreamCount(), base);
  });
} finally {
  Object.assign(cfg, saved);
  clearReauth();
  server.close();
  server.closeAllConnections();
}
console.log(failed ? `\n${failed}개 실패` : "\n전부 통과");
process.exit(failed ? 1 : 0);
