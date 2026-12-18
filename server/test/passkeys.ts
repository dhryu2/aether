/**
 * 패스키(WebAuthn) 시험(프로세스 안, 임시 데이터 폴더, 포트 0).
 * 시험용 가짜 인증기가 실제 ECDSA P-256 키쌍으로 서명하므로 라이브러리의 암호 검증까지 지난다.
 * 등록(재확인 필요), 목록·삭제, 패스키 로그인·재확인, 위조·재사용·만료 거절, IP 주소 거절, 비밀번호 폴백, rpId 분리, 상한, 기기 묶임, 입구 검사.
 * 주의: config 전에 env를 세팅해야 하므로 서버 모듈은 동적 import. 값은 전부 시험용 예시.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import bcrypt from "bcryptjs";
import { encodeCBOR } from "@levischuck/tiny-cbor";

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "aether-passkeys-"));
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
const { browserRequestGuard } = await import("../middleware/hardening");
const { issueSession } = await import("../auth/jwt");
const { addSubscription } = await import("../push");
const webpush = (await import("web-push")).default;
const express = (await import("express")).default;
const cookieParser = (await import("cookie-parser")).default;

const keys = webpush.generateVAPIDKeys();
process.env.AETHER_VAPID_PUBLIC = keys.publicKey;
process.env.AETHER_VAPID_PRIVATE = keys.privateKey;
let sent = 0;
(webpush as { sendNotification: unknown }).sendNotification = async () => { sent++; return {}; }; // 실제 네트워크 없음

const cfg = config as unknown as { allowedLogins: string[] };
const passkeyFile = path.join(dataDir, "auth-passkeys.json");
let pass = 0, fail = 0;
function check(cond: boolean, name: string, extra = "") {
  console.log(`  ${cond ? "✅" : "❌"} ${name}${extra ? " — " + extra : ""}`);
  cond ? pass++ : fail++;
}

const app = express();
app.set("trust proxy", "loopback");
app.use(cookieParser());
app.use("/api", browserRequestGuard({ checkHost: true }));
app.use(express.json());
app.use("/api/auth", authRouter);
app.get("/api/protected", createAuthMiddleware(createPasswordStrategy()), (_req, res) => void res.json({ ok: true }));
const server = app.listen(0, "127.0.0.1");
await new Promise((r) => server.once("listening", r));
const port = (server.address() as { port: number }).port;
const LOCAL = `localhost:${port}`;
const ORIGIN = `http://${LOCAL}`;

type Out = { status: number; cookies: string[]; json: any; text: string };
/** Host·Origin을 localhost로 맞춰 보낸다(fetch는 Host를 바꾸기 어려워 http 모듈을 쓴다). */
function call(method: string, p: string, headers: Record<string, string> = {}, body?: unknown): Promise<Out> {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? undefined : JSON.stringify(body);
    const h = { host: LOCAL, origin: ORIGIN, ...(data ? { "content-type": "application/json" } : {}), ...headers };
    const r = http.request({ host: "127.0.0.1", port, method, path: p, headers: h }, (res) => {
      let t = "";
      res.on("data", (c) => (t += c));
      res.on("end", () => { let j: any; try { j = JSON.parse(t); } catch { /* 본문이 JSON이 아님 */ } resolve({ status: res.statusCode ?? 0, cookies: res.headers["set-cookie"] ?? [], json: j, text: t }); });
    });
    r.on("error", reject);
    r.end(data);
  });
}
const valueOf = (o: Out, name: string) => o.cookies.find((c) => c.startsWith(`${name}=`))?.split(";")[0]!.slice(name.length + 1) ?? "";
const jar = (o: Out) => ({ Cookie: `aether_session=${valueOf(o, "aether_session")}; aether_refresh=${valueOf(o, "aether_refresh")}` });
const pwLogin = () => call("POST", "/api/auth/login", {}, { password: PW });
const pwReauth = (h: Record<string, string>) => call("POST", "/api/auth/reauth", h, { password: PW });
/** 비밀번호로 로그인하고 재확인까지 마친 기기. */
async function device() {
  const l = await pwLogin();
  const h = jar(l);
  await pwReauth(h);
  return h;
}

// ---------- 가짜 인증기 ----------
const sha256 = (b: Buffer | string) => crypto.createHash("sha256").update(b).digest();
const u32 = (n: number) => { const b = Buffer.alloc(4); b.writeUInt32BE(n); return b; };
const b64u = (b: Buffer | Uint8Array) => Buffer.from(b).toString("base64url");
function authenticator() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync("ec", { namedCurve: "P-256" });
  const jwk = publicKey.export({ format: "jwk" }) as { x: string; y: string };
  const credId = crypto.randomBytes(32);
  const cose = encodeCBOR(new Map<string | number, any>([[1, 2], [3, -7], [-1, 1], [-2, new Uint8Array(Buffer.from(jwk.x, "base64url"))], [-3, new Uint8Array(Buffer.from(jwk.y, "base64url"))]]));
  const clientData = (type: string, challenge: string, origin: string) => Buffer.from(JSON.stringify({ type, challenge, origin, crossOrigin: false }));
  return {
    id: b64u(credId),
    /** 등록 응답. flags 기본 UP|UV|AT. */
    create(challenge: string, o: { origin?: string; rpId?: string; flags?: number } = {}) {
      const authData = Buffer.concat([sha256(o.rpId ?? "localhost"), Buffer.from([o.flags ?? 0x45]), u32(0), Buffer.alloc(16), Buffer.from([0, credId.length]), credId, Buffer.from(cose)]);
      const attestationObject = encodeCBOR(new Map<string, any>([["fmt", "none"], ["attStmt", new Map()], ["authData", new Uint8Array(authData)]]));
      return {
        id: b64u(credId), rawId: b64u(credId), type: "public-key" as const, clientExtensionResults: {},
        response: { clientDataJSON: b64u(clientData("webauthn.create", challenge, o.origin ?? ORIGIN)), attestationObject: b64u(attestationObject), transports: ["internal"] },
      };
    },
    /** 인증 응답. signWith로 다른 키를 쓸 수 있다. flags 기본 UP|UV. */
    get(challenge: string, o: { origin?: string; rpId?: string; flags?: number; counter?: number; signWith?: crypto.KeyObject } = {}) {
      const cd = clientData("webauthn.get", challenge, o.origin ?? ORIGIN);
      const authData = Buffer.concat([sha256(o.rpId ?? "localhost"), Buffer.from([o.flags ?? 0x05]), u32(o.counter ?? 0)]);
      const signature = crypto.sign("sha256", Buffer.concat([authData, sha256(cd)]), o.signWith ?? privateKey);
      return {
        id: b64u(credId), rawId: b64u(credId), type: "public-key" as const, clientExtensionResults: {},
        response: { clientDataJSON: b64u(cd), authenticatorData: b64u(authData), signature: b64u(signature) },
      };
    },
  };
}
type Auth = ReturnType<typeof authenticator>;

/** 재확인을 마친 기기 h로 auth를 등록한다. */
async function register(h: Record<string, string>, auth: Auth, name?: string, o: Parameters<Auth["create"]>[1] = {}) {
  const opt = await call("POST", "/api/auth/passkeys/register/options", h, name === undefined ? {} : { name });
  if (opt.status !== 200) return { opt, ver: opt };
  const ver = await call("POST", "/api/auth/passkeys/register/verify", h, { challengeId: opt.json.challengeId, credential: auth.create(opt.json.options.challenge, o) });
  return { opt, ver };
}
async function loginWith(auth: Auth, o: Parameters<Auth["get"]>[1] = {}, mutate?: (opt: Out) => Promise<void> | void) {
  const opt = await call("POST", "/api/auth/passkey/login/options", {}, {});
  if (opt.status !== 200) return opt;
  await mutate?.(opt);
  return call("POST", "/api/auth/passkey/login/verify", {}, { challengeId: opt.json.challengeId, credential: auth.get(opt.json.options.challenge, o) });
}
const readFile = () => JSON.parse(fs.readFileSync(passkeyFile, "utf8")) as { userId: string; passkeys: any[] };

try {
  // 보안 알림을 받을 다른 기기(구독 하나)
  const watcher = await issueSession();
  addSubscription({ endpoint: "https://push.example.test/pk1", keys: { p256dh: "example-p256dh", auth: "example-auth" } }, watcher.key);

  console.log("\n[rpId 분리] 다른 도메인에 등록된 패스키는 이 주소에 보이지 않는다 (9)");
  fs.writeFileSync(passkeyFile, JSON.stringify({ userId: b64u(crypto.randomBytes(32)), passkeys: [{ id: "other-cred", publicKey: "AAAA", counter: 0, name: "Other", rpId: "other.example.ts.net", createdAt: 1 }] }), { mode: 0o600 });
  check((await call("GET", "/api/auth/passkey/status")).json?.available === false, "9 다른 rpId의 패스키만 있으면 available false");
  const none = await call("POST", "/api/auth/passkey/login/options", {}, {});
  check(none.status === 401 && none.json?.code === "passkey_failed", "9 로그인 options는 401 passkey_failed");
  fs.rmSync(passkeyFile);

  console.log("\n[등록] 재확인 필요, 성공 시 파일 0600·공개키 비노출·보안 알림 (1, 2)");
  const l = await pwLogin();
  const h = jar(l); // 아직 재확인 전
  const gated = await Promise.all([
    call("POST", "/api/auth/passkeys/register/options", h, {}),
    call("POST", "/api/auth/passkeys/register/verify", h, { challengeId: "x", credential: { id: "x", response: {} } }),
    call("DELETE", "/api/auth/passkeys/abc", h),
  ]);
  check(gated.every((r) => r.status === 403 && r.json?.code === "reauth_required"), "2 재확인 없이 options·verify·DELETE는 403 reauth_required", gated.map((r) => r.status).join(","));
  check((await call("GET", "/api/auth/passkeys")).status === 401, "목록은 로그인 없이 401");
  check((await pwReauth(h)).status === 200, "비밀번호 재확인 통과");
  const a1 = authenticator();
  const sentBefore = sent;
  const r1 = await register(h, a1, "  My Mac  ");
  check(r1.opt.status === 200 && r1.opt.json.options.rp.id === "localhost" && r1.opt.json.options.authenticatorSelection?.userVerification === "required", "1 등록 options: rp.id localhost, 사용자 확인 필수");
  check(r1.ver.status === 200 && r1.ver.json?.passkey?.name === "My Mac" && r1.ver.json.passkey.rpId === "localhost", "1 등록 verify 성공, 이름은 앞뒤 공백 제거", JSON.stringify(r1.ver.json));
  check((fs.statSync(passkeyFile).mode & 0o777) === 0o600, "1 파일 권한 0600");
  const stored = readFile().passkeys[0];
  const list = await call("GET", "/api/auth/passkeys", h);
  check(list.status === 200 && list.json.passkeys.length === 1 && list.json.passkeys[0].id === a1.id && !list.text.includes(stored.publicKey) && !("publicKey" in list.json.passkeys[0]), "1·3 목록에 공개키 원문이 없다");
  await new Promise((r) => setTimeout(r, 100));
  check(sent === sentBefore + 1, "1 다른 기기에 보안 알림(passkey-added) 전송", `${sent - sentBefore}건`);
  check((await register(h, a1)).ver.status === 401, "1 같은 credential id 재등록은 실패(excludeCredentials 무시한 응답도 거절)");
  const defName = await register(h, authenticator(), "   ");
  check(defName.ver.status === 200 && defName.ver.json.passkey.name === "Passkey", "1 빈 이름은 기본 이름");
  const longName = await register(h, authenticator(), "가".repeat(100));
  check(longName.ver.json.passkey.name.length === 60, "1 이름은 60자로 자른다");
  // 방금 만든 둘은 정리
  await call("DELETE", `/api/auth/passkeys/${defName.ver.json.passkey.id}`, h);
  await call("DELETE", `/api/auth/passkeys/${longName.ver.json.passkey.id}`, h);

  console.log("\n[패스키 로그인] (4)");
  const st1 = await call("GET", "/api/auth/passkey/status");
  check(st1.json?.available === true && st1.json?.supportedOrigin === true && Object.keys(st1.json).length === 2, "4 status: available true, 개수·이름 비노출");
  const optL = await call("POST", "/api/auth/passkey/login/options", {}, {});
  check(optL.status === 200 && optL.json.options.allowCredentials?.length === 1 && optL.json.options.allowCredentials[0].id === a1.id && optL.json.options.rpId === "localhost", "4 options의 allowCredentials는 이 rpId의 패스키만");
  const sentL = sent;
  const okL = await call("POST", "/api/auth/passkey/login/verify", {}, { challengeId: optL.json.challengeId, credential: a1.get(optL.json.options.challenge) });
  check(okL.status === 200 && !!valueOf(okL, "aether_session") && !!valueOf(okL, "aether_refresh"), "4 verify 성공: 쿠키 두 개 발급", String(okL.status));
  check((await call("GET", "/api/protected", jar(okL))).status === 200, "4 그 쿠키로 보호 경로 200");
  await new Promise((r) => setTimeout(r, 100));
  check(sent === sentL + 1, "4 로그인 보안 알림 전송");
  check(typeof readFile().passkeys[0].lastUsedAt === "number", "4 lastUsedAt 갱신");
  check(readFile().passkeys[0].counter === 0, "4 counter 0→0(애플식)도 통과");
  check((await call("GET", "/api/auth/passkeys", jar(okL))).json.passkeys[0].lastUsedAt !== undefined, "4 목록에 lastUsedAt");

  console.log("\n[패스키 재확인] (5)");
  const d5 = jar(await pwLogin());
  check((await call("GET", "/api/auth/reauth", d5)).json?.verified === false, "5 재확인 전 verified false");
  check((await call("POST", "/api/auth/reauth/passkey/options", {}, {})).status === 401, "5 로그인 없이는 401");
  const optR = await call("POST", "/api/auth/reauth/passkey/options", d5, {});
  check(optR.status === 200, "5 reauth options 200");
  const okR = await call("POST", "/api/auth/reauth/passkey/verify", d5, { challengeId: optR.json.challengeId, credential: a1.get(optR.json.options.challenge) });
  check(okR.status === 200 && okR.json?.ok === true && typeof okR.json.expiresAt === "number", "5 reauth verify 성공");
  check((await call("GET", "/api/auth/reauth", d5)).json?.verified === true, "5 GET /reauth verified true");
  // 로그인용 challenge를 재확인에 쓰면 거절
  const optX = await call("POST", "/api/auth/passkey/login/options", {}, {});
  const d5b = jar(await pwLogin());
  const x = await call("POST", "/api/auth/reauth/passkey/verify", d5b, { challengeId: optX.json.challengeId, credential: a1.get(optX.json.options.challenge) });
  check(x.status === 401 && (await call("GET", "/api/auth/reauth", d5b)).json?.verified === false, "5 로그인 challenge로는 재확인되지 않는다");

  console.log("\n[거절] 위조·재사용·만료 (6) — 실패 뒤 정상 로그인으로 시도 제한을 되돌린다");
  const fine = async () => (await loginWith(a1)).status;
  const bad1 = await loginWith(a1, { origin: "http://evil.example.com" });
  check(bad1.status === 401 && bad1.json?.code === "passkey_failed", "6 clientDataJSON의 origin이 다르면 실패");
  await fine();
  check((await loginWith(a1, { rpId: "evil.example.com" })).status === 401, "6 rpIdHash가 다르면 실패");
  await fine();
  // 재사용: 첫 시도가 실패해도 challenge는 소비된다
  const optU = await call("POST", "/api/auth/passkey/login/options", {}, {});
  const u1 = await call("POST", "/api/auth/passkey/login/verify", {}, { challengeId: optU.json.challengeId, credential: a1.get(optU.json.options.challenge, { rpId: "evil.example.com" }) });
  const u2 = await call("POST", "/api/auth/passkey/login/verify", {}, { challengeId: optU.json.challengeId, credential: a1.get(optU.json.options.challenge) });
  check(u1.status === 401 && u2.status === 401, "6 실패한 시도 뒤 같은 challengeId는 쓸 수 없다", `${u1.status},${u2.status}`);
  await fine();
  const optS = await call("POST", "/api/auth/passkey/login/options", {}, {});
  const s1 = await call("POST", "/api/auth/passkey/login/verify", {}, { challengeId: optS.json.challengeId, credential: a1.get(optS.json.options.challenge) });
  const s2 = await call("POST", "/api/auth/passkey/login/verify", {}, { challengeId: optS.json.challengeId, credential: a1.get(optS.json.options.challenge) });
  check(s1.status === 200 && s2.status === 401, "6 성공한 challengeId도 재사용 불가", `${s1.status},${s2.status}`);
  const other = crypto.generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey;
  check((await loginWith(a1, { signWith: other })).status === 401, "6 다른 키로 서명하면 실패");
  await fine();
  check((await loginWith(a1, { flags: 0x01 })).status === 401, "6 UV 플래그가 없으면 실패");
  await fine();
  const realNow = Date.now;
  const optE = await call("POST", "/api/auth/passkey/login/options", {}, {});
  Date.now = () => realNow() + 6 * 60 * 1000;
  const e1 = await call("POST", "/api/auth/passkey/login/verify", {}, { challengeId: optE.json.challengeId, credential: a1.get(optE.json.options.challenge) });
  Date.now = realNow;
  check(e1.status === 401, "6 5분이 지난 challenge는 실패");
  await fine();
  check((await call("POST", "/api/auth/passkey/login/verify", {}, { challengeId: 5 })).status === 400, "6 본문 모양이 틀리면 400(횟수에 넣지 않음)");
  // 등록 쪽 위조: UV 없는 등록, origin 다른 등록
  const hR = await device();
  check((await register(hR, authenticator(), "x", { flags: 0x41 })).ver.status === 401, "6 UV 없는 등록은 실패");
  check((await register(hR, authenticator(), "x", { origin: "http://evil.example.com" })).ver.status === 401, "6 origin 다른 등록은 실패");
  check((await register(hR, authenticator(), "x", { rpId: "evil.example.com" })).ver.status === 401, "6 rpId 다른 등록은 실패");
  check(readFile().passkeys.length === 1, "6 실패한 등록은 저장되지 않는다");
  // counter 감소는 라이브러리가 거부한다
  const a2 = authenticator();
  await register(hR, a2, "counter");
  check((await loginWith(a2, { counter: 5 })).status === 200, "6 counter 5 통과");
  check((await loginWith(a2, { counter: 3 })).status === 401, "6 counter가 줄어들면 거절");
  await fine();
  await call("DELETE", `/api/auth/passkeys/${a2.id}`, hR);

  console.log("\n[IP 주소] 패스키를 쓸 수 없는 주소 (7)");
  {
    const ip = { host: `127.0.0.1:${port}`, origin: `http://127.0.0.1:${port}` };
    const o = await call("POST", "/api/auth/passkey/login/options", ip, {});
    check(o.status === 400 && o.json?.code === "passkey_unsupported_origin", "7 IP 주소로 login options는 400 passkey_unsupported_origin", `${o.status}`);
    const s = await call("GET", "/api/auth/passkey/status", ip);
    check(s.status === 200 && s.json?.supportedOrigin === false && s.json?.available === false, "7 status는 supportedOrigin false");
    const reg = await call("POST", "/api/auth/passkeys/register/options", { ...hR, ...ip }, {});
    check(reg.status === 400 && reg.json?.code === "passkey_unsupported_origin", "7 IP 주소로 등록 options도 400");
    const mism = await call("POST", "/api/auth/passkey/login/options", { origin: "http://other.example.ts.net" }, {});
    check(mism.status === 400 || mism.status === 403, "7 Host와 다른 Origin은 거절", String(mism.status));
  }

  console.log("\n[목록·삭제] (3)");
  const a3 = authenticator();
  await register(hR, a3, "Second");
  check((await call("GET", "/api/auth/passkeys", hR)).json.passkeys.length === 2, "3 둘이 목록에 있다");
  const sentD = sent;
  const del = await call("DELETE", `/api/auth/passkeys/${a3.id}`, hR);
  check(del.status === 200 && del.json?.ok === true, "3 삭제 200");
  check((await call("GET", "/api/auth/passkeys", hR)).json.passkeys.every((p: any) => p.id !== a3.id), "3 삭제 뒤 목록에서 사라진다");
  const del2 = await call("DELETE", `/api/auth/passkeys/${a3.id}`, hR);
  check(del2.status === 404 && del2.json?.code === "passkey_not_found", "3 없는 id 삭제는 404 passkey_not_found");
  await new Promise((r) => setTimeout(r, 100));
  check(sent === sentD + 1, "3 삭제 보안 알림 전송");
  check((await loginWith(a3)).status === 401, "3 삭제된 패스키로는 로그인할 수 없다");

  console.log("\n[비밀번호 폴백] 패스키가 있어도 비밀번호 길은 열려 있다 (8)");
  check((await pwLogin()).status === 200, "8 비밀번호 로그인 200");
  const d8 = jar(await pwLogin());
  check((await pwReauth(d8)).status === 200, "8 비밀번호 재확인 200");

  console.log("\n[기기 묶임] 등록 challenge는 그 기기만 쓴다 (11)");
  const devA = await device(), devB = await device();
  const a4 = authenticator();
  const optA = await call("POST", "/api/auth/passkeys/register/options", devA, {});
  const stolen = await call("POST", "/api/auth/passkeys/register/verify", devB, { challengeId: optA.json.challengeId, credential: a4.create(optA.json.options.challenge) });
  check(stolen.status === 401, "11 다른 기기가 verify하면 실패");
  const retry = await call("POST", "/api/auth/passkeys/register/verify", devA, { challengeId: optA.json.challengeId, credential: a4.create(optA.json.options.challenge) });
  check(retry.status === 401, "11 이미 소비된 challenge는 원래 기기도 못 쓴다");
  // 재확인 challenge도 기기에 묶인다
  const optB = await call("POST", "/api/auth/reauth/passkey/options", devA, {});
  const devC = jar(await pwLogin());
  const cross = await call("POST", "/api/auth/reauth/passkey/verify", devC, { challengeId: optB.json.challengeId, credential: a1.get(optB.json.options.challenge) });
  check(cross.status === 401, "11 재확인 challenge도 다른 기기는 못 쓴다");

  console.log("\n[상한] 20개 (10)");
  {
    const f = readFile();
    f.passkeys = Array.from({ length: 20 }, (_, i) => ({ id: `fill-${i}`, publicKey: "AAAA", counter: 0, name: `k${i}`, rpId: "localhost", createdAt: i }));
    fs.writeFileSync(passkeyFile, JSON.stringify(f), { mode: 0o600 });
    const o = await call("POST", "/api/auth/passkeys/register/options", devA, {});
    check(o.status === 409 && o.json?.code === "passkey_limit", "10 20개면 options 409 passkey_limit", String(o.status));
    // options 뒤 verify 전에 20개가 찬 경우도 막는다
    f.passkeys.pop();
    fs.writeFileSync(passkeyFile, JSON.stringify(f), { mode: 0o600 });
    const a5 = authenticator();
    const o2 = await call("POST", "/api/auth/passkeys/register/options", devA, {});
    const f2 = readFile(); f2.passkeys.push({ id: "fill-x", publicKey: "AAAA", counter: 0, name: "kx", rpId: "localhost", createdAt: 99 });
    fs.writeFileSync(passkeyFile, JSON.stringify(f2), { mode: 0o600 });
    const v2 = await call("POST", "/api/auth/passkeys/register/verify", devA, { challengeId: o2.json.challengeId, credential: a5.create(o2.json.options.challenge) });
    check(v2.status === 409 && v2.json?.code === "passkey_limit", "10 verify 직전에 20개가 되면 409", String(v2.status));
  }

  console.log("\n[깨진 파일] 읽기는 패스키 없음, 쓰기는 거부, 비밀번호는 그대로");
  fs.writeFileSync(passkeyFile, "{ not json");
  check((await call("GET", "/api/auth/passkey/status")).json?.available === false && (await pwLogin()).status === 200, "깨진 파일이어도 throw하지 않는다");
  {
    const o = await call("POST", "/api/auth/passkeys/register/options", devA, {});
    check(o.status === 500, "깨진 파일이면 등록 options는 500", String(o.status));
    const d = await call("DELETE", "/api/auth/passkeys/any-id", devA);
    check(d.status === 500, "깨진 파일이면 삭제도 500", String(d.status));
    check(fs.readFileSync(passkeyFile, "utf8") === "{ not json", "깨진 파일을 덮어쓰지 않았다");
  }

  console.log("\n[패스키 삭제] 비밀번호 변경·초기화·전체 로그아웃이면 등록된 패스키가 모두 지워진다");
  {
    const { savePasswordHash } = await import("../auth/passwordHash");
    const restore = () => savePasswordHash(bcrypt.hashSync(PW, 4)); // 명령줄 초기화(--reset-password)가 부르는 저장 함수
    const cases: [string, (h: Record<string, string>) => Promise<unknown>][] = [
      ["비밀번호 변경", async (h) => { await call("POST", "/api/auth/password", h, { current: PW, next: "example-pass-N3" }); restore(); }],
      ["비밀번호 초기화", async () => restore()],
      ["다른 기기 모두 로그아웃", (h) => call("POST", "/api/auth/devices/sign-out-others", h)],
    ];
    for (const [label, act] of cases) {
      fs.rmSync(passkeyFile, { force: true });
      const h = await device();
      const a = authenticator();
      check((await register(h, a, "doomed")).ver.status === 200, `${label}: 패스키 등록`);
      const opt = await call("POST", "/api/auth/passkey/login/options", {}, {}); // 삭제 전에 받아 둔 challenge
      await act(h);
      check(!fs.existsSync(passkeyFile), `${label}: 패스키 파일이 지워졌다`);
      const stale = await call("POST", "/api/auth/passkey/login/verify", {}, { challengeId: opt.json.challengeId, credential: a.get(opt.json.options.challenge) });
      check(stale.status === 401, `${label}: 받아 둔 challenge로 패스키 로그인은 거절`, String(stale.status));
      check((await loginWith(a)).status === 401, `${label}: 새 패스키 로그인도 거절`);
    }
    check((await pwLogin()).status === 200, "비밀번호 로그인은 그대로 된다");
  }

  console.log("\n[입구] 허용 로그인 밖이면 공개 경로 403 (12)");
  {
    cfg.allowedLogins = ["alice@example.com"];
    const xff = { "x-forwarded-for": "192.0.2.10" };
    const rs = await Promise.all([
      call("GET", "/api/auth/passkey/status", xff),
      call("POST", "/api/auth/passkey/login/options", xff, {}),
      call("POST", "/api/auth/passkey/login/verify", xff, { challengeId: "x", credential: { id: "x", response: {} } }),
    ]);
    check(rs.every((r) => r.status === 403), "12 status·options·verify 모두 403", rs.map((r) => r.status).join(","));
    cfg.allowedLogins = [];
  }

  console.log("\n[옵션 요청 제한] 로그인 options를 분당 60번을 넘게 부르면 429 (맨 끝에서 시계를 옮겨 쓴다)");
  {
    const realNow = Date.now;
    Date.now = () => realNow() + 10 * 60 * 1000; // 앞선 호출의 분당 창을 넘긴다
    let last = await call("POST", "/api/auth/passkey/login/options", {}, {});
    for (let i = 1; i < 60; i++) last = await call("POST", "/api/auth/passkey/login/options", {}, {});
    check(last.status !== 429, "60번째까지는 제한에 걸리지 않는다", String(last.status));
    const over = await call("POST", "/api/auth/passkey/login/options", {}, {});
    check(over.status === 429, "61번째는 429", String(over.status));
    Date.now = () => realNow() + 12 * 60 * 1000;
    check((await call("POST", "/api/auth/passkey/login/options", {}, {})).status !== 429, "1분이 지나면 다시 받는다");
    Date.now = realNow;
  }
} finally {
  server.close();
  fs.rmSync(dataDir, { recursive: true, force: true });
}

console.log(`\n${pass} 통과 / ${fail} 실패`);
process.exit(fail ? 1 : 0);
