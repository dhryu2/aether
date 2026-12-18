/**
 * 로그인 성공 처리의 HTTP 쪽(쿠키·응답 본문·보안 알림). 비밀번호 로그인과 패스키 로그인이 같이 쓴다.
 * 액세스 쿠키(15분, 어디서나)와 리프레시 쿠키(/api/auth 아래에서만, 같은 사이트 요청만)를 따로 굽는다.
 */
import type { Request, Response } from "express";
import { deliverSecurityPush } from "../push";
import { st } from "../i18n";
import { TOKEN_RESPONSE_HEADER, type ChangePasswordResponse } from "../../shared/http";

export const ACCESS_COOKIE = "aether_session";
export const REFRESH_COOKIE = "aether_refresh";

const ACCESS_MAX_AGE_MS = 15 * 60 * 1000;
// 리프레시 쿠키는 토큰(30일)보다 오래 남긴다 — 만료된 토큰을 실은 로그인이 알려진 기기로 알아볼 수 있게(auth/jwt.ts knownDeviceKey).
const REFRESH_MAX_AGE_MS = 400 * 24 * 60 * 60 * 1000; // 400d(브라우저 쿠키 수명 상한)

// secure는 req.secure 파생(하드코딩 금지) — serve(HTTPS)면 true, dev(HTTP)면 false. set/clear 동일 옵션.
const accessOpts = (req: Request) => ({ httpOnly: true, sameSite: "lax" as const, secure: req.secure, path: "/", maxAge: ACCESS_MAX_AGE_MS });
const refreshOpts = (req: Request) => ({ httpOnly: true, sameSite: "strict" as const, secure: req.secure, path: "/api/auth", maxAge: REFRESH_MAX_AGE_MS });

/** refresh가 없으면 액세스 쿠키만 굽는다(유예 안의 재요청). */
export function setSessionCookies(req: Request, res: Response, tokens: { access: string; refresh?: string }): void {
  res.cookie(ACCESS_COOKIE, tokens.access, accessOpts(req));
  if (tokens.refresh) res.cookie(REFRESH_COOKIE, tokens.refresh, refreshOpts(req));
}

export function clearSessionCookies(req: Request, res: Response): void {
  const { maxAge: _a, ...access } = accessOpts(req);
  const { maxAge: _r, ...refresh } = refreshOpts(req);
  res.clearCookie(ACCESS_COOKIE, access);
  res.clearCookie(REFRESH_COOKIE, refresh);
}

/**
 * 로그인·변경 응답에 토큰을 싣기를 요청했는가. 기본은 쿠키만 굽는다(스크립트가 토큰을 읽을 일이 없다).
 * 브라우저가 보낸 요청(Origin·Sec-Fetch-Site 머리글)이나 리프레시 쿠키가 실린 요청에는 머리글이 있어도 싣지 않는다 — 페이지 스크립트가 토큰을 얻는 길을 막는다.
 */
export const wantsToken = (req: Request): boolean =>
  req.get(TOKEN_RESPONSE_HEADER) === "1" && !req.get("origin") && !req.get("sec-fetch-site") && !req.cookies?.[REFRESH_COOKIE];

export function tokenBody(req: Request, tokens: { access: string; refresh?: string }): ChangePasswordResponse {
  return wantsToken(req) ? { ok: true, token: tokens.access, ...(tokens.refresh ? { refreshToken: tokens.refresh } : {}) } : { ok: true };
}

/** 보안 알림에 적을 기기 요약(브라우저 · 운영체제). 모르면 "알 수 없는 기기". */
export function summarizeDevice(ua: string | undefined): string {
  if (!ua) return st("notify.security.unknownDevice");
  const os = /iPhone/.test(ua) ? "iPhone" : /iPad/.test(ua) ? "iPad" : /Android/.test(ua) ? "Android" : /Mac OS X|Macintosh/.test(ua) ? "Mac" : /Windows/.test(ua) ? "Windows" : /Linux/.test(ua) ? "Linux" : undefined;
  const browser = /Edg/.test(ua) ? "Edge" : /Firefox|FxiOS/.test(ua) ? "Firefox" : /Chrome|CriOS/.test(ua) ? "Chrome" : /Safari/.test(ua) ? "Safari" : undefined;
  const parts = [browser, os].filter(Boolean);
  return parts.length ? parts.join(" · ") : st("notify.security.unknownDevice");
}

/** 보안 알림. 알림 실패가 API 응답을 실패시키지 않게 deliverSecurityPush가 던지지 않는다. */
export const securityPush = (kind: string, body: string, excludeTokenId?: string) => void deliverSecurityPush({ kind, title: st("notify.security.title"), body, excludeTokenId });
