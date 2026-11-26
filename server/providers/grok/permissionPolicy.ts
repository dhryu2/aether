/**
 * Grok 세션의 실효 승인 정책 요약.
 *
 * `--permission-mode`를 못 박아도 Grok이 사용자 폴더와 작업 폴더의 설정(허용 규칙, 훅, MCP)을 읽는지
 * Aether는 알지 못하고, 그 설정을 읽어 세지도 않는다. 그래서 full이 아니면 "0개"가 아니라 "모름"이 사실이다.
 * 전면 우회는 우리가 인자로 못 박은 것이므로 그대로 보고한다.
 */
import type { PermissionPolicy } from "../types";

export function grokPermissionPolicy(bypassAll: boolean): PermissionPolicy {
  if (bypassAll) return { bypassAll: true, autoApproveRules: 0, sources: [] };
  return { bypassAll: false, autoApproveRules: 0, autoApproveMode: "unknown", sources: [] };
}
