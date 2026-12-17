/**
 * 자격 폐기 시험(프로세스 안, 임시 데이터 폴더): 서명 키가 비밀번호 해시와 세대 값에 묶이는지,
 * 로그아웃한 토큰만 폐기되는지, 열린 SSE 스트림이 자격이 사라지면 닫히는지, 옛 푸시 구독이 탈락하는지.
 * 주의: config 전에 env를 세팅해야 하므로 auth 모듈은 동적 import. 값은 전부 시험용 예시.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import bcrypt from "bcryptjs";

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "aether-revoke-"));
const HASH_A = bcrypt.hashSync("example-pass-A1", 4);
const HASH_B = bcrypt.hashSync("example-pass-B2", 4);
process.env.AETHER_DATA_DIR = dataDir;
process.env.AETHER_AUTH_MODE = "password";
process.env.AETHER_JWT_SECRET = "test-only-mock-secret-do-not-use-in-prod-xxxxxxxx";
process.env.AETHER_PASSWORD_HASH = HASH_A;
process.env.AETHER_BCRYPT_COST = "4";
delete process.env.AETHER_ALLOWED_LOGINS;

const { signSession, verifySession, revokeSession, tokenClaims, knownDeviceKey, issueSession } = await import("../auth/jwt");
const { savePasswordHash, currentPasswordHash, revokeTokenId, isTokenRevoked, tokenKey, noteTokenIssued, noteSessionSeen, listSessions } = await import("../auth/passwordHash");
const { createHmac, randomUUID } = await import("node:crypto");
const { SignJWT } = await import("jose");

const stateFile = path.join(dataDir, "auth-state.json");
const pwFile = path.join(dataDir, "auth-password.json");
let pass = 0, fail = 0;
function check(cond: boolean, name: string, extra = "") {
  console.log(`  ${cond ? "✅" : "❌"} ${name}${extra ? " — " + extra : ""}`);
  cond ? pass++ : fail++;
}
const clean = () => {
  for (const f of [stateFile, pwFile]) fs.rmSync(f, { recursive: true, force: true });
  process.env.AETHER_PASSWORD_HASH = HASH_A;
};
const epochOf = () => JSON.parse(fs.readFileSync(stateFile, "utf8")).epoch as string;
const keyOf = async (t: string) => tokenKey((await tokenClaims(t))!.sid);
/** 서버 파일과 .env만 읽은 상대가 만든 토큰(발급 목록에는 없다). jwt.ts와 같은 방식으로 서명 키를 만든다. */
const forge = async (sid: string, exp: string | number = "30d", secretText = process.env.AETHER_JWT_SECRET!) => {
  const key = createHmac("sha256", secretText).update(`${currentPasswordHash() ?? ""}\0${epochOf()}`).digest();
  return new SignJWT({ sub: "owner", typ: "access", sid }).setProtectedHeader({ alg: "HS256" }).setIssuer("aether").setAudience("aether-web")
    .setIssuedAt().setJti(randomUUID()).setExpirationTime(exp).sign(key);
};

try {
  console.log("\n[키 묶기] 서명 키는 비밀번호 해시와 세대 값에 묶인다");
  clean();
  {
    const t0 = await signSession();
    check(await verifySession(t0), "대조군: 발급한 토큰은 통과");
    process.env.AETHER_PASSWORD_HASH = HASH_B;
    check(!(await verifySession(t0)), "1 .env 해시를 바꾸면 옛 토큰 거부");
  }
  clean();
  {
    const t0 = await signSession();
    savePasswordHash(HASH_B);
    check(!(await verifySession(t0)), "2 비밀번호를 저장하면 옛 토큰 거부");
    const t1 = await signSession();
    check(await verifySession(t1), "2 새 토큰은 통과");
    fs.rmSync(pwFile);
    check(!(await verifySession(t0)), "2 저장 파일을 지워도 옛 토큰은 되살아나지 않는다");
    check(!(await verifySession(t1)), "2 지운 뒤엔 저장 때 발급한 토큰도 거부(해시가 바뀜)");
    fs.rmSync(stateFile);
    check(!(await verifySession(t0)), "3 상태 파일까지 지워도 옛 토큰은 거부(세대 값이 새로 생김)");
  }
  clean();
  {
    const t0 = await signSession();
    fs.writeFileSync(pwFile, "{깨짐");
    check(currentPasswordHash() === undefined, "4 깨진 저장 파일이면 해시를 읽지 못한 것으로 본다(env로 넘어가지 않음)");
    check(!(await verifySession(t0)), "4 그때 옛 토큰은 거부");
  }
  clean();
  {
    const t0 = await signSession();
    fs.writeFileSync(stateFile, "{깨짐");
    check(!(await verifySession(t0)), "5 상태 파일이 깨져도 throw 없이 거부");
    const t1 = await signSession();
    check(await verifySession(t1), "5 새 로그인 토큰은 통과(상태 파일이 새로 생김)");
  }
  clean();
  {
    const t0 = await signSession();
    fs.rmSync(stateFile);
    fs.mkdirSync(stateFile);
    check(!(await verifySession(t0)), "6 상태 파일 자리가 폴더면 검증은 거부");
    check(await signSession().then(() => false, () => true), "6 그때 발급은 거부(reject)");
    fs.rmSync(stateFile, { recursive: true });
  }
  clean();
  {
    const t0 = await signSession();
    const before = epochOf();
    fs.mkdirSync(pwFile);
    let threw = false;
    try { savePasswordHash(HASH_B); } catch { threw = true; }
    check(threw && epochOf() !== before, "7 해시 쓰기가 실패해도 세대 값은 먼저 바뀐다");
    fs.rmSync(pwFile, { recursive: true });
    check(!(await verifySession(t0)), "7 그때 옛 토큰은 거부");
  }

  console.log("\n[폐기] 로그아웃한 토큰만 무효");
  clean();
  {
    const t = await signSession();
    const t2 = await signSession();
    revokeTokenId("expired-example", Math.floor(Date.now() / 1000) - 10);
    await revokeSession(t);
    check(!(await verifySession(t)) && (await verifySession(t2)), "8 폐기한 토큰만 거부하고 같은 때 발급한 다른 토큰은 통과");
    const before = fs.readFileSync(stateFile, "utf8");
    await revokeSession("not-a-token");
    await revokeSession(t2.slice(0, -3) + "AAA");
    check(fs.readFileSync(stateFile, "utf8") === before, "8 위조 문자열은 파일을 바꾸지 못한다");
    check(!isTokenRevoked("expired-example") && !before.includes("expired-example"), "8 만료 지난 항목은 정리된다");
  }

  console.log("\n[발급 목록] 서버가 발급한 토큰만 통과한다");
  clean();
  {
    const real = await signSession();
    const forged = await forge(randomUUID());
    check(!(await verifySession(forged)), "L1 파일과 서명 재료만으로 만든 토큰은 거부");
    const knownKey = Object.keys(JSON.parse(fs.readFileSync(stateFile, "utf8")).sessions)[0]!;
    check(!(await verifySession(await forge(knownKey))), "L2 목록에 적힌 해시 값을 번호로 넣은 토큰도 거부");
    check(await verifySession(real), "L3 signSession이 만든 토큰은 통과");
    const raw = fs.readFileSync(stateFile, "utf8");
    check(!raw.includes((await tokenClaims(real))!.sid) && !raw.includes((await tokenClaims(real))!.jti) && raw.includes(await keyOf(real)), "L3 파일에는 기기 번호·토큰 번호가 아니라 해시만 있다");
    const id = listSessions()[0]!.id;
    revokeTokenId(id, Math.floor(Date.now() / 1000) + 3600);
    check(!(await verifySession(real)), "L4 기기 목록 id로 폐기하면 거부");
    const again = await signSession();
    await revokeSession(again);
    check(!(await verifySession(again)), "L4 revokeSession으로 폐기해도 거부");
    check(!(await verifySession(await forge("no-record", "30d", "other-secret-other-secret-other-secret-xx"))), "L5 다른 시크릿으로 서명한 토큰은 거부");
    const before = fs.readFileSync(stateFile, "utf8");
    noteSessionSeen(tokenKey("unknown"), "UA");
    check(fs.readFileSync(stateFile, "utf8") === before, "L6 noteSessionSeen은 모르는 키로 새 기록을 만들지 않는다");
    fs.writeFileSync(stateFile, JSON.stringify({ epoch: epochOf(), revoked: {}, sessions: { "raw-jti": { iat: 1, exp: 9999999999, seen: 1 } } }));
    check(listSessions().length === 0, "L7 해시 모양이 아닌 옛 형식 기록은 버린다");
    // 알려진 기기 판정: 만료돼도 목록에 있으면 알려진 기기, 위조·폐기는 아니다
    const past = Math.floor(Date.now() / 1000) - 10;
    const expired = await signSession(past);
    const ek = await keyOf(expired);
    check((await knownDeviceKey(expired)) === ek && !(await verifySession(expired)), "L8 만료돼도 목록에 있으면 알려진 기기, 인증은 거부");
    check((await knownDeviceKey(await forge(randomUUID(), past))) === undefined, "L8 서명이 맞아도 목록에 없으면 알려진 기기가 아니다");
    check((await knownDeviceKey(expired.slice(0, -3) + "AAA")) === undefined, "L8 변조 토큰은 알려진 기기가 아니다");
    await signSession(); // 새 발급이 정리를 돌려도(400일 안) 만료 항목은 남는다
    check((await knownDeviceKey(expired)) === ek, "L9 만료 항목은 쿠키 수명(400일) 동안 남는다");
    const old = Math.floor(Date.now() / 1000) - 401 * 24 * 3600;
    noteTokenIssued(tokenKey("example-ancient"), old - 100, old, tokenKey("example-ancient-refresh"));
    await signSession();
    check(!fs.readFileSync(stateFile, "utf8").includes(tokenKey("example-ancient")), "L9 400일이 지난 항목은 정리된다");
  }

  console.log("\n[SSE] 자격이 사라지면 열린 스트림이 닫힌다");
  const { useTempDiary } = await import("./support/tempDb");
  const tempDb = await useTempDiary("revoke");
  const { config } = await import("../config");
  const { createAuthMiddleware, createOffStrategy, createPasswordStrategy } = await import("../middleware/auth");
  const { sessionManager } = await import("../sessions/SessionManager");
  const { streamRouter } = await import("../routes/stream");
  const { presenceRouter } = await import("../routes/presence");
  const { MOCK_PROVIDER, mockEntry } = await import("./support/mockProvider");
  const { __registerProviderForTest } = await import("../providers/registry");
  const unregister = __registerProviderForTest(mockEntry);
  const express = (await import("express")).default;
  const cookieParser = (await import("cookie-parser")).default;
  (config as { heartbeatMs: number }).heartbeatMs = 50; // 심장박동마다 자격을 다시 본다

  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const live = sessionManager.create({ cwd: config.projectRootReal ?? config.projectRoot, provider: MOCK_PROVIDER });
  const mount = (strategy: any) => {
    const app = express();
    app.use(cookieParser());
    app.use(createAuthMiddleware(strategy));
    app.use("/api/sessions", streamRouter);
    app.use("/api/presence", presenceRouter);
    const server = app.listen(0);
    return new Promise<{ base: string; server: typeof server }>((resolve) =>
      server.once("listening", () => resolve({ base: `http://127.0.0.1:${(server.address() as { port: number }).port}`, server })));
  };
  const paths = [`/api/sessions/${live.id}/stream?since=0`, "/api/presence/stream"];
  const aborts: AbortController[] = [];
  const openStream = async (base: string, p: string, token?: string) => {
    const ac = new AbortController();
    aborts.push(ac);
    const res = await fetch(base + p, { headers: token ? { Cookie: `aether_session=${token}` } : {}, signal: ac.signal });
    const reader = res.body!.getReader();
    const done = (async () => { try { while (!(await reader.read()).done); return true; } catch { return true; } })();
    return { status: res.status, closedWithin: (ms: number) => Promise.race([done, sleep(ms).then(() => false)]) };
  };
  try {
    const pw = await mount(createPasswordStrategy());
    clean();
    {
      const t = await signSession();
      const hs = await Promise.all(paths.map((p) => openStream(pw.base, p, t)));
      check(hs.every((h) => h.status === 200), "S0 유효 토큰으로 세 스트림이 열린다");
      savePasswordHash(HASH_B);
      const closed = await Promise.all(hs.map((h) => h.closedWithin(2000)));
      check(closed.every(Boolean), "S1 비밀번호를 바꾸면 세 스트림이 모두 닫힌다", closed.join(","));
    }
    clean();
    {
      const t = await signSession();
      const t2 = await signSession();
      const hs = await Promise.all(paths.map((p) => openStream(pw.base, p, t)));
      const other = await openStream(pw.base, paths[1]!, t2);
      await revokeSession(t);
      const closed = await Promise.all(hs.map((h) => h.closedWithin(2000)));
      check(closed.every(Boolean), "S2 로그아웃한 토큰의 스트림은 닫힌다", closed.join(","));
      check(!(await other.closedWithin(500)), "S2 같은 때 연 다른 토큰의 스트림은 유지");
    }
    clean();
    {
      // 액세스 만료(15분)로는 스트림을 끊지 않고, 기기 기록(리프레시 만료)이 끝나면 끊는다.
      const t = (await issueSession({ refreshExp: Math.floor(Date.now() / 1000) + 1 })).access;
      const hs = await Promise.all(paths.map((p) => openStream(pw.base, p, t)));
      const closed = await Promise.all(hs.map((h) => h.closedWithin(3500)));
      check(hs.every((h) => h.status === 200) && closed.every(Boolean), "S3 리프레시 만료로 기기 기록이 끝나면 스트림이 닫힌다", closed.join(","));
    }
    const off = await mount(createOffStrategy());
    {
      const hs = await Promise.all(paths.map((p) => openStream(off.base, p)));
      savePasswordHash(HASH_B);
      const closed = await Promise.all(hs.map((h) => h.closedWithin(500)));
      check(!closed.some(Boolean), "S4 인증 off 스트림은 비밀번호가 바뀌어도 유지");
    }
    pw.server.close(); off.server.close();
  } finally {
    for (const ac of aborts) ac.abort();
    sessionManager.delete(live.id);
    unregister();
    tempDb.dispose();
  }

  console.log("\n[푸시] 자격이 바뀌면 옛 구독으로 보내지 않는다");
  {
    const webpush = (await import("web-push")).default;
    const keys = webpush.generateVAPIDKeys();
    process.env.AETHER_VAPID_PUBLIC = keys.publicKey;
    process.env.AETHER_VAPID_PRIVATE = keys.privateKey;
    let sent = 0;
    (webpush as { sendNotification: unknown }).sendNotification = async () => { sent++; return {}; }; // 실제 네트워크 없음
    const { addSubscription, notifyPush, removeSubscription } = await import("../push");
    const { config } = await import("../config");
    const sub = (n: number) => ({ endpoint: `https://push.example.test/${n}`, keys: { p256dh: "example-p256dh", auth: "example-auth" } });
    const payload = { title: "t", body: "b", sessionId: "s" };
    const subsFile = path.join(dataDir, "push-subs.json");
    clean();
    addSubscription(sub(1), await keyOf(await signSession()));
    check(notifyPush(payload).attempted === 1, "P0 구독 추가 뒤 전송 시도 1");
    savePasswordHash(HASH_B);
    const after = notifyPush(payload);
    check(after.attempted === 0 && after.reason === "no-subscribers", "P1 비밀번호를 바꾸면 옛 구독으로 보내지 않는다", JSON.stringify(after));
    check(!fs.readFileSync(subsFile, "utf8").includes("push.example.test/1"), "P2 탈락한 구독은 저장 파일에서도 빠진다");
    addSubscription(sub(1), await keyOf(await signSession()));
    check(notifyPush(payload).attempted === 1, "P3 같은 endpoint를 다시 등록하면 새 자격으로 살아난다");
    fs.rmSync(pwFile);
    check(notifyPush(payload).attempted === 0, "P4 저장 파일을 지우면 탈락");
    clean();
    addSubscription(sub(1), await keyOf(await signSession()));
    process.env.AETHER_PASSWORD_HASH = HASH_B;
    check(notifyPush(payload).attempted === 0, "P5 .env 해시를 바꾸면 탈락");
    clean();
    addSubscription(sub(3), await keyOf(await signSession()));
    fs.writeFileSync(pwFile, "{깨짐");
    check(notifyPush(payload).attempted === 0 && fs.readFileSync(subsFile, "utf8").includes("push.example.test/3"), "P7 저장 파일을 읽지 못하는 동안엔 보내지 않되 구독은 지우지 않는다");
    fs.rmSync(pwFile);
    check(notifyPush(payload).attempted === 1, "P7 파일이 복구되면 알림이 다시 나간다");
    removeSubscription(sub(3).endpoint);
    // 만료·폐기 기록이 정리된 로그인과 tokenId 없는 옛 구독은 대상에서 빠지고 파일에서도 지워진다
    clean();
    const live = await keyOf(await signSession());
    const nowSec = Math.floor(Date.now() / 1000);
    const expiredKey = tokenKey("example-expired-jti");
    noteTokenIssued(expiredKey, nowSec - 100, nowSec - 1, tokenKey("example-expired-refresh"));
    const shortKey = await keyOf(await signSession());
    revokeTokenId(shortKey, nowSec - 5); // 폐기 항목이 이미 만료 지난 상태(다른 폐기가 정리한 것과 같다)
    addSubscription(sub(4), expiredKey);
    addSubscription(sub(5), shortKey);
    addSubscription(sub(6)); // tokenId 없는 옛 구독
    addSubscription(sub(7), live);
    check(notifyPush(payload).attempted === 1, "P8 만료·폐기·tokenId 없는 구독은 빠지고 살아 있는 기기의 구독만 남는다");
    const kept = fs.readFileSync(subsFile, "utf8");
    check(kept.includes("push.example.test/7") && !/push\.example\.test\/[456]/.test(kept), "P8 빠진 구독은 저장 파일에서도 지워진다");
    removeSubscription(sub(7).endpoint);
    clean();
    (config as { authMode: string }).authMode = "off";
    addSubscription(sub(2));
    savePasswordHash(HASH_B);
    check(notifyPush(payload).attempted === 1, "P6 인증 off에서는 자격 비교 없이 보낸다");
    (config as { authMode: string }).authMode = "password";
  }
  console.log("\n[기기 목록] 로그인한 기기 보기와 원격 로그아웃");
  {
    const { config } = await import("../config");
    const { authRouter } = await import("../routes/auth");
    const { addSubscription, notifyPush } = await import("../push");
    const express = (await import("express")).default;
    const cookieParser = (await import("cookie-parser")).default;
    const app = express();
    app.use(express.json());
    app.use(cookieParser());
    app.use("/api/auth", authRouter);
    const server = app.listen(0);
    await new Promise((r) => server.once("listening", r));
    const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/api/auth`;
    const call = (method: string, p: string, token: string, ua = "UA-test") =>
      fetch(base + p, { method, headers: { Cookie: `aether_session=${token}`, "User-Agent": ua } });
    type Dev = { id: string; current: boolean; userAgent?: string; lastSeenAt?: number };
    const devices = async (token: string, ua?: string) => ((await (await call("GET", "/devices", token, ua)).json()) as { devices: Dev[] }).devices;
    const payload = { title: "t", body: "b", sessionId: "s" };

    clean();
    const tOld = await signSession();
    // 발급 목록이 없는 옛 상태 파일(sessions 칸 없음)의 토큰은 거부된다
    fs.writeFileSync(stateFile, JSON.stringify({ epoch: epochOf(), revoked: {} }));
    check((await call("GET", "/devices", tOld)).status === 401, "D0 발급 목록에 없는 옛 토큰은 거부");
    const tA = await signSession();
    const tB = await signSession();
    const first = await devices(tA, "UA-A");
    check(first.length === 2 && first.filter((d) => d.current).length === 1 && first.find((d) => d.current)!.userAgent === "UA-A", "D1 발급한 기기가 목록에 있고 첫 요청에서 ua·current가 채워진다");
    const both = await devices(tB, "UA-B");
    check(both.length === 2 && both.filter((d) => d.current).length === 1 && both.find((d) => d.current)!.userAgent === "UA-B", "D2 다른 기기가 보이고 current는 지금 기기 하나");
    const snap = fs.readFileSync(stateFile, "utf8");
    await devices(tB, "UA-B");
    check(fs.readFileSync(stateFile, "utf8") === snap, "D3 5분 안의 같은 ua 재요청은 파일에 쓰지 않는다");
    await devices(tB, "UA-B2");
    check(fs.readFileSync(stateFile, "utf8") !== snap, "D3 ua가 바뀌면 다시 쓴다");

    const idA = both.find((d) => d.userAgent === "UA-A")!.id;
    const idB = both.find((d) => d.current)!.id;
    // 원격 로그아웃은 비밀번호 재확인이 먼저 필요하다
    check((await call("DELETE", `/devices/${idA}`, tB)).status === 403, "D4 재확인 없이 DELETE는 403");
    await fetch(base + "/reauth", { method: "POST", headers: { Cookie: `aether_session=${tB}`, "Content-Type": "application/json" }, body: JSON.stringify({ password: "example-pass-A1" }) });
    check((await call("DELETE", `/devices/${idB}`, tB)).status === 400, "D4 지금 기기 id로 DELETE하면 400");
    check((await call("DELETE", "/devices/no-such-id", tB)).status === 404, "D4 목록에 없는 id는 404");

    // 알림 구독은 기기 로그아웃 때 함께 빠진다
    const sub = (n: number) => ({ endpoint: `https://push.example.test/dev${n}`, keys: { p256dh: "example-p256dh", auth: "example-auth" } });
    addSubscription(sub(1), idA);
    addSubscription(sub(2), idB);
    addSubscription(sub(3)); // tokenId 없는 옛 구독은 대상이 아니다
    check(notifyPush(payload).attempted === 2, "D5 tokenId가 있는 구독 둘이 대상");
    check((await call("DELETE", `/devices/${idA}`, tB)).status === 200, "D5 다른 기기 로그아웃은 200");
    check((await call("GET", "/devices", tA)).status === 401, "D5 로그아웃한 기기의 토큰은 거부");
    check((await devices(tB)).length === 1, "D5 지금 기기는 통과하고 목록에서 그 기기는 빠진다");
    check(notifyPush(payload).attempted === 1 && !fs.readFileSync(path.join(dataDir, "push-subs.json"), "utf8").includes("dev1"), "D5 폐기한 기기의 알림 구독은 대상에서 빠진다");
    revokeTokenId(idB, Math.floor(Date.now() / 1000) + 3600);
    check(notifyPush(payload).attempted === 0, "D5 토큰만 폐기돼도 그 구독은 보내지 않는다");

    // 나머지 전체 로그아웃
    clean();
    const o1 = await signSession(), o2 = await signSession(), me = await signSession();
    await devices(o1, "UA-1"); await devices(o2, "UA-2"); await devices(me, "UA-me");
    // 비밀번호 재확인 없이는 403, 확인한 뒤에는 통과한다
    check((await call("POST", "/devices/sign-out-others", me)).status === 403, "D6 재확인 없이 sign-out-others는 403");
    const reauth = await fetch(base + "/reauth", { method: "POST", headers: { Cookie: `aether_session=${me}`, "Content-Type": "application/json" }, body: JSON.stringify({ password: "example-pass-A1" }) });
    check(reauth.status === 200, "D6 비밀번호 재확인 200", String(reauth.status));
    const res = await fetch(base + "/devices/sign-out-others", { method: "POST", headers: { Cookie: `aether_session=${me}`, "X-Aether-Token-Response": "1" } });
    const body = (await res.json()) as { ok: boolean; token: string };
    check(res.status === 200 && body.ok && typeof body.token === "string", "D6 sign-out-others가 새 토큰을 준다");
    check((await call("GET", "/devices", o1)).status === 401 && (await call("GET", "/devices", o2)).status === 401 && (await call("GET", "/devices", me)).status === 401, "D6 옛 토큰은 지금 기기 것까지 모두 거부");
    const after = await devices(body.token, "UA-me");
    check(after.length === 1 && after[0]!.current, "D6 새 토큰은 통과하고 목록엔 지금 기기만");

    // 비밀번호를 바꾸면 목록이 초기화된다
    savePasswordHash(HASH_B);
    const t3 = await signSession();
    check((await devices(t3)).length === 1, "D7 비밀번호를 바꾸면 목록이 초기화된다");

    // 모드가 password가 아니면 404
    for (const mode of ["off", "tailscale"]) {
      (config as { authMode: string }).authMode = mode;
      const codes = [(await call("GET", "/devices", t3)).status, (await call("DELETE", "/devices/x", t3)).status, (await call("POST", "/devices/sign-out-others", t3)).status];
      check(codes.every((c) => c === 404), `D8 ${mode} 모드에서는 404`, codes.join(","));
    }
    (config as { authMode: string }).authMode = "password";
    server.close();
  }

  // routes/auth.ts의 로그인 제한기는 모듈 전역이라 반드시 파일 끝에 둔다(전체 잠금이 걸린 채로 끝난다).
  console.log("\n[로그인 잠금] 알려진 기기는 전체 잠금을 건너뛴다");
  {
    const { authRouter } = await import("../routes/auth");
    const express = (await import("express")).default;
    const cookieParser = (await import("cookie-parser")).default;
    const app = express();
    app.set("trust proxy", "loopback");
    app.use(express.json());
    app.use(cookieParser());
    app.use("/api/auth", authRouter);
    const server = app.listen(0);
    await new Promise((r) => server.once("listening", r));
    const url = `http://127.0.0.1:${(server.address() as { port: number }).port}/api/auth/login`;
    const login = (password: string, ip: string, cookie?: string) =>
      fetch(url, { method: "POST", headers: { "Content-Type": "application/json", "X-Forwarded-For": ip, ...(cookie ? { Cookie: `aether_session=${cookie}` } : {}) }, body: JSON.stringify({ password }) });
    clean();
    const past = Math.floor(Date.now() / 1000) - 10;
    const expired = await signSession(past);
    const codes: number[] = [];
    for (let i = 0; i < 30; i++) codes.push((await login("wrong-example-pass", `192.0.2.${1 + (i % 8)}`)).status);
    check(codes.every((c) => c === 401), "R0 서로 다른 주소의 틀린 비밀번호 30번은 모두 401", codes.join(","));
    check((await login("example-pass-A1", "192.0.2.9")).status === 429, "R1 쿠키 없는 새 기기는 전체 잠금으로 429");
    const ok = await login("example-pass-A1", "192.0.2.9", expired);
    const maxAge = /Max-Age=(\d+)/i.exec(ok.headers.getSetCookie().find((c) => c.startsWith("aether_refresh=")) ?? "")?.[1];
    check(ok.status === 200, "R2 만료됐지만 발급 목록에 있는 토큰을 실은 로그인은 전체 잠금을 건너뛴다", String(ok.status));
    check(Number(maxAge) > 30 * 24 * 3600, "R3 리프레시 쿠키 수명이 토큰 수명(30일)보다 길다", String(maxAge));
    check((await login("example-pass-A1", "192.0.2.9")).status === 429, "R4 그 뒤에도 쿠키 없는 새 기기는 429");
    const bad = await forge(randomUUID(), past);
    check((await login("example-pass-A1", "192.0.2.9", bad)).status === 429, "R5 서명은 맞지만 발급 목록에 없는 토큰은 우회하지 못한다");
    check((await login("example-pass-A1", "192.0.2.9", await forge(randomUUID(), past, "other-secret-other-secret-other-secret-xx"))).status === 429, "R5 다른 시크릿의 토큰은 우회하지 못한다");
    check((await login("example-pass-A1", "192.0.2.9", expired.slice(0, -3) + "AAA")).status === 429, "R5 변조 토큰은 우회하지 못한다");
    const dev: number[] = [];
    for (let i = 0; i < 5; i++) dev.push((await login("wrong-example-pass", `198.51.100.${i + 1}`, expired)).status);
    check(dev.every((c) => c === 401) && (await login("example-pass-A1", "198.51.100.9", expired)).status === 429, "R6 알려진 기기도 자기 칸에서는 5번 실패하면 잠긴다(주소를 바꿔도)");
    (config as { authMode: string }).authMode = "off";
    check((await login("x", "203.0.113.1", expired)).status !== 500, "R7 비밀번호 모드가 아닐 때 쿠키를 실은 로그인이 500이 아니다");
    (config as { authMode: string }).authMode = "password";
    server.close();
  }
} finally {
  fs.rmSync(dataDir, { recursive: true, force: true });
}

console.log(`\n${pass} 통과 / ${fail} 실패`);
process.exit(fail ? 1 : 0);
