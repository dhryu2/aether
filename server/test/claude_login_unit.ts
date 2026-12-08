/**
 * 인증오류 판별 순수 함수 단위.
 */
import { isAuthError } from "../auth/loginParse";

let pass = 0;
let fail = 0;
const check = (c: boolean, n: string, e = "") => { console.log(`  ${c ? "✅" : "❌"} ${n}${e ? " — " + e : ""}`); c ? pass++ : fail++; };

// ── isAuthError (positive) ──
for (const [t, why] of [
  ["Failed to authenticate. API Error: 401 The socket connection was closed unexpectedly.", "실제 18시 에러"],
  ["API Error: 401", "401만"],
  ["OAuth token has expired. Please obtain a new token or refresh your existing token.", "토큰 만료 문구"],
  ["{\"error\":{\"type\":\"invalid_grant\"}}", "invalid_grant(refresh 실패)"],
  ["Request failed: Unauthorized", "unauthorized"],
] as const) {
  check(isAuthError(t) === true, `T6 인증오류 감지: ${why}`);
}

// ── isAuthError (negative — 오탐 방지) ──
for (const [t, why] of [
  ["Tool execution failed: file not found", "일반 도구 실패"],
  ["rate_limit_event rejected (429)", "레이트리밋(429)"],
  ["서버 과부하 529 overloaded", "과부하"],
  ["", "빈 문자열"],
  [undefined, "undefined"],
] as const) {
  check(isAuthError(t) === false, `T7 비인증오류 무시: ${why}`);
}

console.log("─".repeat(50));
console.log(`claude_login_unit: ${pass} PASS / ${fail} FAIL`);
process.exit(fail === 0 ? 0 : 1);
