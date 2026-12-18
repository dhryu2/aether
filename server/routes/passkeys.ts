/**
 * 패스키(WebAuthn) 라우트(password 모드 전용). routes/auth.ts가 /api/auth 아래에 mount한다.
 *   GET  /passkey/status · POST /passkey/login/options·verify → 공개(입구 검사). 로그인 성공 시 비밀번호 로그인과 같은 세션을 발급
 *   GET  /passkeys · POST /passkeys/register/options·verify · DELETE /passkeys/:id → 게이트(등록·삭제는 재확인 필요)
 *   POST /reauth/passkey/options·verify → 비밀번호 대신 패스키로 재확인
 * 비밀번호 로그인·재확인은 그대로 남는다(패스키를 잃어도 잠기지 않게).
 */
import { Router, type Request, type RequestHandler, type Response } from "express";
import { config } from "../config";
import { issueSession } from "../auth/jwt";
import { deletePasskey, finishAuthentication, finishRegistration, hasPasskey, listPasskeys, PasskeyStoreUnreadable, rpFromRequest, startAuthentication, startRegistration, type Rp } from "../auth/passkeys";
import { grantReauth, requireReauth } from "../auth/reauth";
import { createLoginLimiter } from "../auth/loginLimiter";
import { securityPush, setSessionCookies, summarizeDevice, tokenBody } from "../auth/sessionHttp";
import { createAuthMiddleware, entryAllowed, selectStrategy } from "../middleware/auth";
import { st } from "../i18n";
import type { PasskeyListResponse, PasskeyRegisterResponse, PasskeyStatusResponse, ReauthResponse } from "../../shared/http";

export const passkeyRouter = Router();

const gate = createAuthMiddleware(selectStrategy());
const loginLimiter = createLoginLimiter();
const reauthLimiter = createLoginLimiter(); // 기기별로 센다

const passwordOnly: RequestHandler = (_req, res, next) => {
  if (config.authMode === "password") return next();
  res.status(404).json({ error: st("routes.common.apiNotFound") });
};
/** 입구 자격이 없는 요청은 어떤 처리보다 먼저 돌려보낸다. */
const entry: RequestHandler = async (req, res, next) => {
  if (await entryAllowed(req)) return next();
  res.status(403).json({ error: st("routes.common.authRequired") });
};

const failed = (res: Response) => void res.status(401).json({ error: st("routes.auth.passkeyFailed"), code: "passkey_failed" });
/** 패스키를 쓸 수 없는 주소(IP 등)면 400을 보내고 null. */
function rpOr400(req: Request, res: Response): Rp | null {
  const rp = rpFromRequest(req);
  if (!rp) res.status(400).json({ error: st("routes.auth.passkeyUnsupportedOrigin"), code: "passkey_unsupported_origin" });
  return rp;
}
/** { challengeId, credential } 모양 검사. 틀리면 400(실패 횟수에 넣지 않는다). */
function verifyBody(req: Request, res: Response): { challengeId: string; credential: { id: string } } | null {
  const { challengeId, credential } = req.body ?? {};
  if (typeof challengeId !== "string" || typeof credential?.id !== "string" || typeof credential?.response !== "object" || !credential.response) {
    res.status(400).json({ error: st("routes.auth.passkeyFailed"), code: "passkey_failed" });
    return null;
  }
  return { challengeId, credential };
}

passkeyRouter.get("/passkey/status", passwordOnly, entry, (req, res) => {
  const rp = rpFromRequest(req);
  const body: PasskeyStatusResponse = { available: !!rp && hasPasskey(rp.rpId), supportedOrigin: !!rp };
  res.json(body);
});

// 로그인 옵션 요청은 challenge 저장 칸(256개)을 채워 정상 challenge를 밀어내지 못하게 접속 주소별로 분당 횟수를 센다.
const OPTIONS_PER_MIN = 60;
const OPTIONS_TOTAL_PER_MIN = 120; // 모든 주소 합계 상한. challenge 저장 칸(256)보다 작게 둔다.
const optionHits = new Map<string, { n: number; resetAt: number }>();
let optionTotal = { n: 0, resetAt: 0 };
/** 요청해도 되면 0, 아니면 다시 시도까지 남은 초. */
function optionsWait(peer: string): number {
  const now = Date.now();
  if (optionHits.size >= 1000) for (const [k, v] of optionHits) if (v.resetAt <= now) optionHits.delete(k);
  if (optionTotal.resetAt <= now) optionTotal = { n: 0, resetAt: now + 60_000 };
  if (optionTotal.n >= OPTIONS_TOTAL_PER_MIN) return Math.ceil((optionTotal.resetAt - now) / 1000);
  let h = optionHits.get(peer);
  if (!h || h.resetAt <= now) {
    if (optionHits.size >= 1000) return Math.ceil((optionTotal.resetAt - now) / 1000); // 기록 칸이 가득 차면 새 주소는 만료를 기다린다
    optionHits.set(peer, (h = { n: 0, resetAt: now + 60_000 }));
  }
  if (h.n >= OPTIONS_PER_MIN) return Math.ceil((h.resetAt - now) / 1000);
  h.n += 1;
  optionTotal.n += 1;
  return 0;
}

passkeyRouter.post("/passkey/login/options", passwordOnly, entry, async (req, res) => {
  const rp = rpOr400(req, res);
  if (!rp) return;
  const wait = optionsWait(req.ip ?? "");
  if (wait) {
    res.set("Retry-After", String(wait));
    res.status(429).json({ error: st("routes.auth.tooMany") });
    return;
  }
  const out = await startAuthentication("login", rp);
  if (!out) return failed(res);
  res.json(out);
});

passkeyRouter.post("/passkey/login/verify", passwordOnly, entry, async (req, res) => {
  const rp = rpOr400(req, res);
  if (!rp) return;
  const body = verifyBody(req, res);
  if (!body) return;
  const wait = loginLimiter.acquire(req.ip ?? "");
  if (wait) {
    res.set("Retry-After", String(wait));
    res.status(429).json({ error: st("routes.auth.tooMany") });
    return;
  }
  let ok = false;
  try {
    ok = await finishAuthentication("login", rp, undefined, body.challengeId, body.credential);
  } finally {
    loginLimiter.release(ok);
  }
  if (!ok) return failed(res);
  const session = await issueSession();
  setSessionCookies(req, res, session);
  const ua = req.headers["user-agent"];
  securityPush("login", st("notify.security.passkeyLogin", { device: summarizeDevice(typeof ua === "string" ? ua : undefined) }), session.key);
  res.json(tokenBody(req, session));
});

/** 패스키 파일을 못 읽어 쓰기를 거부한 경우는 500으로 답하고 undefined를 돌려준다. 다른 오류는 그대로 던진다. */
function storeFailed(res: Response, error: unknown): undefined {
  if (!(error instanceof PasskeyStoreUnreadable)) throw error;
  res.status(500).json({ error: st("routes.auth.passkeyStoreFailed") });
  return undefined;
}

passkeyRouter.get("/passkeys", gate, passwordOnly, (_req, res) => {
  const body: PasskeyListResponse = { passkeys: listPasskeys() };
  res.json(body);
});

passkeyRouter.post("/passkeys/register/options", gate, passwordOnly, requireReauth, async (req, res) => {
  const rp = rpOr400(req, res);
  if (!rp || !req.auth?.tokenId) return;
  const out = await startRegistration(rp, req.auth.tokenId, req.body?.name).catch((e) => storeFailed(res, e));
  if (!out) return;
  if (out === "limit") {
    res.status(409).json({ error: st("routes.auth.passkeyLimit"), code: "passkey_limit" });
    return;
  }
  res.json(out);
});

passkeyRouter.post("/passkeys/register/verify", gate, passwordOnly, requireReauth, async (req, res) => {
  const rp = rpOr400(req, res);
  const tokenId = req.auth?.tokenId;
  if (!rp || !tokenId) return;
  const body = verifyBody(req, res);
  if (!body) return;
  const out = await finishRegistration(rp, tokenId, body.challengeId, body.credential).catch((e) => storeFailed(res, e));
  if (out === undefined) return; // 파일 문제로 이미 응답했다
  if (out === "limit") {
    res.status(409).json({ error: st("routes.auth.passkeyLimit"), code: "passkey_limit" });
    return;
  }
  if (!out) return failed(res);
  securityPush("passkey-added", st("notify.security.passkeyAdded"), tokenId);
  const resBody: PasskeyRegisterResponse = { ok: true, passkey: out };
  res.json(resBody);
});

passkeyRouter.delete("/passkeys/:id", gate, passwordOnly, requireReauth, (req, res) => {
  let removed: boolean;
  try {
    removed = deletePasskey(String(req.params.id));
  } catch (e) {
    storeFailed(res, e);
    return;
  }
  if (!removed) {
    res.status(404).json({ error: st("routes.auth.passkeyNotFound"), code: "passkey_not_found" });
    return;
  }
  securityPush("passkey-removed", st("notify.security.passkeyRemoved"), req.auth?.tokenId);
  res.json({ ok: true });
});

passkeyRouter.post("/reauth/passkey/options", gate, passwordOnly, async (req, res) => {
  const rp = rpOr400(req, res);
  if (!rp || !req.auth?.tokenId) return;
  const out = await startAuthentication("reauth", rp, req.auth.tokenId);
  if (!out) return failed(res);
  res.json(out);
});

passkeyRouter.post("/reauth/passkey/verify", gate, passwordOnly, async (req, res) => {
  const rp = rpOr400(req, res);
  const tokenId = req.auth?.tokenId;
  if (!rp || !tokenId) return;
  const body = verifyBody(req, res);
  if (!body) return;
  const wait = reauthLimiter.acquire(`reauth-passkey:${tokenId}`, { skipGlobal: true });
  if (wait) {
    res.set("Retry-After", String(wait));
    res.status(429).json({ error: st("routes.auth.tooMany") });
    return;
  }
  let ok = false;
  try {
    ok = await finishAuthentication("reauth", rp, tokenId, body.challengeId, body.credential);
  } finally {
    reauthLimiter.release(ok);
  }
  if (!ok) return failed(res);
  const out: ReauthResponse = { ok: true, expiresAt: grantReauth(tokenId) };
  res.json(out);
});
