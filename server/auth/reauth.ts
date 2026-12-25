/**
 * 고위험 API의 비밀번호 재확인(5분 단기 승인)과 원격 기능 스위치.
 * password 모드에서만 재확인을 강제한다. off·tailscale 모드는 통과한다.
 * 승인은 메모리에만 둔다(서버가 다시 켜지면 다시 확인). 토큰 폐기·로그아웃·비밀번호 변경 때 지운다(auth/passwordHash.ts).
 */
import type { RequestHandler } from "express";
import { config } from "../config";
import { st } from "../i18n";
import { isDirectLoopback } from "./clientAddr";

export const REAUTH_TTL_MS = 5 * 60 * 1000;
const MAX_ENTRIES = 1024;
const approvals = new Map<string, number>(); // tokenId → 만료 시각(ms)

/** 재확인이 강제되는 모드인가. */
export const reauthRequired = (): boolean => config.authMode === "password";

/** 토큰에 5분 승인을 기록하고 만료 시각을 돌려준다. 상한을 넘으면 가장 오래된 것부터 버린다. */
export function grantReauth(tokenId: string, now = Date.now()): number {
  approvals.delete(tokenId); // Map 순서를 최신으로
  for (const [id, exp] of approvals) if (exp <= now) approvals.delete(id);
  while (approvals.size >= MAX_ENTRIES) approvals.delete(approvals.keys().next().value as string);
  const expiresAt = now + REAUTH_TTL_MS;
  approvals.set(tokenId, expiresAt);
  return expiresAt;
}

/** 유효한 승인의 만료 시각. 없거나 지났으면 undefined. */
export function reauthExpiresAt(tokenId: string | undefined, now = Date.now()): number | undefined {
  if (!tokenId) return undefined;
  const exp = approvals.get(tokenId);
  if (exp === undefined) return undefined;
  if (exp <= now) {
    approvals.delete(tokenId);
    return undefined;
  }
  return exp;
}

/** 승인을 지운다. tokenId가 없으면 모두 지운다. */
export function clearReauth(tokenId?: string): void {
  if (tokenId === undefined) approvals.clear();
  else approvals.delete(tokenId);
}

/** 고위험 경로 앞에 둔다. password 모드에서 유효한 승인이 없으면 403 reauth_required. 인증 게이트 뒤에서만 쓴다. */
export const requireReauth: RequestHandler = (req, res, next) => {
  if (!reauthRequired() || reauthExpiresAt(req.auth?.tokenId) !== undefined) return next();
  // HEAD 응답은 본문이 없어 화면이 이유를 헤더로 읽는다.
  res.set("X-Aether-Code", "reauth_required").status(403).json({ error: st("routes.auth.reauthRequired"), code: "reauth_required" });
};

/** 스위치가 꺼져 있으면 이 맥 안 루프백 직접 연결이 아닌 요청을 403 remote_disabled로 막는다. */
export function requireRemoteAllowed(key: "remoteShellCommands" | "remoteTerminal"): RequestHandler {
  return (req, res, next) => {
    if (config[key] || isDirectLoopback(req)) return next();
    res.status(403).json({ error: st("routes.common.remoteDisabled"), code: "remote_disabled" });
  };
}
