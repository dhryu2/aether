import { FailureTracker } from "../providers/failureTracking";
/**
 * jose HS256 세션 토큰 발급/검증. 로그인 1건은 액세스(15분)·리프레시(30일, 회전) 토큰 한 쌍이고 둘 다 같은 기기 번호(sid)를 싣는다.
 * 시크릿은 process.env.AETHER_JWT_SECRET에서만(config.ts 금지).
 * 미설정 시 throw(fail-fast) — fallback 기본값 절대 금지(평문 누출 방지).
 */
import { createHmac, randomUUID } from "node:crypto";
import { currentPasswordHash, isTokenIssued, isTokenKnown, isTokenRevoked, listSessions, noteTokenIssued, revokeTokenId, rotateRefreshRecord, tokenEpoch, tokenKey } from "./passwordHash";

const failures = new FailureTracker();

const ISSUER = "aether";
const AUDIENCE = "aether-web";

/** HS256은 시크릿이 곧 서명 키 — 짧으면 오프라인 brute-force로 토큰 위조 가능. 32바이트(256비트) 이상 강제. */
export const MIN_JWT_SECRET_BYTES = 32;

function secret(): Uint8Array {
  const s = process.env.AETHER_JWT_SECRET;
  if (!s) throw new Error("AETHER_JWT_SECRET 미설정 — password 모드에는 .env에 JWT 시크릿이 필요합니다.");
  if (Buffer.byteLength(s, "utf8") < MIN_JWT_SECRET_BYTES) {
    throw new Error(`AETHER_JWT_SECRET가 너무 짧습니다 — HS256은 ${MIN_JWT_SECRET_BYTES}바이트(256비트) 이상 권장 (예: openssl rand -base64 48).`);
  }
  // 서명 키 = 시크릿 + 현재 비밀번호 해시 + 세대 값. 비밀번호가 바뀌거나(저장·.env 교체) 세대 값이 돌면 이전 토큰이 모두 무효가 된다.
  // shortcut: .env 해시를 옛 값으로 되돌리면 그 해시 시절의 옛 토큰이 살아난다, 막으려면 해시 변화 감지가 더 필요하다.
  return createHmac("sha256", s).update(`${currentPasswordHash() ?? ""}\0${tokenEpoch()}`).digest();
}

/** 리프레시 토큰 번호는 기기 번호와 세대에서 정해진다 — 유예 응답이 현재 세대 토큰을 같은 번호로 다시 서명할 수 있게. 원문 sid가 파일에 없어 파일과 서명 재료만으로는 만들 수 없다. */
function refreshJti(sid: string, gen: number): string {
  return createHmac("sha256", secret()).update(`refresh\0${sid}\0${gen}`).digest("hex");
}

const ACCESS_TTL = "15m";
const REFRESH_TTL = "30d";
const REFRESH_TTL_SEC = 30 * 24 * 60 * 60;

type Typ = "access" | "refresh";

async function sign(typ: Typ, sid: string, jti: string, exp: string | number, extra: Record<string, unknown> = {}, key: Uint8Array = secret()): Promise<string> {
  const { SignJWT } = await import("jose"); // 비밀번호 모드에서만 불러온다
  return new SignJWT({ sub: "owner", typ, sid, ...extra })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuer(ISSUER)
    .setAudience(AUDIENCE)
    .setIssuedAt()
    .setJti(jti)
    .setExpirationTime(exp)
    .sign(key);
}

/**
 * 새 로그인 1건: 기기 번호(sid)를 새로 만들어 액세스(15분)·리프레시(30일) 토큰 한 쌍을 서명하고 기기 기록에 적는다.
 * 기록을 적지 못하면 throw(로그인 실패). 옵션은 시험이 과거 만료 토큰을 만들 때 쓴다(jose 형식 문자열 또는 절대 만료 unix초).
 */
export async function issueSession(opts: { accessExp?: string | number; refreshExp?: string | number } = {}): Promise<{ access: string; refresh: string; key: string }> {
  // 서명 키와 리프레시 번호는 await 전에 한 번만 잡는다 — 서명 도중 비밀번호가 바뀌어도 두 토큰이 새 키로 나가지 않게(나가면 옛 로그인이 30일 토큰을 얻는다).
  const signKey = secret();
  const sid = randomUUID();
  const refreshId = refreshJti(sid, 1);
  const { decodeJwt } = await import("jose");
  const access = await sign("access", sid, randomUUID(), opts.accessExp ?? ACCESS_TTL, {}, signKey);
  const refresh = await sign("refresh", sid, refreshId, opts.refreshExp ?? REFRESH_TTL, { gen: 1 }, signKey);
  const { jti, iat, exp } = decodeJwt(refresh);
  const key = tokenKey(sid);
  noteTokenIssued(key, iat!, exp!, tokenKey(jti!));
  return { access, refresh, key };
}

/** 시험 호환용: 액세스 토큰만 돌려준다(리프레시 토큰은 버린다). */
export async function signSession(expiration?: string | number): Promise<string> {
  return (await issueSession({ accessExp: expiration })).access;
}

/**
 * 서명·클레임이 맞고 지정한 종류(typ)인 토큰의 클레임. ignoreExpiry면 만료는 보지 않는다.
 * 검증 실패(만료·변조·종류 불일치)는 undefined, 검증기 설정 실패는 throw.
 */
async function claimsOf(token: string, typ: Typ | undefined, ignoreExpiry = false) {
  const { jwtVerify, errors } = await import("jose"); // 비밀번호 모드에서만 불러온다
  try {
    const key = secret();
    failures.clear("auth.token.config");
    const { payload } = await jwtVerify(token, key, { algorithms: ["HS256"], issuer: ISSUER, audience: AUDIENCE, ...(ignoreExpiry ? { currentDate: new Date(0) } : {}) });
    const t = payload.typ;
    if (typeof payload.sid !== "string" || !payload.sid || !payload.jti || (t !== "access" && t !== "refresh") || (typ && t !== typ)) return undefined;
    return { ...payload, sid: payload.sid, jti: payload.jti, typ: t };
  } catch (error) {
    if (error instanceof errors.JOSEError) return undefined;
    throw error;
  }
}

/** 만료 무시 여부만 다른 두 검증이 같이 쓴다. 검증기 설정 실패는 보고하고 거부한다. */
async function accessAlive(token: string, ignoreExpiry: boolean): Promise<boolean> {
  try {
    const payload = await claimsOf(token, "access", ignoreExpiry);
    if (!payload) return false;
    const key = tokenKey(payload.sid);
    return isTokenIssued(key) && !isTokenRevoked(key); // 기록에 없는 토큰(위조)과 폐기한 기기는 거부
  } catch (error) {
    failures.report(error, { component: "auth", operation: "auth.token.config" });
    return false;
  }
}

/** 인증용. 액세스 토큰만 통과한다(리프레시 토큰은 거부). */
export const verifySession = (token: string): Promise<boolean> => accessAlive(token, false);

/**
 * 열려 있는 스트림이 자격을 다시 볼 때 쓴다. 액세스 토큰의 15분 만료는 보지 않고 기기 기록이 살아 있는지만 본다.
 * 기기 로그아웃·재사용 탐지·전체 로그아웃·리프레시 만료면 false.
 */
export const sessionStillValid = (token: string): Promise<boolean> => accessAlive(token, true);

export type RefreshResult =
  | { kind: "rotated"; access: string; refresh: string; key: string }
  | { kind: "grace"; access: string; key: string }
  | { kind: "reuse"; key: string }
  | { kind: "invalid" };

/**
 * 리프레시 토큰을 새 액세스 토큰으로 바꾼다. 현재 토큰이면 새 리프레시 토큰으로 회전하고(rotated),
 * 방금 회전된 직전 토큰이 유예 안에 다시 오면 새 액세스 토큰만 준다(grace — 리프레시 토큰은 주지 않는다). 유예가 지난 옛 토큰은 탈취로 보고 기기를 폐기한다(reuse).
 * 비교·기록은 서명 검증 뒤 await 없이 한 번에 하고, 서명은 그 뒤에 한다.
 */
export async function rotateRefresh(token: string): Promise<RefreshResult> {
  const claims = await claimsOf(token, "refresh");
  if (!claims) return { kind: "invalid" };
  const key = tokenKey(claims.sid);
  const nextExp = Math.floor(Date.now() / 1000) + REFRESH_TTL_SEC;
  const r = rotateRefreshRecord(key, tokenKey(claims.jti), (gen) => tokenKey(refreshJti(claims.sid, gen)), nextExp);
  if (r.kind === "invalid") return { kind: "invalid" };
  if (r.kind === "reuse") return { kind: "reuse", key };
  const access = await sign("access", claims.sid, randomUUID(), ACCESS_TTL);
  if (r.kind === "grace") return { kind: "grace", access, key }; // 새 리프레시 토큰은 주지 않는다 — 직전 토큰을 낸 쪽에 현재 토큰을 넘기지 않게(이미 회전한 쪽이 쿠키로 받았다)
  return { kind: "rotated", access, refresh: await sign("refresh", claims.sid, refreshJti(claims.sid, r.gen), nextExp, { gen: r.gen }), key };
}

/**
 * 이 기기만 폐기한다(이 기기 로그아웃). 액세스·리프레시 어느 토큰이든 되고 만료돼도 된다.
 * 서명·클레임 검증을 통과한 토큰만 적는다 — 공개 경로에서 임의 값으로 파일이 커지지 않게.
 */
export async function revokeSession(token: string): Promise<void> {
  const payload = await claimsOf(token, undefined, true);
  if (!payload) return;
  const key = tokenKey(payload.sid);
  const rec = listSessions().find((r) => r.id === key);
  if (rec) revokeTokenId(key, rec.exp);
}

/**
 * 로그인 시도 칸을 정하는 용도: 지금 키로 서명되고 기기 기록이 남아 있으면(만료돼도) 그 기기 번호의 해시를 돌려준다.
 * 만료는 보지 않으므로 인증에는 쓰지 않는다. 서명이 틀리거나 기록에 없으면 undefined.
 */
export async function knownDeviceKey(token: string): Promise<string | undefined> {
  const payload = await claimsOf(token, undefined, true);
  const key = payload && tokenKey(payload.sid);
  return key && isTokenKnown(key) ? key : undefined;
}

/** 이미 검증한 토큰의 기기 번호(sid)·토큰 번호·발급·만료(unix초). 서명은 다시 보지 않는다. 모양이 틀리면 undefined. */
export async function tokenClaims(token: string): Promise<{ sid: string; jti: string; iat: number; exp: number } | undefined> {
  const { decodeJwt } = await import("jose");
  const { sid, jti, iat, exp } = decodeJwt(token);
  return typeof sid === "string" && sid && jti && typeof iat === "number" && typeof exp === "number" ? { sid, jti, iat, exp } : undefined;
}

/** 푸시 구독에 찍는 자격 지문. 서명 키에서 나온 값이라 비밀번호나 세대 값이 바뀌면 달라지고, 키는 드러나지 않는다. */
export function credentialStamp(): string {
  // 해시를 읽지 못하면(파일 깨짐·권한) 빈 해시로 지문을 만들지 않고 throw — 호출자가 "보내지 않음"으로만 처리하게.
  if (!currentPasswordHash()) throw new Error("비밀번호 해시를 읽지 못해 자격 지문을 만들 수 없다");
  return createHmac("sha256", secret()).update("push-subscription").digest("hex");
}
