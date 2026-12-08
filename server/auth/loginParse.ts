/**
 * 인증오류 분류 — 순수 함수. LiveSession(401 감지)·codec·알림 판정이 공용으로 import.
 */

/**
 * 턴 에러 문자열이 "구독 OAuth 인증 만료/실패"인지 분류 — *에러 필드에만* 적용(일반 출력 아님 → 오탐 최소).
 * 18시 케이스("API Error: 401 ...")처럼 auth 단어 없이 401만 오는 경우도 잡되, 호출부가 에러 문맥으로 한정.
 */
export function isAuthError(text: string | undefined): boolean {
  if (!text) return false;
  const t = text.toLowerCase();
  return (
    /failed to authenticate/.test(t) ||
    /invalid_grant/.test(t) ||
    /oauth token (has )?expired/.test(t) ||
    /\bunauthorized\b/.test(t) ||
    /please (obtain|run|sign|re-?authenticate).{0,40}(token|login|authenticat)/.test(t) ||
    /\b401\b/.test(t)
  );
}
