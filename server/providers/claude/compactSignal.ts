/**
 * Claude `/compact` 진행 카드와 컨텍스트 갱신이 읽는 SDK 신호 판정. 원본 메시지 모양은 Claude adapter 안에서만 읽는다.
 */
import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";

/** 넣은 입력 하나의 처리가 끝났다는 신호(모델 턴·로컬 명령 공통). */
export function endsClaudeTurn(msg: SDKMessage): boolean {
  return msg.type === "result";
}

/**
 * 직접 시킨 `/compact`의 결과를 SDK 메시지에서 읽는다. 결과를 알 수 없는 메시지면 null.
 * 결과 신호를 받아도 작업은 뒤따르는 `result`를 처리한 뒤에 닫는다(runtime이 보류한다).
 *
 * 정상 압축은 `status:"compacting"` 상태가 오다가 `compact_result`를 실은 상태 신호로 끝나고,
 * 뒤이어 명령 턴의 `result`가 온다. 대화가 비어 있으면 상태 신호 없이
 * "No messages to compact" 문장과 `result`(is_error=false)만 온다. 그래서 결과 신호보다 `result`가 먼저
 * 오면 압축이 일어나지 않은 것으로 본다.
 */
export function compactOutcome(msg: SDKMessage): "completed" | "failed" | null {
  if (msg.type === "system" && msg.subtype === "status" && msg.compact_result) {
    return msg.compact_result === "success" ? "completed" : "failed";
  }
  if (endsClaudeTurn(msg)) return "failed";
  return null;
}

/** `compact_boundary` 메시지인지와 압축 직후 토큰 수(`post_tokens`)를 읽는다. 경계 메시지가 아니면 null. */
export function compactBoundaryInfo(msg: SDKMessage): { postTokens: number | null } | null {
  if (msg.type !== "system" || msg.subtype !== "compact_boundary") return null;
  const post = msg.compact_metadata?.post_tokens;
  return { postTokens: typeof post === "number" && post > 0 ? post : null };
}

/** `result` 메시지의 `modelUsage`에서 컨텍스트 창 크기를 꺼낸다(현재 모델 우선). 없으면 null. */
export function resultContextWindow(msg: SDKMessage, model?: string): number | null {
  if (msg.type !== "result") return null;
  const usage = (msg as { modelUsage?: Record<string, { contextWindow?: unknown }> }).modelUsage;
  if (!usage || typeof usage !== "object") return null;
  const entries = Object.entries(usage);
  const preferred = model ? entries.find(([k]) => k === model) : undefined;
  const cw = (preferred ?? entries[0])?.[1]?.contextWindow;
  return typeof cw === "number" && cw > 0 ? cw : null;
}
