/**
 * 패스키(WebAuthn) 저장소와 검증. 데이터 폴더의 auth-passkeys.json(0600)에 공개키만 둔다(비밀은 기기 안에 있다).
 * 캐시하지 않고 매번 읽는다. 파일이 깨졌으면 읽기는 패스키 없음으로 보고 오류를 한 번 보고한다(비밀번호 길은 그대로 열려 있다).
 * 다만 있는 파일을 읽지 못하면 쓰기는 거부한다(PasskeyStoreUnreadable) — 빈 목록으로 덮어써 등록된 패스키를 잃지 않게.
 * 패스키는 등록한 도메인(rpId)에서만 쓸 수 있다. 그 rpId의 패스키만 옵션에 싣고 검증한다.
 * challenge는 메모리에만 두고(5분, 한 번만 쓴다) 검증을 시도하면 결과와 무관하게 먼저 지운다.
 * @simplewebauthn/server는 불러올 때 Node 실험 기능 경고를 찍으므로 쓸 때 늦게 불러온다.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import type { Request } from "express";
import type { AuthenticationResponseJSON, RegistrationResponseJSON } from "@simplewebauthn/server";
import { config } from "../config";
import { FailureTracker } from "../providers/failureTracking";
import type { PasskeyAuthOptionsResponse, PasskeyItem, PasskeyRegisterOptionsResponse, PasskeyRequestOptionsJSON, PasskeyCreationOptionsJSON } from "../../shared/http";

export const MAX_PASSKEYS = 20;
export const CHALLENGE_TTL_MS = 5 * 60 * 1000;
const MAX_CHALLENGES = 256;
const NAME_MAX = 60;
const DEFAULT_NAME = "Passkey";

type PasskeyRecord = { id: string; publicKey: string; counter: number; transports?: string[]; name: string; rpId: string; createdAt: number; lastUsedAt?: number };
type Store = { userId: string; passkeys: PasskeyRecord[] };

const failures = new FailureTracker();
const storeFile = () => path.join(config.dataDir, "auth-passkeys.json");
const lib = () => import("@simplewebauthn/server");
const bytes = (b64url: string) => new Uint8Array(Buffer.from(b64url, "base64url"));

const isRecord = (r: unknown): r is PasskeyRecord => {
  const v = r as PasskeyRecord;
  return !!v && typeof v.id === "string" && typeof v.publicKey === "string" && typeof v.counter === "number" && typeof v.name === "string"
    && typeof v.rpId === "string" && typeof v.createdAt === "number";
};

/** 있는 패스키 파일을 읽지 못해 쓰기를 거부할 때 던진다. */
export class PasskeyStoreUnreadable extends Error {}

function parseStore(file: string): Store {
  const v = JSON.parse(fs.readFileSync(file, "utf8"));
  if (typeof v?.userId !== "string" || !Array.isArray(v.passkeys)) throw new Error("auth-passkeys.json 모양이 맞지 않는다");
  return { userId: v.userId, passkeys: v.passkeys.filter(isRecord) };
}

/** 파일이 없으면 통과(첫 등록), 있는데 읽지 못하면 PasskeyStoreUnreadable. */
export function assertPasskeyStoreWritable(): void {
  const file = storeFile();
  try {
    parseStore(file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw new PasskeyStoreUnreadable("auth-passkeys.json을 읽지 못해 쓰지 않는다", { cause: error });
  }
}

function readStore(): Store {
  const file = storeFile();
  try {
    const store = parseStore(file);
    failures.recoveredFile(file);
    return store;
  } catch (error) {
    failures.file(error, { component: "auth", operation: "auth.passkeys.read" }, file);
    return { userId: crypto.randomBytes(32).toString("base64url"), passkeys: [] };
  }
}

/** 임시 파일에 쓰고 fsync 뒤 rename으로 교체한다(0600). 실패하면 임시 파일을 지우고 throw. */
function writeStore(store: Store): void {
  assertPasskeyStoreWritable();
  const file = storeFile();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${crypto.randomUUID()}.tmp`;
  try {
    const fd = fs.openSync(tmp, "wx", 0o600);
    try {
      fs.writeFileSync(fd, JSON.stringify(store));
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(tmp, file);
  } catch (error) {
    fs.rmSync(tmp, { force: true });
    throw error;
  }
}

const toItem = (r: PasskeyRecord): PasskeyItem => ({ id: r.id, name: r.name, rpId: r.rpId, createdAt: r.createdAt, ...(r.lastUsedAt !== undefined ? { lastUsedAt: r.lastUsedAt } : {}) });

export type Rp = { rpId: string; origin: string };

/** 요청이 온 주소에서 rpId·origin을 뽑는다. IP 주소, 이상한 Origin, Host와 다른 Origin이면 null(패스키 불가). */
export function rpFromRequest(req: Request): Rp | null {
  // 앞단(tailscale serve)이 Host를 바꿔 넘길 수 있어 원래 Host와 넘겨받은 호스트(req.host)를 둘 다 받는다(hardening.ts browserRequestGuard와 같은 규칙).
  const hosts = [req.get("host"), req.host].filter((h): h is string => !!h).map((h) => h.toLowerCase());
  if (!hosts.length) return null;
  try {
    const origin = req.get("origin");
    const u = new URL(origin ?? `${req.secure ? "https" : "http"}://${hosts[hosts.length - 1]}`);
    if (u.protocol !== "http:" && u.protocol !== "https:") return null;
    if (req.secure && u.protocol !== "https:") return null;
    if (!hosts.includes(u.host.toLowerCase())) return null;
    const rpId = u.hostname.toLowerCase().replace(/^\[|\]$/g, "");
    if (!rpId || net.isIP(rpId) !== 0) return null;
    return { rpId, origin: u.origin };
  } catch {
    return null;
  }
}

export const listPasskeys = (): PasskeyItem[] =>
  readStore().passkeys.sort((a, b) => (b.lastUsedAt ?? b.createdAt) - (a.lastUsedAt ?? a.createdAt)).map(toItem);

export const hasPasskey = (rpId: string): boolean => readStore().passkeys.some((p) => p.rpId === rpId);

export function deletePasskey(id: string): boolean {
  assertPasskeyStoreWritable();
  const store = readStore();
  const next = store.passkeys.filter((p) => p.id !== id);
  if (next.length === store.passkeys.length) return false;
  writeStore({ ...store, passkeys: next });
  return true;
}

/** 등록된 패스키를 전부 지운다(비밀번호 변경·초기화·전체 로그아웃). 파일이 깨져 있어도 지운다. 실패하면 throw. */
export function deleteAllPasskeys(dir: string = config.dataDir): void {
  fs.rmSync(path.join(dir, "auth-passkeys.json"), { force: true });
  challenges.clear();
}

// ---------- challenge ----------
type Kind = "register" | "login" | "reauth";
type Challenge = { challenge: string; expiresAt: number; kind: Kind; rpId: string; origin: string; tokenId?: string; name?: string };
const challenges = new Map<string, Challenge>();

function putChallenge(c: Omit<Challenge, "expiresAt">): string {
  const now = Date.now();
  for (const [id, v] of challenges) if (v.expiresAt <= now) challenges.delete(id);
  while (challenges.size >= MAX_CHALLENGES) challenges.delete(challenges.keys().next().value as string);
  const id = crypto.randomUUID();
  challenges.set(id, { ...c, expiresAt: now + CHALLENGE_TTL_MS });
  return id;
}

/** 성공·실패와 무관하게 먼저 꺼내 지운다. 종류·주소·기기가 다르거나 만료됐으면 undefined. */
function takeChallenge(id: string, kind: Kind, rp: Rp, tokenId?: string): Challenge | undefined {
  const c = challenges.get(id);
  challenges.delete(id);
  if (!c || c.expiresAt <= Date.now() || c.kind !== kind || c.origin !== rp.origin || c.tokenId !== tokenId) return undefined;
  return c;
}

// ---------- 등록 ----------
/** 상한이면 "limit". 등록 옵션을 만들고 challenge를 기기(tokenId)에 묶어 둔다. */
export async function startRegistration(rp: Rp, tokenId: string, name: unknown): Promise<PasskeyRegisterOptionsResponse | "limit"> {
  assertPasskeyStoreWritable();
  const store = readStore();
  if (store.passkeys.length >= MAX_PASSKEYS) return "limit";
  if (!fs.existsSync(storeFile())) writeStore(store); // userId를 처음 만들 때 저장해 이후 등록이 같은 사용자 번호를 쓰게 한다
  const { generateRegistrationOptions } = await lib();
  const options = await generateRegistrationOptions({
    rpName: "Aether",
    rpID: rp.rpId,
    userName: "owner",
    userDisplayName: "Aether",
    userID: bytes(store.userId),
    attestationType: "none",
    excludeCredentials: store.passkeys.filter((p) => p.rpId === rp.rpId).map((p) => ({ id: p.id, transports: p.transports })),
    authenticatorSelection: { residentKey: "preferred", userVerification: "required" },
  });
  const clean = typeof name === "string" ? name.trim().slice(0, NAME_MAX).trim() : "";
  const challengeId = putChallenge({ challenge: options.challenge, kind: "register", rpId: rp.rpId, origin: rp.origin, tokenId, name: clean || DEFAULT_NAME });
  return { challengeId, options: options as unknown as PasskeyCreationOptionsJSON };
}

/** 성공하면 저장한 패스키, 상한이면 "limit", 검증 실패면 null. */
export async function finishRegistration(rp: Rp, tokenId: string, challengeId: string, credential: unknown): Promise<PasskeyItem | "limit" | null> {
  const c = takeChallenge(challengeId, "register", rp, tokenId);
  if (!c) return null;
  try {
    const { verifyRegistrationResponse } = await lib();
    const v = await verifyRegistrationResponse({
      response: credential as RegistrationResponseJSON,
      expectedChallenge: c.challenge,
      expectedOrigin: c.origin,
      expectedRPID: c.rpId,
      requireUserVerification: true,
    });
    if (!v.verified) return null;
    const info = v.registrationInfo.credential;
    const store = readStore(); // 검증이 도는 사이 바뀔 수 있으니 저장 직전에 다시 읽는다
    if (store.passkeys.length >= MAX_PASSKEYS) return "limit";
    if (store.passkeys.some((p) => p.id === info.id)) return null;
    const record: PasskeyRecord = {
      id: info.id, publicKey: Buffer.from(info.publicKey).toString("base64url"), counter: info.counter,
      ...(info.transports?.length ? { transports: info.transports } : {}),
      name: c.name || DEFAULT_NAME, rpId: c.rpId, createdAt: Date.now(),
    };
    writeStore({ ...store, passkeys: [...store.passkeys, record] });
    return toItem(record);
  } catch (error) {
    if (error instanceof PasskeyStoreUnreadable) throw error;
    return null;
  }
}

// ---------- 인증(로그인·재확인) ----------
/** 그 rpId에 패스키가 없으면 null. */
export async function startAuthentication(kind: "login" | "reauth", rp: Rp, tokenId?: string): Promise<PasskeyAuthOptionsResponse | null> {
  const mine = readStore().passkeys.filter((p) => p.rpId === rp.rpId);
  if (!mine.length) return null;
  const { generateAuthenticationOptions } = await lib();
  const options = await generateAuthenticationOptions({
    rpID: rp.rpId,
    allowCredentials: mine.map((p) => ({ id: p.id, transports: p.transports })),
    userVerification: "required",
  });
  const challengeId = putChallenge({ challenge: options.challenge, kind, rpId: rp.rpId, origin: rp.origin, tokenId });
  return { challengeId, options: options as unknown as PasskeyRequestOptionsJSON };
}

export async function finishAuthentication(kind: "login" | "reauth", rp: Rp, tokenId: string | undefined, challengeId: string, credential: unknown): Promise<boolean> {
  const c = takeChallenge(challengeId, kind, rp, tokenId);
  if (!c) return false;
  try {
    const response = credential as AuthenticationResponseJSON;
    const rec = readStore().passkeys.find((p) => p.id === response.id && p.rpId === c.rpId);
    if (!rec) return false;
    const { verifyAuthenticationResponse } = await lib();
    const v = await verifyAuthenticationResponse({
      response,
      expectedChallenge: c.challenge,
      expectedOrigin: c.origin,
      expectedRPID: c.rpId,
      credential: { id: rec.id, publicKey: bytes(rec.publicKey), counter: rec.counter, transports: rec.transports },
      requireUserVerification: true,
    });
    if (!v.verified) return false;
    const store = readStore(); // 검증 중 삭제됐으면 통과시키지 않는다
    const cur = store.passkeys.find((p) => p.id === rec.id);
    if (!cur) return false;
    cur.counter = v.authenticationInfo.newCounter;
    cur.lastUsedAt = Date.now();
    writeStore(store);
    return true;
  } catch {
    return false;
  }
}
