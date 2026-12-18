/**
 * 입구 인증 시험(프로세스 안, 임시 데이터 폴더, 포트 0): 허용 로그인 교차 검증, 관리 API 루프백 제한,
 * 쿠키 전용 로그인 응답, Host·Origin 검사, 비밀번호 재확인, 열린 스트림 닫기, 기기 요약.
 * 주의: config 전에 env를 세팅해야 하므로 서버 모듈은 동적 import. 값은 전부 시험용 예시.
 */
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import bcrypt from "bcryptjs";

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "aether-entry-"));
const PW = "example-pass-A1";
process.env.AETHER_DATA_DIR = dataDir;
process.env.AETHER_AUTH_MODE = "password";
process.env.AETHER_JWT_SECRET = "test-only-mock-secret-do-not-use-in-prod-xxxxxxxx";
process.env.AETHER_PASSWORD_HASH = bcrypt.hashSync(PW, 4);
process.env.AETHER_BCRYPT_COST = "4";
delete process.env.AETHER_ALLOWED_LOGINS;
delete process.env.AETHER_ALLOWED_HOSTS;

const { config } = await import("../config");
const { authRouter, summarizeDevice } = await import("../routes/auth");
const { createAuthMiddleware, createPasswordStrategy, entryAllowed } = await import("../middleware/auth");
const { browserRequestGuard } = await import("../middleware/hardening");
const { createAdminRouter } = await import("../routes/admin");
const { signSession } = await import("../auth/jwt");
const { registerLiveStream, liveStreamCount } = await import("../auth/liveStreams");
const { revokeTokenId, revokeAllTokens, savePasswordHash, tokenKey } = await import("../auth/passwordHash");
const { tokenClaims } = await import("../auth/jwt");
const { grantReauth, reauthExpiresAt } = await import("../auth/reauth");
const express = (await import("express")).default;
const cookieParser = (await import("cookie-parser")).default;

let pass = 0, fail = 0;
function check(cond: boolean, name: string, extra = "") {
  console.log(`  ${cond ? "✅" : "❌"} ${name}${extra ? " — " + extra : ""}`);
  cond ? pass++ : fail++;
}
const cfg = config as unknown as { allowedLogins: string[]; allowedHosts: string[] };

// 서버: 실제 index.ts와 같은 순서(Host·Origin 검사 → 쿠키 → 파서 → 인증 라우터 / 게이트 뒤 보호 경로).
function mount(extraHosts: string[] = []) {
  const app = express();
  app.set("trust proxy", "loopback");
  app.use(cookieParser());
  app.use("/api", browserRequestGuard({ checkHost: true, extraHosts }));
  app.use(express.json());
  app.use("/api/auth", authRouter);
  app.get("/api/protected", createAuthMiddleware(createPasswordStrategy()), (_req, res) => void res.json({ ok: true }));
  const server = app.listen(0, "127.0.0.1");
  return server;
}
const portOf = (s: http.Server) => (s.address() as { port: number }).port;

type Res = { status: number; headers: http.IncomingHttpHeaders; json: any };
function call(port: number, method: string, p: string, headers: Record<string, string> = {}, body?: unknown): Promise<Res> {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? undefined : JSON.stringify(body);
    const h = { ...(data ? { "content-type": "application/json" } : {}), ...headers };
    const r = http.request({ host: "127.0.0.1", port, method, path: p, headers: h }, (res) => {
      let t = "";
      res.on("data", (c) => (t += c));
      res.on("end", () => { let j: any; try { j = JSON.parse(t); } catch { /* 본문이 JSON이 아님 */ } resolve({ status: res.statusCode ?? 0, headers: res.headers, json: j }); });
    });
    r.on("error", reject);
    r.end(data);
  });
}
const cookieOf = (r: Res) => (r.headers["set-cookie"]?.[0] ?? "").split(";")[0]!;

const server = mount(["aether.example.com"]);
await new Promise((r) => server.once("listening", r));
const port = portOf(server);
const login = (headers: Record<string, string> = {}, password = PW) => call(port, "POST", "/api/auth/login", headers, { password });

console.log("\n[입구] 허용 로그인 교차 검증");
{
  cfg.allowedLogins = ["alice@example.com"];
  const direct = await login();
  check(direct.status === 200, "머리글 없는 루프백 로그인은 통과");
  const cookie = cookieOf(direct);
  check((await call(port, "GET", "/api/protected", { Cookie: cookie })).status === 200, "머리글 없는 루프백 보호 경로 통과");
  const xff = { "x-forwarded-for": "192.0.2.10" };
  check((await login(xff)).status === 403, "X-Forwarded-For만 있고 로그인 머리글 없으면 로그인 403");
  check((await call(port, "GET", "/api/protected", { Cookie: cookie, ...xff })).status === 401, "같은 조건의 보호 경로는 401");
  const ok = await login({ ...xff, "tailscale-user-login": "Alice@Example.com" });
  check(ok.status === 200, "허용 로그인(대소문자 달라도) 통과");
  check((await call(port, "GET", "/api/protected", { Cookie: cookieOf(ok), ...xff, "tailscale-user-login": "ALICE@example.com" })).status === 200, "허용 로그인의 보호 경로 통과");
  check((await login({ ...xff, "tailscale-user-login": "mallory@example.com" })).status === 403, "허용 밖 로그인은 거절");
  // 자격 없는 요청은 잠금 횟수를 쓰지 못한다: 거절된 시도를 여러 번 보낸 뒤에도 정상 로그인이 된다.
  for (let i = 0; i < 8; i++) await login(xff, "wrong-password");
  check((await login()).status === 200, "거절된 요청은 시도 제한을 쓰지 않는다");
  cfg.allowedLogins = [];
}

console.log("\n[관리 API] 루프백 직접 연결만");
{
  const admin = express();
  admin.use("/api/admin", createAdminRouter("example-admin-token", { list: () => [] } as any, () => 0));
  const s = admin.listen(0, "127.0.0.1");
  await new Promise((r) => s.once("listening", r));
  const ap = portOf(s);
  const auth = { authorization: "Bearer example-admin-token" };
  check((await call(ap, "GET", "/api/admin/status", auth)).status === 200, "루프백 직접 + 올바른 토큰은 200");
  check((await call(ap, "GET", "/api/admin/status", { ...auth, "x-forwarded-for": "192.0.2.10" })).status === 403, "프록시 머리글이 있으면 올바른 토큰도 403");
  check((await call(ap, "GET", "/api/admin/status")).status === 401, "토큰이 없으면 401");
  s.close();
}

console.log("\n[응답] 토큰은 쿠키로만");
{
  const plain = await login();
  check(plain.status === 200 && plain.json?.ok === true && plain.json.token === undefined, "기본 로그인 응답에 token 없음");
  check(/HttpOnly/i.test(plain.headers["set-cookie"]?.[0] ?? ""), "Set-Cookie에 HttpOnly");
  const withToken = await login({ "x-aether-token-response": "1" });
  check(typeof withToken.json?.token === "string" && withToken.json.token.length > 10, "X-Aether-Token-Response: 1이면 token 포함");
  const fromBrowser = await login({ "x-aether-token-response": "1", "sec-fetch-site": "same-origin" });
  check(fromBrowser.status === 200 && fromBrowser.json?.token === undefined && fromBrowser.json?.refreshToken === undefined, "브라우저 요청(Sec-Fetch-Site)이면 머리글이 있어도 token 없음");
  const zero = await login({ "x-aether-token-response": "true" });
  check(zero.json?.token === undefined, "값이 정확히 1이 아니면 token 없음");
}

console.log("\n[Host·Origin] 검사");
{
  const cookie = cookieOf(await login());
  const H = (host: string, extra: Record<string, string> = {}) => ({ host, ...extra });
  const evil = await call(port, "GET", "/api/protected", { ...H("evil.example"), Cookie: cookie });
  check(evil.status === 403 && evil.json?.error === "forbidden_host", "알 수 없는 Host는 403 forbidden_host");
  check((await call(port, "GET", "/api/protected", { ...H("aether.example.com"), Cookie: cookie })).status === 200, "허용 Host 목록의 이름은 통과");
  check((await call(port, "GET", "/api/protected", { ...H("AETHER.example.com:8787"), Cookie: cookie })).status === 200, "대소문자·포트가 달라도 통과");
  const post = (headers: Record<string, string>) => call(port, "POST", "/api/auth/logout", { Cookie: cookie, ...headers });
  check((await post({ host: `127.0.0.1:${port}`, origin: `http://127.0.0.1:${port}` })).status === 200, "로컬 HTTP 같은 출처는 통과");
  check((await post({ host: `127.0.0.1:${port}`, origin: `ftp://127.0.0.1:${port}` })).json?.error === "forbidden_origin", "ftp 출처는 거절");
  const proxied = await post({ host: "aether.example.com", origin: "http://aether.example.com", "x-forwarded-proto": "https" });
  check(proxied.status === 403 && proxied.json?.error === "forbidden_origin", "HTTPS 종단 뒤 http 출처의 변경 요청은 거절");
  check((await post({ host: "aether.example.com", origin: "https://aether.example.com", "x-forwarded-proto": "https" })).status === 200, "HTTPS 종단 뒤 https 같은 출처는 통과");
}

console.log("\n[재확인] 5분 승인");
{
  const t = await call(port, "POST", "/api/auth/login", { "x-aether-token-response": "1" }, { password: PW });
  const cookie = cookieOf(t);
  const me = { Cookie: cookie };
  const soo = () => call(port, "POST", "/api/auth/devices/sign-out-others", me);
  const r0 = await soo();
  check(r0.status === 403 && r0.json?.code === "reauth_required", "승인 없이 sign-out-others는 403 reauth_required");
  const st0 = await call(port, "GET", "/api/auth/reauth", me);
  check(st0.json?.required === true && st0.json?.verified === false && st0.json?.expiresAt === undefined, "GET /reauth 승인 전 모양");
  check((await call(port, "POST", "/api/auth/reauth", me, { password: 1 })).status === 400, "문자열이 아닌 비밀번호는 400");
  check((await call(port, "POST", "/api/auth/reauth", me, { password: "wrong-password" })).status === 401, "틀린 비밀번호는 401");
  const before = Date.now();
  const good = await call(port, "POST", "/api/auth/reauth", me, { password: PW });
  const gap = Math.abs((good.json?.expiresAt ?? 0) - (before + 5 * 60 * 1000));
  check(good.status === 200 && good.json?.ok === true && gap < 5000, "맞는 비밀번호는 expiresAt≈now+5분", String(gap));
  const st1 = await call(port, "GET", "/api/auth/reauth", me);
  check(st1.json?.verified === true && typeof st1.json?.expiresAt === "number", "GET /reauth 승인 뒤 모양");
  const r1 = await soo();
  check(r1.status === 200 && r1.json?.ok === true && r1.json.token === undefined, "승인 뒤 sign-out-others 200(본문에 token 없음)");
  // 로그아웃하면 승인이 지워진다(토큰 폐기 시 clearReauth).
  const t2 = await signSession();
  const id2 = tokenKey((await tokenClaims(t2))!.sid);
  grantReauth(id2);
  revokeTokenId(id2, Math.floor(Date.now() / 1000) + 3600);
  check(reauthExpiresAt(id2) === undefined, "토큰을 폐기하면 승인도 지워진다");
}

console.log("\n[스트림] 폐기하면 열린 스트림을 닫는다");
{
  let closed = 0;
  const tA = "a".repeat(64), tB = "b".repeat(64);
  registerLiveStream(tA, () => closed++);
  registerLiveStream(tB, () => closed++);
  revokeTokenId(tA, Math.floor(Date.now() / 1000) + 3600);
  check(closed === 1 && liveStreamCount() === 1, "revokeTokenId는 그 토큰의 스트림만 닫는다");
  registerLiveStream(tA, () => closed++);
  revokeAllTokens();
  check(closed === 3 && liveStreamCount() === 0, "revokeAllTokens는 모두 닫는다");
  const offClose = registerLiveStream(undefined, () => closed++);
  registerLiveStream(tB, () => closed++);
  savePasswordHash(bcrypt.hashSync(PW, 4));
  check(closed === 4 && liveStreamCount() === 1, "savePasswordHash는 토큰 스트림을 닫고 토큰 없는(off) 스트림은 둔다");
  offClose();
  check(liveStreamCount() === 0, "해제하면 등록부가 빈다");
}

console.log("\n[입구] 직접 연결의 꾸민 머리글은 믿지 않는다");
{
  cfg.allowedLogins = ["alice@example.com"];
  const fake = (remoteAddress: string, headers: Record<string, string>) => ({ socket: { remoteAddress, remotePort: 1 }, headers }) as never;
  let asked = 0;
  const resolver = async () => { asked++; return { login: "alice@example.com" }; };
  check(!(await entryAllowed(fake("192.0.2.9", { "tailscale-user-login": "alice@example.com" }), resolver)), "tailnet 밖 직접 연결은 머리글이 맞아도 거절");
  check(asked === 0, "tailnet 밖 주소는 whois도 묻지 않는다");
  check(await entryAllowed(fake("127.0.0.1", { "x-forwarded-for": "192.0.2.9", "tailscale-user-login": "Alice@Example.com" }), resolver), "프록시 경유(루프백 소켓)는 머리글로 판정");
  check(await entryAllowed(fake("127.0.0.1", {}), resolver), "머리글 없는 루프백은 통과");
  cfg.allowedLogins = [];
}

console.log("\n[기기 요약]");
{
  check(summarizeDevice("Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Version/17.0 Mobile/15E148 Safari/604.1") === "Safari · iPhone", "Safari · iPhone");
  check(summarizeDevice("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120.0 Safari/537.36") === "Chrome · Windows", "Chrome · Windows");
  check(summarizeDevice("Mozilla/5.0 (Windows NT 10.0) AppleWebKit/537.36 Chrome/120.0 Safari/537.36 Edg/120.0") === "Edge · Windows", "Edge는 Chrome보다 먼저 판정");
  check(summarizeDevice("Mozilla/5.0 (X11; Linux x86_64; rv:120.0) Gecko/20100101 Firefox/120.0") === "Firefox · Linux", "Firefox · Linux");
  check(summarizeDevice(undefined) === "알 수 없는 기기" || summarizeDevice(undefined) === "an unknown device", "UA가 없으면 알 수 없는 기기");
  check(summarizeDevice("curl/8.0") === summarizeDevice(undefined), "알 수 없는 UA도 알 수 없는 기기");
}

server.close();
fs.rmSync(dataDir, { recursive: true, force: true });
console.log(`\n${pass} 통과 / ${fail} 실패`);
process.exit(fail ? 1 : 0);
