/**
 * 인증 라우트(password 모드용). 게이트 *앞에* 공개 mount(로그인해서 쿠키 받을 길 보장).
 *   POST /api/auth/login  { password } → bcrypt 검증 → httpOnly 쿠키 둘 발급(액세스 15분 + 리프레시 30일)
 *   POST /api/auth/refresh → 리프레시 토큰을 새 쿠키 한 쌍으로 회전(재사용 탐지 시 그 기기 폐기)
 *   POST /api/auth/logout → 동일 옵션으로 쿠키 clear + 그 기기를 서버에서 폐기(이 기기만)
 *   POST /api/auth/password { current, next } → 비밀번호 변경(게이트 통과 + password 모드만)
 *   POST·GET /api/auth/reauth → 고위험 작업 전 비밀번호 재확인(5분 승인) 요청·상태(password 모드만)
 *   GET /api/auth/devices · DELETE /api/auth/devices/:id · POST /api/auth/devices/sign-out-others → 로그인한 기기 목록과 원격 로그아웃(password 모드만)
 *   패스키(WebAuthn) 로그인·재확인·등록·삭제 → routes/passkeys.ts(/passkey/…, /passkeys/…, /reauth/passkey/…). 비밀번호 길은 그대로 남는다
 * 로그인은 시도 제한(auth/loginLimiter.ts)을 거친다. 잠기면 429 + Retry-After(초).
 * ⚠️ 비번/해시를 로깅하지 않는다(시크릿 평문 금지).
 */
import { Router, type Request, type RequestHandler } from "express";
import bcrypt from "bcryptjs";
import { config } from "../config";
import { issueSession, knownDeviceKey, revokeSession, rotateRefresh } from "../auth/jwt";
import { currentPasswordHash, isValidNewPassword, listSessions, revokeAllTokens, revokeTokenId, savePasswordHash, tokenEpoch } from "../auth/passwordHash";
import { removeSubscriptionsByToken } from "../push";
import { ACCESS_COOKIE, REFRESH_COOKIE, clearSessionCookies, securityPush, setSessionCookies, summarizeDevice, tokenBody } from "../auth/sessionHttp";
import { grantReauth, reauthExpiresAt, requireReauth } from "../auth/reauth";
import { bearerToken, createAuthMiddleware, entryAllowed, selectStrategy } from "../middleware/auth";
import { reportError } from "../observability/report";
import { REFRESH_TOKEN_HEADER, type AuthDevicesResponse, type ReauthResponse, type ReauthStatusResponse } from "../../shared/http";
import { createLoginLimiter } from "../auth/loginLimiter";
import { st } from "../i18n";
import { passkeyRouter } from "./passkeys";

export const authRouter = Router();

// 타이밍 보정용 더미 해시(비번 미설정/요청 시에도 항상 1회 compare → 타이밍 일정).
// 부팅을 막지 않도록 첫 필요 때 비동기로 만든다.
let dummyHash: Promise<string> | undefined;
const getDummyHash = () => (dummyHash ??= bcrypt.hash("aether-dummy", config.bcryptCost));

export { summarizeDevice };

const limiter = createLoginLimiter();
const reauthLimiter = createLoginLimiter(); // 재확인은 기기별로 따로 센다
const passwordLimiter = createLoginLimiter(); // 비밀번호 변경 경로는 따로 센다 — 로그인 잠금이 이미 로그인한 소유자의 변경을 막지 않게

authRouter.post("/login", async (req, res) => {
  if (config.authMode !== "password") {
    res.status(404).json({ error: st("routes.common.apiNotFound") });
    return;
  }
  // 입구 자격이 없는 요청은 비밀번호 비교·시도 제한보다 먼저 돌려보낸다(자격 없는 요청이 잠금 횟수를 쓰지 못하게).
  if (!(await entryAllowed(req))) {
    res.status(403).json({ error: st("routes.common.authRequired") });
    return;
  }
  // 비밀번호가 문자열이 아닌 요청은 실패 횟수에 넣지 않고 돌려보낸다(자격 없이 소유자의 로그인을 잠그지 못하게).
  if (typeof req.body?.password !== "string") {
    res.status(400).json({ error: st("routes.auth.failed") });
    return;
  }
  // 발급 목록에 있는 기기의 토큰이 실려 오면 전체 잠금을 건너뛰고 그 기기 칸으로 센다(주소는 상대가 고를 수 있다).
  const presented = req.cookies?.[REFRESH_COOKIE] || req.cookies?.[ACCESS_COOKIE] || bearerToken(req);
  const device = config.authMode === "password" && typeof presented === "string" && presented ? await knownDeviceKey(presented) : undefined;
  const wait = device ? limiter.acquire(`device:${device}`, { skipGlobal: true }) : limiter.acquire(req.ip ?? "");
  if (wait) {
    res.set("Retry-After", String(wait));
    res.status(429).json({ error: st("routes.auth.tooMany") });
    return;
  }
  let ok = false;
  let stored: string | undefined;
  let epoch: ReturnType<typeof tokenEpoch>;
  try {
    const password: string = req.body.password;
    stored = currentPasswordHash();
    epoch = tokenEpoch();
    const match = await bcrypt.compare(password, stored || await getDummyHash()); // 미설정 시 더미와 비교(항상 실패, 타이밍 일정)
    ok = match && !!stored;
  } finally {
    limiter.release(ok);
  }
  if (!ok) {
    res.status(401).json({ error: st("routes.auth.failed") });
    return;
  }
  // compare 도중 비밀번호나 세대 값이 바뀌었으면(변경·전체 로그아웃) 옛 자격으로 통과한 로그인이므로 발급하지 않는다.
  if (currentPasswordHash() !== stored || tokenEpoch() !== epoch) {
    res.status(401).json({ error: st("routes.auth.failed") });
    return;
  }
  const session = await issueSession();
  setSessionCookies(req, res, session);
  const ua = req.headers["user-agent"];
  securityPush("login", st("notify.security.login", { device: summarizeDevice(typeof ua === "string" ? ua : undefined) }), session.key);
  res.json(tokenBody(req, session));
});

/** 리프레시 토큰: 쿠키가 있으면 쿠키만 본다(쿠키가 있는데 실패하면 머리글로 우회하지 않는다). 쿠키를 못 쓰는 클라이언트만 머리글. */
authRouter.post("/refresh", async (req, res) => {
  if (config.authMode !== "password") {
    res.status(404).json({ error: st("routes.common.apiNotFound") });
    return;
  }
  if (!(await entryAllowed(req))) {
    res.status(403).json({ error: st("routes.common.authRequired") });
    return;
  }
  const header = req.get(REFRESH_TOKEN_HEADER);
  const token = req.cookies?.[REFRESH_COOKIE] || header;
  if (typeof token !== "string" || !token) {
    res.status(401).json({ error: st("routes.common.authRequired") });
    return;
  }
  const r = await rotateRefresh(token);
  if (r.kind === "rotated" || r.kind === "grace") { // 유예는 액세스 토큰만 준다(refresh가 없어 쿠키·본문 모두 리프레시를 싣지 않는다)
    setSessionCookies(req, res, r);
    res.json(tokenBody(req, r));
  } else if (r.kind === "reuse") {
    removeSubscriptionsByToken(r.key);
    securityPush("token-reuse", st("notify.security.tokenReuse"), r.key);
    clearSessionCookies(req, res);
    res.status(401).json({ error: st("routes.auth.failed"), code: "refresh_reuse" });
  } else {
    res.status(401).json({ error: st("routes.auth.failed") });
  }
});

authRouter.post("/logout", async (req, res) => {
  clearSessionCookies(req, res);
  // 이 기기만 서버에서도 무효로 만든다(액세스·리프레시 쿠키, Bearer, 리프레시 머리글 각각). 모드 조건: off 모드의 묵은 쿠키로 시크릿 검사가 throw하지 않게.
  if (config.authMode === "password") {
    for (const token of [req.cookies?.[ACCESS_COOKIE], req.cookies?.[REFRESH_COOKIE], bearerToken(req), req.get(REFRESH_TOKEN_HEADER)]) if (typeof token === "string" && token) await revokeSession(token);
  }
  res.json({ ok: true });
});

authRouter.post("/password", createAuthMiddleware(selectStrategy()), async (req, res) => {
  if (config.authMode !== "password") {
    res.status(404).json({ error: st("routes.common.apiNotFound") });
    return;
  }
  // 입력 검사는 시도 제한보다 먼저 한다 — limiter에 "실패 아님"으로 끝내는 길이 없어 400이 실패 횟수에 들어가기 때문.
  const { current, next } = req.body ?? {};
  if (typeof current !== "string" || !isValidNewPassword(next)) {
    res.status(400).json({ error: st("routes.auth.passwordInvalid") });
    return;
  }
  const wait = passwordLimiter.acquire(req.ip ?? ""); // 로그인과 따로 센다
  if (wait) {
    res.set("Retry-After", String(wait));
    res.status(429).json({ error: st("routes.auth.tooMany") });
    return;
  }
  let ok = false; // 해시 계산·저장·토큰 발급까지 끝나야 true. release는 finally에서 한 번만 부른다.
  try {
    const stored = currentPasswordHash();
    if (!(await bcrypt.compare(current, stored ?? await getDummyHash())) || !stored) {
      res.status(403).json({ error: st("routes.auth.currentWrong") });
      return;
    }
    try {
      // 지문이 바뀌기 전에 불러야 기존 기기들이 골라진다.
      const hash = await bcrypt.hash(next, config.bcryptCost);
      securityPush("password-changed", st("notify.security.passwordChanged"), req.auth?.tokenId);
      savePasswordHash(hash);
    } catch (error) {
      void reportError(error, { component: "auth", operation: "auth.password.save" });
      res.status(500).json({ error: st("routes.auth.saveFailed") });
      return;
    }
    const session = await issueSession(); // 새 해시로 바뀐 키로 서명
    setSessionCookies(req, res, session);
    res.json(tokenBody(req, session));
    ok = true;
  } finally {
    passwordLimiter.release(ok);
  }
});

// 로그인한 기기 목록과 원격 로그아웃. password 모드가 아니면 404.
const gate = createAuthMiddleware(selectStrategy());
const passwordOnly: RequestHandler = (_req, res, next) => {
  if (config.authMode === "password") return next();
  res.status(404).json({ error: st("routes.common.apiNotFound") });
};

// 비밀번호 재확인. 승인은 기기(토큰)별로 5분 유지되고, 시도 횟수도 기기별로 센다(다른 기기를 잠그지 않게).
authRouter.post("/reauth", gate, passwordOnly, async (req, res) => {
  const tokenId = req.auth?.tokenId;
  if (typeof req.body?.password !== "string" || !tokenId) {
    res.status(400).json({ error: st("routes.auth.failed") });
    return;
  }
  const wait = reauthLimiter.acquire(`reauth:${tokenId}`, { skipGlobal: true });
  if (wait) {
    res.set("Retry-After", String(wait));
    res.status(429).json({ error: st("routes.auth.tooMany") });
    return;
  }
  let ok = false;
  try {
    const stored = currentPasswordHash();
    ok = (await bcrypt.compare(req.body.password, stored || await getDummyHash())) && !!stored;
  } finally {
    reauthLimiter.release(ok);
  }
  if (!ok) {
    res.status(401).json({ error: st("routes.auth.failed"), code: "reauth_failed" });
    return;
  }
  const body: ReauthResponse = { ok: true, expiresAt: grantReauth(tokenId) };
  res.json(body);
});

authRouter.get("/reauth", gate, (req, res) => {
  const expiresAt = reauthExpiresAt(req.auth?.tokenId);
  const body: ReauthStatusResponse = config.authMode === "password"
    ? { required: true, verified: expiresAt !== undefined, ...(expiresAt !== undefined ? { expiresAt } : {}) }
    : { required: false, verified: true };
  res.json(body);
});

authRouter.get("/devices", gate, passwordOnly, (req, res) => {
  const devices = listSessions()
    .sort((a, b) => b.seen - a.seen)
    .map((r) => ({ id: r.id, issuedAt: r.iat * 1000, lastSeenAt: r.seen * 1000, ...(r.ua ? { userAgent: r.ua } : {}), current: r.id === req.auth?.tokenId }));
  const body: AuthDevicesResponse = { devices };
  res.json(body);
});

authRouter.delete("/devices/:id", gate, passwordOnly, requireReauth, (req, res) => {
  const id = String(req.params.id);
  if (id === req.auth?.tokenId) {
    res.status(400).json({ error: st("routes.auth.deviceCurrent") }); // 이 기기는 기존 로그아웃을 쓴다
    return;
  }
  const target = listSessions().find((r) => r.id === id);
  if (!target) {
    res.status(404).json({ error: st("routes.auth.deviceNotFound") });
    return;
  }
  revokeTokenId(id, target.exp);
  removeSubscriptionsByToken(id);
  securityPush("device-signed-out", st("notify.security.deviceSignedOut"), req.auth?.tokenId);
  res.json({ ok: true });
});

authRouter.post("/devices/sign-out-others", gate, passwordOnly, requireReauth, async (req, res) => {
  securityPush("others-signed-out", st("notify.security.othersSignedOut"), req.auth?.tokenId); // 지문이 바뀌기 전에 부른다
  revokeAllTokens(); // 세대 값이 바뀌어 이 기기 토큰도 무효가 되므로 새 토큰을 준다. 옛 구독은 자격 지문이 달라져 보낼 때 걸러진다.
  const session = await issueSession();
  setSessionCookies(req, res, session);
  res.json(tokenBody(req, session));
});

authRouter.use(passkeyRouter);
