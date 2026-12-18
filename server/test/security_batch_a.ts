/**
 * 인증·첫 설정·지식툴 창구 보안 보강 시험(프로세스 안, 임시 데이터 폴더) — 모델 호출 0.
 *   첫 설정 일회용 값 검사의 경로 대소문자 우회, 로그인 도중 자격 변경, 지식툴 창구의 인증 순서,
 *   모델 환경의 비밀 변수명 대소문자.
 * 주의: config 전에 env를 세팅해야 하므로 서버 모듈은 동적 import. 값은 전부 시험용 예시.
 */
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import bcrypt from "bcryptjs";

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "aether-secbatch-"));
const HASH_A = bcrypt.hashSync("example-pass-A1", 4);
const HASH_B = bcrypt.hashSync("example-pass-B2", 4);
process.env.AETHER_DATA_DIR = dataDir;
process.env.AETHER_AUTH_MODE = "password";
process.env.AETHER_JWT_SECRET = "test-only-mock-secret-do-not-use-in-prod-xxxxxxxx";
process.env.AETHER_PASSWORD_HASH = HASH_A;
process.env.AETHER_BCRYPT_COST = "4";
delete process.env.AETHER_ALLOWED_LOGINS;

let pass = 0, fail = 0;
function check(cond: boolean, name: string, extra = "") {
  console.log(`  ${cond ? "✅" : "❌"} ${name}${extra ? " — " + extra : ""}`);
  cond ? pass++ : fail++;
}

function raw(port: number, method: string, url: string, headers: Record<string, string>, body?: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const r = http.request({ host: "127.0.0.1", port, method, path: url, headers }, (res) => { res.resume(); res.on("end", () => resolve(res.statusCode ?? 0)); });
    r.on("error", reject);
    r.end(body);
  });
}

try {
  console.log("\n[첫 설정] 경로 대소문자를 바꿔도 일회용 값 검사를 피하지 못한다");
  {
    const { createSetupApp } = await import("../setup/app");
    const d = fs.mkdtempSync(path.join(os.tmpdir(), "aether-secbatch-cfg-"));
    const paths = { configDir: d, defaultDataDir: path.join(d, "data"), configFile: path.join(d, "config.json"), envFile: path.join(d, ".env"), startLog: path.join(d, "start.log") };
    let port = 0;
    const app = createSetupApp({ setupToken: "s".repeat(64), paths, getPort: () => port, exit: () => {}, log: () => {} });
    const server = app.listen(0, "127.0.0.1");
    await new Promise((r) => server.once("listening", r));
    port = (server.address() as { port: number }).port;
    const h = { host: `127.0.0.1:${port}` };
    for (const p of ["/api/setup/defaults", "/API/setup/defaults", "/Api/Setup/Defaults"]) {
      check((await raw(port, "GET", p, h)) === 403, `토큰 없이 GET ${p}는 403`);
    }
    check((await raw(port, "GET", "/api/setup/defaults", { ...h, "x-aether-setup-token": "s".repeat(64) })) === 200, "대조군: 맞는 값이면 200");
    server.close();
  }

  console.log("\n[로그인] compare 도중 자격이 바뀌면 토큰을 주지 않는다");
  {
    const { authRouter } = await import("../routes/auth");
    const { savePasswordHash } = await import("../auth/passwordHash");
    const express = (await import("express")).default;
    const app = express();
    app.use(express.json());
    app.use("/api/auth", authRouter);
    const server = app.listen(0, "127.0.0.1");
    await new Promise((r) => server.once("listening", r));
    const port = (server.address() as { port: number }).port;
    const login = () => raw(port, "POST", "/api/auth/login", { "content-type": "application/json" }, JSON.stringify({ password: "example-pass-A1" }));
    check((await login()) === 200, "대조군: 맞는 비밀번호는 200");
    const orig = bcrypt.compare;
    (bcrypt as { compare: unknown }).compare = async (...a: Parameters<typeof orig>) => {
      const r = await orig(...a);
      savePasswordHash(HASH_B); // 검증이 끝난 직후 비밀번호가 바뀐 경우를 흉내 낸다
      return r;
    };
    check((await login()) === 401, "compare 통과 뒤 해시가 바뀌면 401");
    (bcrypt as { compare: unknown }).compare = orig;
    server.close();
  }

  console.log("\n[발급] 서명 도중 비밀번호가 바뀌어도 새 키로 토큰이 나가지 않는다");
  {
    const { issueSession, rotateRefresh, verifySession } = await import("../auth/jwt");
    const { savePasswordHash } = await import("../auth/passwordHash");
    const pending = issueSession();
    savePasswordHash(HASH_A); // 발급이 시작된 직후 비밀번호가 바뀐 경우를 흉내 낸다
    const s = await pending;
    check(!(await verifySession(s.access)), "옛 키로 서명한 액세스 토큰은 통과하지 못한다");
    check((await rotateRefresh(s.refresh)).kind === "invalid", "리프레시 토큰도 새 키로 나가지 않아 회전되지 않는다");
  }

  console.log("\n[지식툴 창구] 인증·출처 검사가 본문 읽기보다 먼저다");
  {
    const { openKnowledgeBridge } = await import("../providers/knowledgeBridge");
    const { textResult } = await import("../knowledge/types");
    const { codexServices } = await import("../providers/codex/services");
    const tool = { name: "session_search", description: "x", parameters: {}, binding: "session", autoApprove: true, handler: async () => textResult("ok") } as never;
    const b = await openKnowledgeBridge({ sessionId: "s1", cwd: dataDir, services: codexServices, tools: [tool], approve: async () => ({ allow: true }) });
    if (!b) throw new Error("창구가 열리지 않았다");
    const u = new URL(b.httpAttach.url);
    const port = Number(u.port);
    const auth = b.httpAttach.authorization;
    const json = { "content-type": "application/json" };
    const ping = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" });
    check((await raw(port, "POST", "/mcp", { ...json, authorization: auth }, ping)) === 200, "대조군: 맞는 토큰은 200");
    check((await raw(port, "POST", "/mcp", json, "{깨진 JSON")) === 401, "토큰 없이 깨진 JSON은 400이 아니라 401");
    check((await raw(port, "POST", "/mcp", json, JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }))) === 401, "토큰 없는 알림은 202가 아니라 401");
    check((await raw(port, "POST", "/mcp", { ...json, authorization: auth + "x" }, ping)) === 401, "틀린 토큰은 401");
    check((await raw(port, "POST", "/mcp", { ...json, authorization: auth, origin: "http://evil.example" }, ping)) === 403, "Origin 헤더가 있으면 403");
    check((await raw(port, "POST", "/other", { ...json, authorization: auth }, ping)) === 403, "/mcp 외 경로는 403");
    b.dispose();
  }

  console.log("\n[모델 환경] 비밀 변수명은 대소문자를 가리지 않는다");
  {
    const { isAetherSecretName } = await import("../providers/modelEnv");
    check(isAetherSecretName("AETHER_JWT_SECRET"), "대문자 비밀 이름");
    check(isAetherSecretName("Aether_Jwt_Secret"), "섞인 대소문자 비밀 이름");
    check(isAetherSecretName("aether_vapid_private"), "소문자 비밀 이름");
    check(!isAetherSecretName("AETHER_MODEL"), "설정값은 그대로");
  }
} finally {
  fs.rmSync(dataDir, { recursive: true, force: true });
}
console.log(`\n${pass} 통과 / ${fail} 실패`);
process.exit(fail ? 1 : 0);
