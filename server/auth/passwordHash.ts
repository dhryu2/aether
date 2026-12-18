/**
 * 비밀번호 해시 저장소. 데이터 폴더의 auth-password.json이 먼저, 없으면 .env의 AETHER_PASSWORD_HASH.
 * 캐시하지 않고 매번 읽는다 — 파일을 지우면 재시작 없이 .env 값으로 돌아간다.
 * 파일이 있는데 읽지 못하면(깨짐·권한) 없는 것으로 보지 않고 해시 없음으로 거절한다.
 * 같은 폴더의 auth-state.json은 로그인 토큰 서명 키에 섞는 세대 값(무작위)과 폐기한 기기 번호 목록, 로그인한 기기 기록이다.
 * 기기 기록은 서버가 발급한 로그인의 목록이기도 하다. 기기 하나(로그인 1건)는 바뀌지 않는 번호(sid)로 구분하고,
 * 액세스 토큰(15분)은 그 기기의 기록이 살아 있는 동안만 통과한다. 기록에는 현재 리프레시 토큰(30일, 쓸 때마다 새것으로 회전)의
 * 해시와 직전 것의 해시(짧은 유예 시간)가 있어, 이미 쓴 리프레시 토큰이 유예 뒤에 다시 오면 재사용으로 보고 그 기기를 폐기한다.
 * 키와 토큰 번호는 해시로만 적는다 — 같은 계정의 다른 프로세스가 이 파일과 서명 재료를 다 읽어도
 * 유효한 기기 번호·토큰 번호를 알 수 없다(목록에 없는 토큰은 거부된다).
 * 세대 값은 비밀번호를 저장할 때마다 바뀌고, 파일이 없어지면 새로 만든다(옛 토큰은 되살아나지 않는다).
 * ⚠️ 해시를 로깅하지 않는다.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { config } from "../config";
import { FailureTracker } from "../providers/failureTracking";
import { closeAllLiveStreams, closeLiveStreamsFor } from "./liveStreams";
import { clearReauth } from "./reauth";
import { deleteAllPasskeys } from "./passkeys";

const failures = new FailureTracker();
const BCRYPT_SHAPE = /^\$2[aby]\$\d{2}\$[./A-Za-z0-9]{53}$/;

const storeFile = (dir: string = config.dataDir) => path.join(dir, "auth-password.json");
const stateFile = (dir: string = config.dataDir) => path.join(dir, "auth-state.json");

/** tmp에 쓰고 rename으로 교체한다(0600). 실패하면 tmp를 지우고 throw. */
function atomicWrite(file: string, text: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${crypto.randomBytes(6).toString("hex")}.tmp`;
  try {
    fs.writeFileSync(tmp, text, { mode: 0o600, flag: "wx" });
    fs.renameSync(tmp, file);
  } catch (error) {
    fs.rmSync(tmp, { force: true });
    throw error;
  }
}

/** undefined = 파일 없음, null = 있는데 쓸 수 없음(권한·깨짐·모양 불일치). */
function readStored(): string | undefined | null {
  const file = storeFile();
  try {
    const hash = JSON.parse(fs.readFileSync(file, "utf8"))?.hash;
    if (typeof hash === "string" && BCRYPT_SHAPE.test(hash)) {
      failures.recoveredFile(file);
      return hash;
    }
    throw new Error("auth-password.json의 hash가 bcrypt 모양이 아니다");
  } catch (error) {
    failures.file(error, { component: "auth", operation: "auth.password.read" }, file);
    return (error as NodeJS.ErrnoException)?.code === "ENOENT" ? undefined : null;
  }
}

/** 저장 파일이 있으면 그 해시(읽지 못하면 undefined = 거절), 없을 때만 .env 값. */
export function currentPasswordHash(): string | undefined {
  const stored = readStored();
  if (stored === null) return undefined;
  return stored ?? (process.env.AETHER_PASSWORD_HASH || undefined);
}

/**
 * 로그인한 기기 기록. 로그인할 때 만들고, 인증을 통과할 때 마지막 사용 시각을 갱신한다. 키는 tokenKey(sid).
 * exp는 현재 리프레시 토큰의 만료(unix초)이고 회전마다 밀린다. refreshHash 등은 리프레시 jti의 tokenKey.
 */
type SessionRecord = { iat: number; exp: number; seen: number; ua?: string; gen: number; refreshHash: string; prevRefreshHash?: string; prevUntil?: number };
type AuthState = { epoch: string; revoked: Record<string, number>; sessions: Record<string, SessionRecord> };

function writeState(state: AuthState, dir?: string): void {
  atomicWrite(stateFile(dir), JSON.stringify(state));
}

function freshState(dir?: string): AuthState {
  const state: AuthState = { epoch: crypto.randomBytes(32).toString("hex"), revoked: {}, sessions: {} };
  writeState(state, dir);
  return state;
}

/** 없거나 깨졌으면 새 세대 값을 만들어 저장한다(모든 토큰이 무효가 되는 쪽). 그 밖의 읽기 오류(권한·폴더)는 throw. */
function readState(): AuthState {
  let raw: string;
  try {
    raw = fs.readFileSync(stateFile(), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code !== "ENOENT") throw error;
    return freshState();
  }
  try {
    const v = JSON.parse(raw);
    const revoked = v?.revoked;
    if (typeof v?.epoch === "string" && /^[0-9a-f]{64}$/.test(v.epoch) && revoked && typeof revoked === "object" && !Array.isArray(revoked)
      && Object.values(revoked).every((e) => typeof e === "number")) {
      // sessions 칸은 옛 파일에 없을 수 있다. 없거나 모양이 틀려도 세대 값을 새로 만들지 않고 빈 값으로 본다.
      // 키가 해시 모양이 아닌 항목과 refreshHash가 없는 옛 형식 기록은 버린다(옛 토큰은 무효, 한 번 다시 로그인한다).
      const raw = v.sessions;
      const sessions: Record<string, SessionRecord> = {};
      if (raw && typeof raw === "object" && !Array.isArray(raw)) for (const [k, r] of Object.entries(raw)) if (KEY_SHAPE.test(k) && typeof (r as SessionRecord)?.refreshHash === "string") sessions[k] = r as SessionRecord;
      return { epoch: v.epoch, revoked, sessions };
    }
  } catch { /* 아래에서 새로 만든다 */ }
  return freshState();
}

/** 기기 번호(sid)·토큰 번호(jti)의 해시. 파일에는 이 값만 적는다. */
export function tokenKey(jti: string): string {
  return crypto.createHash("sha256").update(jti).digest("hex");
}

const KEY_SHAPE = /^[0-9a-f]{64}$/;

/** 서명 키에 섞는 세대 값. */
export function tokenEpoch(): string {
  return readState().epoch;
}

export function isTokenRevoked(key: string): boolean {
  return Object.hasOwn(readState().revoked, key);
}

/** 토큰 하나(tokenKey 값)를 폐기 목록에 적는다. exp(unix초)가 지난 항목은 이때 함께 지운다. */
export function revokeTokenId(key: string, exp: number): void {
  const state = readState();
  const nowSec = Math.floor(Date.now() / 1000);
  for (const [id, e] of Object.entries(state.revoked)) if (e <= nowSec) delete state.revoked[id];
  state.revoked[key] = exp;
  delete state.sessions[key];
  writeState(state);
  closeLiveStreamsFor(key);
  clearReauth(key);
}

/** 세대 값을 새로 만들어 모든 토큰을 무효로 한다(기기 기록도 비워진다). */
export function revokeAllTokens(): void {
  deleteAllPasskeys(); // 패스키는 비밀번호 없이 로그인하는 길이라 함께 지운다
  freshState();
  closeAllLiveStreams();
  clearReauth();
}

const SEEN_WRITE_GAP_SEC = 5 * 60; // 이 안의 재요청은 파일에 쓰지 않는다
const UA_MAX = 300;
// 만료된 토큰의 기록도 쿠키가 남는 기간만큼은 둔다 — 만료 토큰을 실은 로그인을 "알려진 기기"로 알아보려는 용도(isTokenKnown).
const EXPIRED_KEEP_SEC = 400 * 24 * 60 * 60;

/** 새로 로그인한 기기를 목록에 적는다(리프레시 1세대). 쓰기가 실패하면 throw(발급 실패로 보인다). 오래 지난 만료 항목은 이때 정리한다. */
export function noteTokenIssued(key: string, iat: number, exp: number, refreshHash: string): void {
  const state = readState();
  const nowSec = Math.floor(Date.now() / 1000);
  for (const [id, r] of Object.entries(state.sessions)) if (r.exp + EXPIRED_KEEP_SEC <= nowSec) delete state.sessions[id];
  state.sessions[key] = { iat, exp, seen: nowSec, gen: 1, refreshHash };
  writeState(state);
}

/** 발급 목록에 있고 만료되지 않았으며 폐기되지 않은 토큰인가. */
export function isTokenIssued(key: string): boolean {
  const r = readState().sessions[key];
  return !!r && r.exp > Math.floor(Date.now() / 1000);
}

/** 발급 목록에 남아 있는가(만료 무관). 폐기하면 기록이 지워지므로 폐기된 토큰은 해당되지 않는다. */
export function isTokenKnown(key: string): boolean {
  return Object.hasOwn(readState().sessions, key);
}

/** 검증을 통과한 토큰의 기기 기록을 갱신한다. 기록이 없으면 만들지 않는다. 최근에 같은 ua로 적었으면 쓰지 않는다. */
export function noteSessionSeen(key: string, ua?: string): void {
  const state = readState();
  const prev = state.sessions[key];
  if (!prev) return;
  const nowSec = Math.floor(Date.now() / 1000);
  const userAgent = ua?.slice(0, UA_MAX) || undefined;
  if (nowSec - prev.seen < SEEN_WRITE_GAP_SEC && prev.ua === userAgent) return;
  const { ua: _drop, ...rest } = prev;
  state.sessions[key] = { ...rest, seen: nowSec, ...(userAgent ? { ua: userAgent } : {}) };
  writeState(state);
}

export const REFRESH_GRACE_SEC = 15; // 회전 직후 직전 리프레시 토큰을 받아 주는 시간(동시 요청·응답 유실 대비)

export type RefreshRotation =
  | { kind: "rotated"; gen: number }
  | { kind: "grace"; gen: number; exp: number }
  | { kind: "reuse" }
  | { kind: "invalid" };

/**
 * 리프레시 토큰 하나(presentedHash)를 기기 기록과 맞춰 본다. 읽기·비교·쓰기를 await 없이 한 덩어리로 해서
 * 같은 토큰이 동시에 오면 하나만 회전하고 나머지는 유예로 처리된다.
 * 현재 토큰이면 회전(새 해시·새 만료를 적고 직전 것을 유예 시간 동안 남긴다), 유예 안의 직전 토큰이면 기록을 그대로 두고 grace(현재 세대와 만료를 실어 보낸다),
 * 그 밖의 옛 토큰이면 재사용으로 보고 그 기기를 폐기한다.
 */
export function rotateRefreshRecord(key: string, presentedHash: string, nextHashOf: (gen: number) => string, nextExp: number): RefreshRotation {
  const state = readState();
  const rec = state.sessions[key];
  const nowSec = Math.floor(Date.now() / 1000);
  if (!rec || rec.exp <= nowSec || Object.hasOwn(state.revoked, key)) return { kind: "invalid" };
  if (presentedHash === rec.refreshHash) {
    const gen = rec.gen + 1;
    state.sessions[key] = { ...rec, gen, refreshHash: nextHashOf(gen), prevRefreshHash: rec.refreshHash, prevUntil: nowSec + REFRESH_GRACE_SEC, exp: nextExp };
    writeState(state);
    return { kind: "rotated", gen };
  }
  if (presentedHash === rec.prevRefreshHash && nowSec <= (rec.prevUntil ?? 0)) return { kind: "grace", gen: rec.gen, exp: rec.exp };
  revokeTokenId(key, rec.exp);
  return { kind: "reuse" };
}

/** 지금 유효한 기기 기록(폐기·만료 제외). */
export function listSessions(): (SessionRecord & { id: string })[] {
  const state = readState();
  const nowSec = Math.floor(Date.now() / 1000);
  return Object.entries(state.sessions)
    .filter(([id, r]) => r.exp > nowSec && !Object.hasOwn(state.revoked, id))
    .map(([id, r]) => ({ id, ...r }));
}

/** 새 비밀번호 규칙: 8자 이상이고 bcrypt가 자르지 않는 72바이트 이하. 변경 API와 첫 설정이 같이 쓴다. */
export function isValidNewPassword(v: unknown): v is string {
  return typeof v === "string" && v.length >= 8 && Buffer.byteLength(v, "utf8") <= 72;
}

/**
 * dir을 생략하면 현재 데이터 폴더. 첫 설정은 사용자가 고른 폴더를 넘긴다.
 * 세대 값을 먼저 쓰고 해시를 쓴다 — 해시 쓰기가 실패해도 "비밀번호는 그대로, 모두 로그아웃"일 뿐이고
 * 반대 순서면 세대 쓰기 실패 뒤 파일 삭제로 옛 토큰이 살아날 길이 남는다.
 */
export function savePasswordHash(hash: string, dir: string = config.dataDir): void {
  deleteAllPasskeys(dir); // 패스키는 비밀번호 없이 로그인하는 길이라 함께 지운다(실패하면 비밀번호도 바꾸지 않는다)
  freshState(dir);
  atomicWrite(storeFile(dir), JSON.stringify({ hash }));
  closeAllLiveStreams();
  clearReauth();
}
