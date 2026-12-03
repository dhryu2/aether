/**
 * Antigravity codec — 수명주기 판정.
 *
 * 청크는 라이브 전용. 턴 종료는 runtime이 만든 `session/prompt_result`(ACP 요청의 stopReason).
 */
import { isAuthError } from "../../auth/loginParse";
import { AntigravityPersistFilter } from "../../providers/antigravity/persistFilter";
import { normalizeAntigravity } from "../normalize/antigravity";
import type { EventShape, FileEdit, ProviderEventCodec } from "./types";

type AgyRaw = { kind: "antigravity"; msg: { method?: unknown; params?: unknown } };

function isRaw(ev: EventShape): ev is AgyRaw {
  return ev.kind === "antigravity";
}

function methodOf(ev: EventShape): string | undefined {
  if (!isRaw(ev)) return undefined;
  return typeof ev.msg?.method === "string" ? ev.msg.method : undefined;
}

function sessionUpdateOf(ev: EventShape): string | undefined {
  if (!isRaw(ev) || ev.msg?.method !== "session/update") return undefined;
  const params = ev.msg.params as { update?: { sessionUpdate?: unknown } } | undefined;
  return typeof params?.update?.sessionUpdate === "string" ? params.update.sessionUpdate : undefined;
}

const rec = (v: unknown): Record<string, unknown> | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null);

/**
 * 완료된 도구 호출의 파일 변경 조각. 같은 호출이 여러 번 갱신돼 오므로(진행 중 → 완료) 완료 알림 한 번만 센다.
 * 실패·거절된 호출은 파일을 바꾸지 않았으므로 세지 않는다. ACP content[]의 diff 블록({path, oldText?, newText})을 먼저 보고,
 * 없으면 인자의 Path와 Content(전체 쓰기)를 본다. 그 밖의 모양은 확인하지 못해 못 읽으면 빈 배열이다.
 */
function antigravityFileEdits(ev: EventShape): FileEdit[] {
  if (sessionUpdateOf(ev) !== "tool_call_update") return [];
  const update = rec((ev as { msg: { params?: { update?: unknown } } }).msg.params?.update);
  const toolId = typeof update?.toolCallId === "string" ? update.toolCallId : "";
  if (!update || !toolId || update.status !== "completed" || !["edit", "delete", "move"].includes(String(update.kind))) return [];
  const out: FileEdit[] = [];
  for (const b of Array.isArray(update.content) ? update.content : []) {
    const blk = rec(b);
    if (blk?.type !== "diff" || typeof blk.path !== "string" || !blk.path || typeof blk.newText !== "string") continue;
    if (typeof blk.oldText === "string") out.push({ toolId, path: blk.path, before: blk.oldText, after: blk.newText });
    else if (blk.oldText == null) out.push({ toolId, path: blk.path, after: blk.newText, isCreate: true });
  }
  if (out.length) return out;
  const raw = rec(update.rawInput) ?? rec(update.args);
  return typeof raw?.Path === "string" && raw.Path && typeof raw.Content === "string" ? [{ toolId, path: raw.Path, after: raw.Content }] : [];
}

const LIVE_ONLY_UPDATES = new Set(["agent_message_chunk", "agent_thought_chunk", "user_message_chunk"]);

function failureText(ev: EventShape): string {
  if (!isRaw(ev)) return "";
  const params = ev.msg.params as Record<string, unknown> | undefined;
  if (methodOf(ev) === "error") {
    return [params?.message, params?.error].filter((v) => typeof v === "string").join(" ");
  }
  if (methodOf(ev) === "session/prompt_result") {
    const stop = params?.stopReason;
    if (stop === "cancelled" || stop === "end_turn") return typeof params?.error === "string" ? params.error : "";
    if (typeof params?.error === "string") return params.error;
    if (typeof stop === "string") return stop;
  }
  return "";
}

export const antigravityCodec: ProviderEventCodec = {
  provider: "antigravity",
  normalize: normalizeAntigravity,
  fileEdits: antigravityFileEdits,
  isLiveOnly: (ev) => {
    const u = sessionUpdateOf(ev);
    return u !== undefined && LIVE_ONLY_UPDATES.has(u);
  },
  endsTurn: (ev) => methodOf(ev) === "session/prompt_result",
  isAuthExpired: (ev) => isAuthError(failureText(ev)),
  persistFilter: () => new AntigravityPersistFilter(),
};
