import { FailureTracker } from "./providers/failureTracking";
import { reportError } from "./observability/report";
/**
 * Web Push(PWA 알림) — VAPID 전송 + 구독 영속. 선택 부가.
 * 구독은 data/push-subs.json에 보관(단일 사용자·소수 기기). 키 미설정 시 전체 no-op(graceful degrade).
 * ⚠️ 전송은 fire-and-forget(세션 흐름에 영향 0). 만료(404/410) 구독은 자동 정리.
 * 키는 공통 설정이 아니라 이 어댑터가 환경 변수에서 읽는다. 유무는 전송 순간에 본다.
 */
import fs from "node:fs";
import path from "node:path";
import webpush from "web-push";
import { config } from "./config";
import { credentialStamp } from "./auth/jwt";
import { listSessions } from "./auth/passwordHash";
import type { NotifyIntent } from "./notify/worthNotifying";
import type { PushPrivacySetting } from "../shared/http";
import { st } from "./i18n";

type Sub = webpush.PushSubscription & { expirationTime?: number | null; stamp?: string; tokenId?: string }; // stamp: 등록 때의 로그인 자격 지문, tokenId: 등록한 로그인 토큰(둘 다 password 모드만)

function vapidPublic(): string | undefined {
  const v = process.env.AETHER_VAPID_PUBLIC;
  return v && v.trim() ? v : undefined;
}

function vapidPrivate(): string | undefined {
  const v = process.env.AETHER_VAPID_PRIVATE;
  return v && v.trim() ? v : undefined;
}

function vapidSubject(): string {
  return process.env.AETHER_VAPID_SUBJECT ?? "https://github.com/dhryu2/aether";
}

export function pushEnabled(): boolean {
  return !!(vapidPublic() && vapidPrivate());
}

/** 지금 실제로 보낼 기기가 있는가. */
export const pushActive = (): boolean => pushEnabled() && liveSubs().length > 0;

/** 구독에 쓸 공개키. 비밀키가 없으면 비활성으로 본다. */
export function vapidPublicIfEnabled(): string | undefined {
  return pushEnabled() ? vapidPublic() : undefined;
}

let vapidConfigured = false;
function ensureVapid(): boolean {
  const pub = vapidPublic();
  const priv = vapidPrivate();
  if (!pub || !priv) return false;
  if (!vapidConfigured) {
    webpush.setVapidDetails(vapidSubject(), pub, priv);
    vapidConfigured = true;
  }
  return true;
}

const SUBS_FILE = path.join(config.dataDir, "push-subs.json");
let subs: Sub[] | null = null;
let saveFailed = false;

function load(): Sub[] {
  if (subs) return subs;
  try {
    const parsed = JSON.parse(fs.readFileSync(SUBS_FILE, "utf8"));
    subs = Array.isArray(parsed) ? (parsed as Sub[]) : [];
  } catch (e) {
    if ((e as NodeJS.ErrnoException)?.code !== "ENOENT") void reportError(e, { component: "push", operation: "push.subscriptions.load" });
    subs = []; // 파일 없음/손상 → 빈 목록
  }
  return subs;
}

function save() {
  try {
    fs.mkdirSync(config.dataDir, { recursive: true });
    const tmp = SUBS_FILE + ".tmp";
    fs.writeFileSync(tmp, JSON.stringify(load()), { mode: 0o600 });
    fs.renameSync(tmp, SUBS_FILE); // 원자 교체
    saveFailed = false;
  } catch (e) {
    if (!saveFailed) void reportError(e, { component: "push", operation: "push.subscriptions.save" });
    saveFailed = true;
    console.error("[aether] push-subs 저장 실패:", e);
  }
}

const MAX_SUBS = 50; // 구독 무제한 증식 방지(인증 off에서도 디스크/메모리 폭주 차단). 초과 시 오래된 것부터 제거.

/** password 모드에서 지금 자격의 지문. 다른 모드는 자격 폐기가 없어 지문을 쓰지 않는다. */
const currentStamp = () => (config.authMode === "password" ? credentialStamp() : undefined);

const MAX_SUBS_PER_TOKEN = 2; // 로그인 기기(토큰) 하나의 구독 상한. 넘으면 그 기기의 가장 오래된 것만 지운다.

export function addSubscription(input: Sub, tokenId?: string) {
  if (!input?.endpoint) return;
  // 알려진 필드만 저장한다(브라우저가 보낸 여분 필드는 버린다).
  const sub: Sub = {
    endpoint: input.endpoint,
    keys: { p256dh: input.keys?.p256dh, auth: input.keys?.auth },
    ...(typeof input.expirationTime === "number" || input.expirationTime === null ? { expirationTime: input.expirationTime } : {}),
  };
  const stamp = currentStamp();
  const list = load();
  const hit = list.find((s) => s.endpoint === sub.endpoint); // dedup
  if (hit) {
    // 같은 endpoint의 재등록: 자격이 바뀐 뒤라면 새 지문으로, 키가 바뀌었으면 새 키로 갱신해야 보낸 알림이 풀린다.
    const changed = hit.stamp !== stamp || hit.tokenId !== tokenId || hit.keys.p256dh !== sub.keys.p256dh || hit.keys.auth !== sub.keys.auth || hit.expirationTime !== sub.expirationTime;
    if (changed) {
      hit.stamp = stamp; hit.tokenId = tokenId; hit.keys = sub.keys;
      if (sub.expirationTime === undefined) delete hit.expirationTime; else hit.expirationTime = sub.expirationTime;
      save();
    }
    return;
  }
  list.push({ ...sub, stamp, tokenId });
  if (tokenId) {
    const mine = list.filter((s) => s.tokenId === tokenId); // 등록 순서 = 오래된 것이 앞
    for (const old of mine.slice(0, Math.max(0, mine.length - MAX_SUBS_PER_TOKEN))) list.splice(list.indexOf(old), 1);
  }
  if (list.length > MAX_SUBS) list.splice(0, list.length - MAX_SUBS);
  save();
}

export function removeSubscription(endpoint: string) {
  if (!endpoint) return;
  const list = load();
  const next = list.filter((s) => s.endpoint !== endpoint);
  if (next.length !== list.length) {
    subs = next;
    save();
  }
}

/** 로그아웃시킨 기기의 알림 구독을 지운다. */
export function removeSubscriptionsByToken(tokenId: string) {
  const list = load();
  const next = list.filter((s) => s.tokenId !== tokenId);
  if (next.length !== list.length) {
    subs = next;
    save();
  }
}

export type BrowserPushPayload = {
  title: string;
  body: string;
  sessionId?: string;
  seq?: number;
  tag?: string;
};

export type PushSendResult = { attempted: number; reason?: "no-vapid" | "no-subscribers" };

const PRIVACY_FILE = path.join(config.dataDir, "push-privacy.json");
let privacy: PushPrivacySetting | null = null;

/** 잠금화면 미리보기 숨기기 설정. 파일이 없거나 깨지면 꺼짐(기본). */
export function getPushPrivacy(): PushPrivacySetting {
  if (privacy) return privacy;
  try {
    privacy = { hidePreview: JSON.parse(fs.readFileSync(PRIVACY_FILE, "utf8"))?.hidePreview === true };
  } catch (e) {
    if ((e as NodeJS.ErrnoException)?.code !== "ENOENT") void reportError(e, { component: "push", operation: "push.privacy.load" });
    privacy = { hidePreview: false };
  }
  return privacy;
}

export function setPushPrivacy(v: PushPrivacySetting): void {
  fs.mkdirSync(config.dataDir, { recursive: true });
  const tmp = PRIVACY_FILE + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify({ hidePreview: v.hidePreview }), { mode: 0o600 });
  fs.renameSync(tmp, PRIVACY_FILE); // 원자 교체
  privacy = { hidePreview: v.hidePreview };
}

/** 판정부 의도 → 브라우저 payload. 알림에는 승인·거부 버튼이 없다 — 앱에서 카드의 전체 내용을 보고 결정한다. */
export function toBrowserPayload(intent: NotifyIntent, hidePreview = getPushPrivacy().hidePreview): BrowserPushPayload {
  // 미리보기 숨기기: 세션 이름·명령·답변 원문 없이 상태 요약만 보낸다. 이동용 sessionId/seq/tag는 그대로.
  const hiddenKey = intent.kind === "permission" || intent.kind === "plan" ? "permission" : intent.kind === "question" ? "question" : intent.kind === "done" ? "done" : "attention";
  return {
    title: hidePreview ? st("notify.hidden.title") : intent.title,
    body: hidePreview ? st(`notify.hidden.${hiddenKey}`) : intent.body,
    sessionId: intent.sessionId,
    ...(intent.seq != null ? { seq: intent.seq } : {}),
    tag: intent.topic === "context" ? `ctx-${intent.sessionId}` : intent.sessionId,
  };
}

/**
 * 지금 자격으로 등록된 구독만. 비밀번호가 바뀐 뒤 옛 로그인이 등록한 구독은 보낼 때 걸러 저장 파일에서도 뺀다.
 * 재설정 도구처럼 다른 프로세스가 비밀번호를 바꿔도 지문이 달라지므로 같은 방식으로 걸러진다.
 */
function liveSubs(): Sub[] {
  const list = load();
  if (config.authMode !== "password") return list;
  let stamp: string;
  try {
    stamp = credentialStamp();
  } catch (e) {
    void reportError(e, { component: "push", operation: "push.subscriptions.stamp" }); // 지문을 못 구하면 보내지 않는다
    return [];
  }
  // 지금 유효한 기기 기록(만료·폐기 제외)에 있는 tokenId의 구독만 남긴다. tokenId가 없는 옛 구독도 뺀다(앱을 열면 다시 등록된다).
  const live = new Set(listSessions().map((r) => r.id));
  const keep = list.filter((s) => s.stamp === stamp && s.tokenId && live.has(s.tokenId));
  if (keep.length !== list.length) {
    subs = keep;
    save();
  }
  return keep;
}

/** 모든 구독에 푸시 전송(fire-and-forget). 만료(404/410) 구독은 자동 제거. 키 미설정이면 no-op. */
export function notifyPush(payload: BrowserPushPayload): PushSendResult {
  if (!pushEnabled()) return { attempted: 0, reason: "no-vapid" };
  const list = liveSubs();
  if (!list.length) return { attempted: 0, reason: "no-subscribers" };
  return sendTo(list, payload);
}

function sendTo(list: Sub[], payload: BrowserPushPayload): PushSendResult {
  if (!ensureVapid()) return { attempted: 0, reason: "no-vapid" };
  const data = JSON.stringify(payload);
  for (const sub of [...list]) {
    // 기기가 꺼져 있던 동안 쌓인 알림이 켜질 때 한꺼번에 쏟아지지 않게, 1시간 지나면 푸시 서비스가 버리게 한다(기본은 4주).
    webpush.sendNotification(sub, data, { TTL: 3600 }).then(() => {
      deliveryFailures.clear(sub.endpoint);
    }).catch((err: { statusCode?: number; code?: string }) => {
      // 영구 실패(만료·삭제·거부·잘못된 요청)면 정리. 일시 5xx/네트워크는 보존.
      const sc = err?.statusCode;
      // 푸시 서비스의 만료·인증 거절·장애와 알려진 연결 실패는 외부 환경이다.
      const external = sc === 401 || sc === 403 || sc === 404 || sc === 410 || sc === 429 || (sc !== undefined && sc >= 500 && sc <= 599) ||
        ["ENOTFOUND", "EAI_AGAIN", "ECONNREFUSED", "ECONNRESET", "EPIPE", "ETIMEDOUT", "ENETUNREACH", "EHOSTUNREACH"].includes(err?.code ?? "");
      if (!external) deliveryFailures.report(err, { component: "push", operation: "push.notification.send", session_id: payload.sessionId }, sub.endpoint);
      if (sc === 400 || sc === 403 || sc === 404 || sc === 410) removeSubscription(sub.endpoint);
    });
  }
  return { attempted: list.length };
}

export type SecurityPushEvent = { kind: string; title: string; body: string; excludeTokenId?: string };

/**
 * 보안 사건(새 기기 로그인·비밀번호 변경·원격 로그아웃 등) 알림. 받는 구독은 부르는 순간 고른다 —
 * 비밀번호 변경처럼 직후에 자격 지문이 바뀌는 경우 바꾸기 직전에 부르면 기존 기기들에 닿는다.
 * 푸시가 꺼졌거나 구독이 없으면 조용히 끝난다. 실패는 보고만 하고 던지지 않는다(API 응답을 실패시키지 않는다).
 */
export function deliverSecurityPush(event: SecurityPushEvent): PushSendResult {
  try {
    if (!pushEnabled()) return { attempted: 0, reason: "no-vapid" };
    const list = liveSubs().filter((s) => !event.excludeTokenId || s.tokenId !== event.excludeTokenId);
    if (!list.length) return { attempted: 0, reason: "no-subscribers" };
    return sendTo(list, { title: event.title, body: event.body, tag: `security-${event.kind}` });
  } catch (error) {
    void reportError(error, { component: "push", operation: "push.security.send" });
    return { attempted: 0 };
  }
}

/** 조립부가 판정부에 넘기는 전송 함수. */
export function deliverWebPush(intent: NotifyIntent): PushSendResult {
  return notifyPush(toBrowserPayload(intent));
}

const deliveryFailures = new FailureTracker();
