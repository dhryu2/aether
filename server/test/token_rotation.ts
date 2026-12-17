/**
 * 액세스(15분) + 회전형 리프레시(30일) 토큰 시험(프로세스 안, 임시 데이터 폴더).
 * 로그인 쿠키 모양, 정상 회전, 유예창, 재사용 탐지, 기기 번호 유지, 종류 구분, 쿠키 우선, 로그아웃, 입구 검사.
 * 주의: config 전에 env를 세팅해야 하므로 auth 모듈은 동적 import. 값은 전부 시험용 예시.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import bcrypt from "bcryptjs";

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "aether-rotation-"));
const PW = "example-pass-A1";
process.env.AETHER_DATA_DIR = dataDir;
process.env.AETHER_AUTH_MODE = "password";
process.env.AETHER_JWT_SECRET = "test-only-mock-secret-do-not-use-in-prod-xxxxxxxx";
process.env.AETHER_PASSWORD_HASH = bcrypt.hashSync(PW, 4);
process.env.AETHER_BCRYPT_COST = "4";
delete process.env.AETHER_ALLOWED_LOGINS;
delete process.env.AETHER_ALLOWED_HOSTS;

const { config } = await import("../config");
const { authRouter } = await import("../routes/auth");
const { createAuthMiddleware, createPasswordStrategy } = await import("../middleware/auth");
const { issueSession, sessionStillValid, tokenClaims, revokeSession } = await import("../auth/jwt");
const { registerLiveStream } = await import("../auth/liveStreams");
const { grantReauth, reauthExpiresAt } = await import("../auth/reauth");
const { tokenKey } = await import("../auth/passwordHash");
const { addSubscription } = await import("../push");
const webpush = (await import("web-push")).default;
const express = (await import("express")).default;
const cookieParser = (await import("cookie-parser")).default;

const keys = webpush.generateVAPIDKeys();
process.env.AETHER_VAPID_PUBLIC = keys.publicKey;
process.env.AETHER_VAPID_PRIVATE = keys.privateKey;
let sent = 0;
(webpush as { sendNotification: unknown }).sendNotification = async () => { sent++; return {}; }; // 실제 네트워크 없음

const stateFile = path.join(dataDir, "auth-state.json");
const cfg = config as unknown as { allowedLogins: string[] };
let pass = 0, fail = 0;
function check(cond: boolean, name: string, extra = "") {
  console.log(`  ${cond ? "✅" : "❌"} ${name}${extra ? " — " + extra : ""}`);
  cond ? pass++ : fail++;
}

const app = express();
app.set("trust proxy", "loopback");
app.use(cookieParser());
app.use(express.json());
app.use("/api/auth", authRouter);
app.get("/api/protected", createAuthMiddleware(createPasswordStrategy()), (_req, res) => void res.json({ ok: true }));
const server = app.listen(0, "127.0.0.1");
await new Promise((r) => server.once("listening", r));
const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;

type Out = { status: number; cookies: string[]; json: any };
const send = async (method: string, p: string, headers: Record<string, string> = {}, body?: unknown): Promise<Out> => {
  const res = await fetch(base + p, { method, headers: { ...(body ? { "Content-Type": "application/json" } : {}), ...headers }, ...(body ? { body: JSON.stringify(body) } : {}) });
  const text = await res.text();
  let json: any; try { json = JSON.parse(text); } catch { /* 본문이 JSON이 아님 */ }
  return { status: res.status, cookies: res.headers.getSetCookie(), json };
};
const cookie = (o: Out, name: string) => o.cookies.find((c) => c.startsWith(`${name}=`));
const valueOf = (o: Out, name: string) => cookie(o, name)?.split(";")[0]!.slice(name.length + 1) ?? "";
const jar = (access?: string, refresh?: string) => ({ Cookie: [access && `aether_session=${access}`, refresh && `aether_refresh=${refresh}`].filter(Boolean).join("; ") });
const login = (headers: Record<string, string> = {}) => send("POST", "/api/auth/login", headers, { password: PW });
const refresh = (headers: Record<string, string>) => send("POST", "/api/auth/refresh", headers);
const protectedStatus = async (headers: Record<string, string>) => (await send("GET", "/api/protected", headers)).status;
const stateOf = () => JSON.parse(fs.readFileSync(stateFile, "utf8")) as { sessions: Record<string, { gen: number; refreshHash: string; prevRefreshHash?: string; prevUntil?: number }> };
const sub = (n: number) => ({ endpoint: `https://push.example.test/rot${n}`, keys: { p256dh: "example-p256dh", auth: "example-auth" } });
const subsFile = path.join(dataDir, "push-subs.json");

try {
  console.log("\n[로그인] 쿠키 두 개와 응답 본문");
  const l1 = await login();
  const ac = cookie(l1, "aether_session")!, rc = cookie(l1, "aether_refresh")!;
  check(l1.status === 200 && /Path=\/;/i.test(ac) && /Max-Age=900(;|$)/i.test(ac) && /HttpOnly/i.test(ac), "1 액세스 쿠키: path=/ Max-Age=900 HttpOnly", ac);
  check(!!rc && /Path=\/api\/auth(;|$)/i.test(rc) && /SameSite=Strict/i.test(rc) && /HttpOnly/i.test(rc), "1 리프레시 쿠키: path=/api/auth SameSite=Strict HttpOnly", rc);
  check(JSON.stringify(l1.json) === JSON.stringify({ ok: true }), "1 기본 본문은 { ok: true }뿐");
  const l1t = await login({ "X-Aether-Token-Response": "1" });
  check(typeof l1t.json?.token === "string" && typeof l1t.json?.refreshToken === "string", "1 토큰 머리글이 있으면 token·refreshToken을 싣는다");
  check(l1t.json.token === valueOf(l1t, "aether_session") && l1t.json.refreshToken === valueOf(l1t, "aether_refresh"), "1 본문 토큰이 쿠키와 같다");

  console.log("\n[회전] 정상 회전과 기기 번호 유지");
  const a0 = valueOf(l1, "aether_session"), r0 = valueOf(l1, "aether_refresh");
  const key = tokenKey((await tokenClaims(a0))!.sid);
  const idsBefore = ((await send("GET", "/api/auth/devices", jar(a0))).json.devices as { id: string; current: boolean }[]);
  check(idsBefore.some((d) => d.id === key && d.current), "2 기기 목록 id는 기기 번호의 해시", key.slice(0, 8));
  grantReauth(key); // 회전 뒤에도 유지되는지 보려고 미리 승인
  let closed = 0;
  registerLiveStream(key, () => closed++);
  addSubscription(sub(1), key);
  const rot = await refresh(jar(undefined, r0));
  const a1 = valueOf(rot, "aether_session"), r1 = valueOf(rot, "aether_refresh");
  check(rot.status === 200 && !!a1 && !!r1 && a1 !== a0 && r1 !== r0, "2 refresh는 새 쿠키 두 개를 준다");
  check(/Max-Age=900/i.test(cookie(rot, "aether_session")!) && /Path=\/api\/auth/i.test(cookie(rot, "aether_refresh")!), "2 회전 쿠키도 같은 옵션");
  check(JSON.stringify(rot.json) === JSON.stringify({ ok: true }), "2 회전 본문 기본은 { ok: true }뿐");
  check((await protectedStatus(jar(a1))) === 200, "2 새 액세스로 보호 경로 200");
  check(stateOf().sessions[key]?.gen === 2, "2 기록의 gen이 늘었다");
  const idsAfter = ((await send("GET", "/api/auth/devices", jar(a1))).json.devices as { id: string; current: boolean }[]);
  check(idsAfter.length === idsBefore.length && idsAfter.some((d) => d.id === key && d.current), "2 회전 뒤에도 기기 목록 id가 그대로");
  check((await send("GET", "/api/auth/reauth", jar(a1))).json?.verified === true && reauthExpiresAt(key) !== undefined, "5 회전 전 재확인 승인이 새 액세스로도 유효");
  check(closed === 0, "5 회전해도 열린 스트림은 닫히지 않는다");
  check(fs.readFileSync(subsFile, "utf8").includes("rot1"), "5 푸시 구독이 유지된다");
  const withHeader = await refresh({ "X-Aether-Refresh-Token": r1, "X-Aether-Token-Response": "1" });
  check(withHeader.status === 200 && typeof withHeader.json?.refreshToken === "string", "2 토큰 머리글 요청의 회전 본문에 refreshToken이 있다");
  const r2 = withHeader.json.refreshToken as string, a2 = withHeader.json.token as string;

  console.log("\n[유예창] 방금 쓴 리프레시 토큰의 재요청");
  const g = await refresh(jar(undefined, r1));
  check(g.status === 200 && !!cookie(g, "aether_session") && !!cookie(g, "aether_refresh"), "3 직전 토큰 재요청은 200, 액세스와 현재 리프레시 쿠키를 준다");
  check(valueOf(g, "aether_refresh") !== r1 && (await tokenClaims(valueOf(g, "aether_refresh")))?.jti === (await tokenClaims(r2))?.jti, "3 유예가 준 리프레시는 현재 세대 토큰과 같은 번호다");
  const gh = await refresh({ "X-Aether-Refresh-Token": r1, "X-Aether-Token-Response": "1" });
  check(gh.status === 200 && typeof gh.json?.refreshToken === "string", "3 유예 응답 본문에도 refreshToken이 있다");
  check((await protectedStatus(jar(valueOf(g, "aether_session")))) === 200, "3 유예로 받은 액세스도 통과");
  const l2 = await login();
  const ra = valueOf(l2, "aether_refresh");
  const [p1, p2] = await Promise.all([refresh(jar(undefined, ra)), refresh(jar(undefined, ra))]);
  const jtis = await Promise.all([p1, p2].map(async (x) => (await tokenClaims(valueOf(x, "aether_refresh")))?.jti));
  check(p1.status === 200 && p2.status === 200 && !!jtis[0] && jtis[0] === jtis[1] && stateOf().sessions[tokenKey((await tokenClaims(ra))!.sid)]?.gen === 2, "3 같은 토큰의 동시 요청 둘은 모두 200, 같은 현재 리프레시를 받고 회전은 한 번뿐", `${p1.status},${p2.status}`);
  const winner = valueOf(p1, "aether_refresh");
  check((await refresh(jar(undefined, winner))).status === 200, "3 동시 요청 뒤 새 리프레시 토큰은 계속 쓸 수 있다");

  console.log("\n[재사용] 유예가 지난 옛 리프레시 토큰");
  // key 기기의 현재 토큰은 r2, 직전은 r1이다. r0은 그 이전이라 유예와 무관하게 재사용이다.
  const sentBefore = sent;
  const l3 = await login(); // 다른 기기(보안 알림을 받을 구독 보유)
  const keyB = tokenKey((await tokenClaims(valueOf(l3, "aether_session")))!.sid);
  addSubscription(sub(2), keyB);
  const sentAfterLogin = sent;
  const reuse = await refresh(jar(undefined, r0)); // r0은 첫 회전 때 이미 직전 자리를 떠났다
  check(reuse.status === 401 && reuse.json?.code === "refresh_reuse", "4 두 단계 전 토큰은 401 refresh_reuse", `${reuse.status} ${reuse.json?.code}`);
  const cleared = (n: string, p: string) => reuse.cookies.some((c) => c.startsWith(`${n}=;`) && c.includes(`Path=${p}`));
  check(cleared("aether_session", "/") && cleared("aether_refresh", "/api/auth"), "4 두 쿠키를 지운다");
  check((await refresh(jar(undefined, r2))).status === 401 && (await refresh(jar(undefined, r1))).status === 401, "4 재사용 탐지 뒤 그 기기의 최신·직전 리프레시는 모두 거부");
  check((await protectedStatus(jar(a1))) === 401 && (await protectedStatus(jar(a2))) === 401, "4 그 기기의 액세스도 모두 거부");
  check(closed === 1, "4 그 기기의 열린 스트림이 즉시 닫힌다", String(closed));
  check(reauthExpiresAt(key) === undefined, "4 재확인 승인이 지워진다");
  check(!fs.readFileSync(subsFile, "utf8").includes("rot1"), "4 그 기기의 푸시 구독이 빠진다");
  check(sent === sentAfterLogin + 1 && sentBefore <= sentAfterLogin, "4 다른 기기 구독에 보안 알림이 나간다", `${sent - sentAfterLogin}건`);
  check((await protectedStatus(jar(valueOf(l3, "aether_session")))) === 200, "4 다른 기기는 영향이 없다");

  // 유예 시간이 지나면 직전 토큰도 재사용으로 본다
  const l4 = await login();
  const rb0 = valueOf(l4, "aether_refresh");
  const keyC = tokenKey((await tokenClaims(valueOf(l4, "aether_session")))!.sid);
  const rotC = await refresh(jar(undefined, rb0));
  const st = stateOf();
  st.sessions[keyC]!.prevUntil = Math.floor(Date.now() / 1000) - 1;
  fs.writeFileSync(stateFile, JSON.stringify({ ...JSON.parse(fs.readFileSync(stateFile, "utf8")), sessions: st.sessions }));
  const late = await refresh(jar(undefined, rb0));
  check(late.status === 401 && late.json?.code === "refresh_reuse", "4 유예 시간이 지난 직전 토큰은 재사용");
  check((await protectedStatus(jar(valueOf(rotC, "aether_session")))) === 401 && (await refresh(jar(undefined, valueOf(rotC, "aether_refresh")))).status === 401, "4 그 기기의 최신 액세스·리프레시도 모두 거부");

  console.log("\n[응답 유실] 회전 응답을 못 받아도 유예가 현재 토큰을 다시 준다");
  {
    const lx = await login();
    const keyX = tokenKey((await tokenClaims(valueOf(lx, "aether_session")))!.sid);
    const x0 = valueOf(lx, "aether_refresh");
    await refresh(jar(undefined, x0)); // 이 회전 응답은 버린다(gen 2)
    const gx = await refresh(jar(undefined, x0)); // 유예: 현재(gen 2) 토큰을 다시 받는다
    const x2 = valueOf(gx, "aether_refresh");
    check(gx.status === 200 && !!x2, "12 유예 재요청이 리프레시 쿠키를 준다");
    const stx = JSON.parse(fs.readFileSync(stateFile, "utf8"));
    stx.sessions[keyX].prevUntil = Math.floor(Date.now() / 1000) - 1; // 유예 시간이 지난 것으로 만든다
    fs.writeFileSync(stateFile, JSON.stringify(stx));
    const nx = await refresh(jar(undefined, x2));
    check(nx.status === 200 && stateOf().sessions[keyX]?.gen === 3, "12 유예가 준 토큰으로 유예 뒤에 갱신해도 200이고 기기는 살아 있다");
    check((await protectedStatus(jar(valueOf(nx, "aether_session")))) === 200, "12 그 기기의 액세스가 통과한다");
    const oldX = await refresh(jar(undefined, x0));
    check(oldX.status === 401 && oldX.json?.code === "refresh_reuse", "12 유예창 밖 진짜 옛 토큰은 여전히 refresh_reuse");
  }

  console.log("\n[업그레이드] 옛 형식 토큰·기록");
  {
    const { SignJWT } = await import("jose");
    const { createHmac } = await import("node:crypto");
    const { currentPasswordHash, tokenEpoch } = await import("../auth/passwordHash");
    const key = createHmac("sha256", process.env.AETHER_JWT_SECRET!).update(`${currentPasswordHash() ?? ""}\0${tokenEpoch()}`).digest();
    // typ·sid 없이 jti만 있는 옛 30일 토큰을 지금 서명 키로 서명한다.
    const legacy = await new SignJWT({ sub: "owner" }).setProtectedHeader({ alg: "HS256" }).setIssuer("aether").setAudience("aether-web")
      .setIssuedAt().setJti("legacy-jti").setExpirationTime("30d").sign(key);
    check((await protectedStatus(jar(legacy))) === 401, "13 typ·sid 없는 옛 토큰은 보호 경로 401");
    check((await refresh(jar(undefined, legacy))).status === 401, "13 옛 토큰은 refresh도 401");
    // refreshHash 없는 옛 기록: 현재 기기 기록의 해시 칸을 지우고 그 기기의 리프레시를 낸다.
    const ly = await login();
    const keyY = tokenKey((await tokenClaims(valueOf(ly, "aether_session")))!.sid);
    const sty = JSON.parse(fs.readFileSync(stateFile, "utf8"));
    delete sty.sessions[keyY].refreshHash;
    delete sty.sessions[keyY].gen;
    fs.writeFileSync(stateFile, JSON.stringify(sty));
    check((await refresh(jar(undefined, valueOf(ly, "aether_refresh")))).status === 401, "13 refreshHash 없는 옛 기록은 refresh 401");
    check((await login()).status === 200, "13 비밀번호 로그인은 정상 200");
  }

  console.log("\n[만료 액세스] 열린 스트림은 유지되고 새 요청은 거부");
  const past = Math.floor(Date.now() / 1000) - 10;
  const old = await issueSession({ accessExp: past });
  closed = 0;
  registerLiveStream(old.key, () => closed++);
  check((await protectedStatus(jar(old.access))) === 401, "6 만료된 액세스는 보호 경로 401");
  check(await sessionStillValid(old.access), "6 sessionStillValid는 만료를 보지 않고 true");
  await revokeSession(old.refresh);
  check(!(await sessionStillValid(old.access)) && closed === 1, "6 기기를 로그아웃하면 false이고 스트림이 닫힌다");

  console.log("\n[종류 구분] 액세스와 리프레시를 바꿔 내면 거부");
  const l5 = await login();
  const a5 = valueOf(l5, "aether_session"), r5 = valueOf(l5, "aether_refresh");
  check((await protectedStatus(jar(r5))) === 401, "7 리프레시를 액세스 쿠키로 내면 401");
  check((await protectedStatus({ Authorization: `Bearer ${r5}` })) === 401, "7 리프레시를 Bearer로 내면 401");
  check((await refresh(jar(undefined, a5))).status === 401, "7 액세스를 리프레시 쿠키로 내면 401");
  check((await refresh({ "X-Aether-Refresh-Token": a5 })).status === 401, "7 액세스를 리프레시 머리글로 내면 401");
  check(!(await sessionStillValid(r5)), "7 sessionStillValid도 리프레시를 거부");
  check((await refresh({})).status === 401, "7 토큰이 없으면 401");

  console.log("\n[쿠키 우선] 쿠키가 있는데 틀리면 머리글로 우회하지 않는다");
  check((await refresh({ Cookie: "aether_refresh=garbage", "X-Aether-Refresh-Token": r5 })).status === 401, "8 틀린 리프레시 쿠키 + 올바른 머리글은 401");
  check((await refresh({ "X-Aether-Refresh-Token": r5 })).status === 200, "8 쿠키 없이 머리글만이면 200");

  console.log("\n[로그아웃] 두 쿠키를 지우고 서버에서도 폐기");
  const l6 = await login();
  const a6 = valueOf(l6, "aether_session"), r6 = valueOf(l6, "aether_refresh");
  const out = await send("POST", "/api/auth/logout", jar(a6, r6));
  check(out.status === 200 && out.cookies.some((c) => c.startsWith("aether_session=;")) && out.cookies.some((c) => c.startsWith("aether_refresh=;") && c.includes("Path=/api/auth")), "9 로그아웃이 두 쿠키를 지운다");
  check((await refresh(jar(undefined, r6))).status === 401 && (await protectedStatus(jar(a6))) === 401, "9 로그아웃한 기기는 갱신도 인증도 불가");
  const l7 = await login();
  const expiredAccess = (await issueSession({ accessExp: past })).access; // 이 기기와 무관한 만료 쿠키
  const out7 = await send("POST", "/api/auth/logout", jar(expiredAccess, valueOf(l7, "aether_refresh")));
  check(out7.status === 200 && (await refresh(jar(undefined, valueOf(l7, "aether_refresh")))).status === 401, "9 만료된 액세스 쿠키가 있어도 리프레시 쿠키로 폐기된다");
  const l8 = await login();
  await send("POST", "/api/auth/logout", { "X-Aether-Refresh-Token": valueOf(l8, "aether_refresh") });
  check((await refresh(jar(undefined, valueOf(l8, "aether_refresh")))).status === 401, "9 리프레시 머리글만으로도 폐기된다");

  console.log("\n[파일] 기기 번호·토큰 번호 원문이 없다");
  {
    const l9 = await login();
    const c = (await tokenClaims(valueOf(l9, "aether_session")))!;
    const rc9 = (await tokenClaims(valueOf(l9, "aether_refresh")))!;
    const raw = fs.readFileSync(stateFile, "utf8");
    check(!raw.includes(c.sid) && !raw.includes(c.jti) && !raw.includes(rc9.jti) && raw.includes(tokenKey(c.sid)), "10 sid·jti 원문은 없고 해시만 있다");
    check(!raw.includes(valueOf(l9, "aether_session")) && !raw.includes(valueOf(l9, "aether_refresh")), "10 토큰 원문도 없다");
  }

  console.log("\n[입구] 허용 로그인 밖이면 refresh 403");
  {
    const l10 = await login();
    const r10 = valueOf(l10, "aether_refresh");
    cfg.allowedLogins = ["alice@example.com"];
    const xff = { "x-forwarded-for": "192.0.2.10" };
    check((await refresh({ ...jar(undefined, r10), ...xff })).status === 403, "11 로그인 머리글이 없으면 403");
    check((await refresh({ ...jar(undefined, r10), ...xff, "tailscale-user-login": "mallory@example.com" })).status === 403, "11 허용 밖 로그인은 403");
    check((await refresh({ ...jar(undefined, r10), ...xff, "tailscale-user-login": "Alice@Example.com" })).status === 200, "11 허용 로그인은 통과");
    cfg.allowedLogins = [];
  }
} finally {
  server.close();
  fs.rmSync(dataDir, { recursive: true, force: true });
}

console.log(`\n${pass} 통과 / ${fail} 실패`);
process.exit(fail ? 1 : 0);
