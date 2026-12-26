/**
 * 외부 ACP 에이전트의 정규화·수명주기 판정·디스크 축소.
 *
 * 입력은 runtime이 만든 `{ kind: "acp", msg: { method, params } }`다. 도구 알림은 runtime이 앞선 알림과 합쳐서 넣으므로
 * 한 사건만 봐도 종류·인자·경로·결과가 다 있다. 에이전트마다 인자 이름이 다르므로 이름 하나에 기대지 않고
 * ACP가 정한 칸(kind, title, locations, content)을 먼저 본다.
 */
import type { AgentEventContent, TodoItem, ToolKind } from "../../../shared/agentEvent";
import { buildAgentEvents } from "../../../shared/agentEvent";
import { isBlankAssistantText } from "../../../shared/blankAssistantText";
import { isAuthError } from "../../auth/loginParse";
import { config } from "../../config";
import { st } from "../../i18n";
import type { EventShape, FileEdit, ProviderEventCodec, ProviderPersistFilter } from "../../sessions/codec/types";
import { clampString } from "../../sessions/persistFilter";
import { isSecretPath, touchesSecret } from "../../sessions/secretPaths";
import { isControlEvent, type AetherEvent } from "../../types";
import { rec } from "./transport";

type Rec = Record<string, unknown>;

export const ACP_KIND = "acp";
const PATH_KEY = /(path|file|filename|dir|directory|uri|url)$/i;
const COMMAND_KEY = /^(command|commandline|cmd)$/i;
const CHUNKS = new Set(["agent_message_chunk", "agent_thought_chunk"]);
const KIND_MAP: Record<string, ToolKind> = { execute: "bash", edit: "file_change", delete: "file_change", move: "file_change", read: "file_read", search: "search", fetch: "web" };

const str = (v: unknown): string => (typeof v === "string" ? v : "");
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const msgOf = (ev: EventShape): Rec | null => (ev.kind === ACP_KIND ? rec(ev.msg) : null);
const updateOf = (ev: EventShape): Rec | null => (msgOf(ev)?.method === "session/update" ? rec(rec(msgOf(ev)?.params)?.update) : null);

export const acpToolKind = (update: Rec): ToolKind => KIND_MAP[str(update.kind)] ?? "other";
/** 저장할 때 그대로 두는 도구 알림 칸. 내용이 든 칸은 stripForPersist가 가리고 줄여서 따로 싣는다. */
const STORED_TOOL_FIELDS = ["sessionUpdate", "toolCallId", "kind", "status", "locations"];
export const isSettledTool = (update: Rec): boolean => update.status === "completed" || update.status === "failed";
export const blockText = (content: unknown): string => str(rec(content)?.text);

/** 명령은 글 하나나 인자 배열로 온다. */
export function acpCommand(update: Rec): string | undefined {
  const raw = rec(update.rawInput) ?? {};
  const v = Object.entries(raw).find(([k]) => COMMAND_KEY.test(k))?.[1];
  const text = Array.isArray(v) ? v.filter((x) => typeof x === "string").join(" ") : str(v);
  return text.trim() ? text : undefined;
}

const diffsOf = (update: Rec): Rec[] => list(update.content).map(rec).filter((b): b is Rec => b?.type === "diff" && !!str(b.path));

export function acpPaths(update: Rec): string[] {
  const raw = rec(update.rawInput) ?? {};
  const found = [...diffsOf(update).map((d) => d.path), ...list(update.locations).map((l) => rec(l)?.path), ...Object.entries(raw).filter(([k]) => PATH_KEY.test(k)).map(([, v]) => v)];
  return [...new Set(found.filter((p): p is string => typeof p === "string" && !!p))];
}

/** 인자 이름을 모르므로 한 줄짜리 글 값은 모두 경로 후보로 본다. 과하게 가려도 안전하다. */
function inputTouchesSecret(input: Rec): boolean {
  const values = Object.values(input).flatMap((v) => (Array.isArray(v) ? v : [v])).filter((v): v is string => typeof v === "string" && !v.includes("\n"));
  return values.some(isSecretPath) || touchesSecret({ globs: values }) || Object.entries(input).some(([k, v]) => COMMAND_KEY.test(k) && touchesSecret({ command: Array.isArray(v) ? v.join(" ") : v }));
}

export const acpTouchesSecret = (update: Rec): boolean =>
  acpPaths(update).some(isSecretPath) || inputTouchesSecret(rec(update.rawInput) ?? {}) || touchesSecret({ command: update.title });

/** 비밀 호출이면 경로·명령 칸의 글과 숫자·참거짓만 남긴다. */
export function redactInput(input: Rec, mark: string): Rec {
  const keep = (k: string, v: unknown) => typeof v === "number" || typeof v === "boolean" || ((PATH_KEY.test(k) || COMMAND_KEY.test(k)) && typeof v === "string");
  return Object.fromEntries(Object.entries(input).map(([k, v]) => [k, keep(k, v) ? v : mark]));
}

/** 카드가 읽는 공통 이름(command, path)을 덧붙인다. */
export function neutralInput(update: Rec): Rec {
  const raw = rec(update.rawInput) ?? {};
  const command = acpCommand(update);
  const path = acpPaths(update)[0];
  return { ...raw, ...(command ? { command } : {}), ...(path && raw.path === undefined ? { path } : {}) };
}

function outputText(update: Rec): string {
  const texts = list(update.content).map((b) => blockText(rec(b)?.content)).filter((t) => t.trim());
  if (texts.length) return texts.join("\n");
  const raw = update.rawOutput;
  if (typeof raw === "string" && raw.trim()) return raw;
  const nested = str(rec(raw)?.output);
  if (nested.trim()) return nested;
  return raw && typeof raw === "object" && Object.keys(raw).length ? JSON.stringify(raw) : str(update.status);
}

function normalizeUpdate(update: Rec): AgentEventContent[] {
  const text = blockText(update.content);
  const toolId = str(update.toolCallId);
  switch (update.sessionUpdate) {
    case "agent_message_chunk":
      return text ? [{ type: "text_delta", text }] : [];
    case "agent_thought_chunk":
      return text ? [{ type: "reasoning", text }] : [];
    case "agent_message":
      return isBlankAssistantText(text) ? [] : [{ type: "text", text }];
    case "agent_thought":
      return text.trim() ? [{ type: "reasoning", text }] : [];
    case "tool_call": {
      if (!toolId) return [];
      const name = str(update.title).trim() || str(update.kind) || "tool";
      const toolKind = acpToolKind(update);
      const paths = acpPaths(update);
      const target = acpCommand(update) ?? paths[0] ?? name;
      return [{ type: "tool_call", toolId, name, toolKind, target, ...(toolKind === "file_change" && paths.length ? { paths } : {}), input: neutralInput(update) }];
    }
    case "tool_call_update":
      return toolId && isSettledTool(update) ? [{ type: "tool_result", toolId, output: outputText(update), ...(update.status === "failed" ? { isError: true as const } : {}) }] : [];
    case "plan": {
      const items = list(update.entries).map(rec).flatMap((e): TodoItem[] => {
        const item = str(e?.content).trim();
        return item ? [{ text: item, status: e?.status === "in_progress" || e?.status === "completed" ? e.status : "pending" }] : [];
      });
      return [{ type: "plan_update", items }];
    }
    case "available_commands_update":
      return [{ type: "commands_available", names: list(update.availableCommands).map((c) => str(rec(c)?.name)).filter(Boolean) }];
    case "usage_update":
      return typeof update.used === "number" && typeof update.size === "number" && update.size > 0 ? [{ type: "usage_update", totalTokens: update.used, maxTokens: update.size }] : [];
    default:
      return [];
  }
}

function normalizeMsg(msg: Rec): AgentEventContent[] {
  if (msg.method === "session/prompt_started") return [{ type: "turn_started" }];
  if (msg.method !== "session/prompt_result") return [];
  const params = rec(msg.params) ?? {};
  const error = str(params.error);
  const status = params.stopReason === "cancelled" ? "interrupted" : error ? "failed" : "ok";
  const done: AgentEventContent = { type: "turn_completed", status, ...(error ? { error } : {}) };
  // 도중에 끊긴 답(길이·요청 수 한도, 거절)은 실패가 아니지만 끝까지 답한 것처럼 보이면 안 된다.
  const cut = !error && ["max_tokens", "max_turn_requests", "refusal"].includes(str(params.stopReason));
  return cut ? [{ type: "provider_notice", kind: "error", severity: "warn", detail: st("notice.acp.stopped", { reason: str(params.stopReason) }) }, done] : [done];
}

const isDiff = (b: unknown) => rec(b)?.type === "diff";

class AcpPersistFilter implements ProviderPersistFilter {
  /** 도구 사건마다 인자와 경로가 다 있어 사건 사이에 기억할 것이 없다. */
  restore(): void {}

  apply(ev: AetherEvent): AetherEvent | null {
    const max = config.persistMaxFieldChars;
    const mark = st("notice.persist.redactedResult");
    const clamp = (v: unknown): unknown => {
      if (v == null || typeof v === "number" || typeof v === "boolean") return v;
      if (typeof v === "string") return clampString(v, max);
      const text = JSON.stringify(v);
      return text.length > max ? clampString(text, max) : v;
    };
    const shrink = (input: Rec, secret: boolean): Rec => Object.fromEntries(Object.entries(secret ? redactInput(input, mark) : input).map(([k, v]) => [k, clamp(v)]));
    if (isControlEvent(ev, "permission_request")) {
      const input = ev.req.input ?? {};
      return { ...ev, req: { ...ev.req, input: shrink(input, inputTouchesSecret(input)) } };
    }
    const update = updateOf(ev);
    if (!update || (update.sessionUpdate !== "tool_call" && update.sessionUpdate !== "tool_call_update")) return ev;
    const secret = acpTouchesSecret(update);
    const content = list(update.content).map((b) => {
      const block = rec(b);
      if (!secret) return isDiff(b) ? { ...block, oldText: clamp(block?.oldText), newText: clamp(block?.newText) } : clamp(b);
      // oldText가 없으면 새 파일이라는 뜻이므로 그 사실은 남긴다.
      return isDiff(b) ? { type: "diff", path: block?.path, oldText: block?.oldText == null ? null : mark, newText: mark } : { type: "content", content: { type: "text", text: mark } };
    });
    // 아는 칸만 저장한다. 에이전트가 덧붙인 칸(_meta 등)에는 가리지 못한 비밀 파일 내용이 있을 수 있다.
    const next = {
      ...Object.fromEntries(STORED_TOOL_FIELDS.filter((k) => update[k] !== undefined).map((k) => [k, update[k]])),
      ...(update.title !== undefined ? { title: clamp(update.title) } : {}),
      ...(rec(update.rawInput) ? { rawInput: shrink(rec(update.rawInput)!, secret) } : {}),
      ...(update.content != null ? { content } : {}),
      ...(update.rawOutput != null ? { rawOutput: secret ? mark : clamp(update.rawOutput) } : {}),
    };
    return { ...ev, msg: { method: "session/update", params: { update: next } } } as AetherEvent;
  }
}

/** 실패한 호출은 파일을 바꾸지 않았으므로 완료 알림만 센다. */
function fileEdits(ev: AetherEvent): FileEdit[] {
  const update = updateOf(ev);
  if (!update || update.sessionUpdate !== "tool_call_update" || update.status !== "completed") return [];
  const toolId = str(update.toolCallId);
  return diffsOf(update).flatMap((d): FileEdit[] => {
    if (!toolId || typeof d.newText !== "string") return [];
    const edit = { toolId, path: str(d.path), after: d.newText };
    return [typeof d.oldText === "string" ? { ...edit, before: d.oldText } : { ...edit, isCreate: true }];
  });
}

export function acpCodecFor(provider: string): ProviderEventCodec {
  return {
    provider,
    normalize: (ev) => {
      let items: AgentEventContent[] = [];
      if (isControlEvent(ev, "user_msg")) items = ev.text.trim() ? [{ type: "user_text", text: ev.text.trim() }] : [];
      else if (isControlEvent(ev, "ctx")) items = [{ type: "usage_update", totalTokens: ev.totalTokens, maxTokens: ev.maxTokens }];
      else {
        const update = updateOf(ev);
        const msg = msgOf(ev);
        items = update ? normalizeUpdate(update) : msg ? normalizeMsg(msg) : [];
      }
      return buildAgentEvents(ev, provider, items);
    },
    fileEdits,
    isLiveOnly: (ev) => CHUNKS.has(str(updateOf(ev)?.sessionUpdate)),
    endsTurn: (ev) => msgOf(ev)?.method === "session/prompt_result",
    // 명령 목록과 사용량은 턴 밖에서도 온다. 이것이 마지막 줄이어도 턴이 열려 있던 것이 아니다.
    isTurnNeutral: (ev) => ["available_commands_update", "usage_update"].includes(str(updateOf(ev)?.sessionUpdate)),
    isAuthExpired: (ev) => {
      const error = str(rec(msgOf(ev)?.params)?.error);
      return isAuthError(error) || /authentication required/i.test(error);
    },
    persistFilter: () => new AcpPersistFilter(),
  };
}
