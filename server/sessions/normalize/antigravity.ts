import { FailureTracker } from "../../providers/failureTracking";
import { isAntigravityRateLimit } from "../../providers/antigravity/usage";
/**
 * Antigravity 정규화 — ACP session/update → AgentEvent[].
 *
 * 입력은 runtime이 만든 `{ kind:"antigravity", msg:{ method, params } }`. 코어는 이 모양을 모른다.
 * 사용자가 친 글은 `user_msg`에서만 온다. 모델이 되돌려 보낸 사용자 블록은 화면 글이 아니다.
 * 도구 인자는 대문자로 시작하는 이름(Path, CommandLine, Content)으로 온다. 카드가 읽는 중립 이름을 덧붙인다.
 */
import type { AgentEventContent, ToolKind, TurnStatus } from "../../../shared/agentEvent";
import { buildAgentEvents, type AgentEvent } from "../../../shared/agentEvent";
import { isBlankAssistantText } from "../../../shared/blankAssistantText";
import { isControlEvent, type AetherEvent } from "../../types";

const jsonFailures = new FailureTracker();

const PROVIDER = "antigravity" as const;

type AgyMsg = { method?: unknown; params?: unknown };

function isRaw(ev: AetherEvent): ev is AetherEvent & { kind: "antigravity"; msg: AgyMsg } {
  return ev.kind === "antigravity";
}

function asRecord(v: unknown): Record<string, unknown> | null {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

function updateOf(msg: AgyMsg): Record<string, unknown> | null {
  if (msg.method !== "session/update") return null;
  const params = asRecord(msg.params);
  return params ? asRecord(params.update) : null;
}

function blockText(content: unknown): string {
  const rec = asRecord(content);
  return typeof rec?.text === "string" ? rec.text : "";
}

function jsonText(v: unknown): string {
  if (typeof v === "string") return v;
  if (v == null) return "";
  try {
    const text = JSON.stringify(v);
    jsonFailures.clear("session.json.encode");
    return text;
  } catch (error) {
    jsonFailures.report(error, { component: "session", operation: "session.json.encode", severity: "warning" });
    return String(v);
  }
}

/** 도구 종류. ACP의 kind를 먼저 보고, 이름 규칙은 kind가 없거나 `other`인 도구의 대비책이다. */
export function toolKindOf(name: string, kind?: string): ToolKind {
  if (kind === "execute") return "bash";
  if (kind === "edit" || kind === "delete" || kind === "move") return "file_change";
  if (kind === "read") return "file_read";
  if (kind === "search") return "search";
  if (kind === "fetch") return "web";
  const n = name.toLowerCase();
  if (/^mcp_/.test(n)) return "mcp";
  if (/subagent/.test(n)) return "task";
  if (/web|url/.test(n)) return "web";
  return "other";
}

/** 승인 요청(session/request_permission)의 toolCall도 도구 호출 사건과 같은 기준으로 가른다. */
export function antigravityToolKind(update: Record<string, unknown>): ToolKind {
  return toolKindOf(toolName(update), typeof update.kind === "string" ? update.kind : undefined);
}

function stopStatus(stop: unknown): TurnStatus {
  if (stop === "cancelled") return "interrupted";
  if (typeof stop === "string" && /fail|error/i.test(stop)) return "failed";
  return "ok";
}

function toolName(update: Record<string, unknown>): string {
  for (const k of ["name", "title", "kind"]) {
    const v = update[k];
    if (typeof v === "string" && v.trim()) return v;
  }
  return "tool";
}

/** `args`는 `rawInput`의 복사본이다. 둘 중 있는 쪽을 쓴다. */
function inputOf(update: Record<string, unknown>): Record<string, unknown> | undefined {
  const raw = asRecord(update.rawInput) ?? asRecord(update.args);
  if (!raw) return undefined;
  const out: Record<string, unknown> = { ...raw };
  const alias = (to: string, re: RegExp) => {
    if (out[to] !== undefined) return;
    const key = Object.keys(raw).find((k) => re.test(k) && typeof raw[k] === "string");
    if (key) out[to] = raw[key];
  };
  alias("command", /^(commandline|command)$/i);
  alias("path", /^(path|absolutepath|targetfile|file|filepath)$/i);
  alias("content", /^content$/i);
  return out;
}

/** 파일 변경 도구의 대상 경로 — 인자의 경로 칸과 알림의 locations[].path를 모은다. */
function changedPaths(update: Record<string, unknown>, input: Record<string, unknown> | undefined): { paths?: string[] } {
  const found: unknown[] = [input?.path];
  if (Array.isArray(update.locations)) for (const loc of update.locations) found.push(asRecord(loc)?.path);
  const paths = [...new Set(found.filter((p): p is string => typeof p === "string" && !!p))];
  return paths.length ? { paths } : {};
}

function toolTarget(input: Record<string, unknown> | undefined, name: string): string {
  for (const k of ["command", "path", "query"]) {
    const v = input?.[k];
    if (typeof v === "string" && v.trim()) return v;
  }
  return name;
}

const TERMINAL_STATUS_RE = /complet|success|fail|error|cancel|reject|denied/i;

/** 도구 결과 글. rawOutput(문자열 또는 {output})을 먼저, 없으면 content의 글 블록, 그래도 없으면 상태. */
function outputText(update: Record<string, unknown>, status: string): string {
  const raw = update.rawOutput;
  if (typeof raw === "string" && raw.trim()) return raw;
  const nested = asRecord(raw)?.output;
  if (typeof nested === "string" && nested.trim()) return nested;
  const texts = (Array.isArray(update.content) ? update.content : [])
    .map((b) => blockText(asRecord(b)?.content ?? b))
    .filter((t) => t.trim());
  if (texts.length) return texts.join("\n");
  const rawJson = raw && typeof raw === "object" && Object.keys(raw as object).length ? jsonText(raw) : "";
  return rawJson || status;
}

/** 질문 도구는 질문 카드(elicitation)로 처리된다. 같은 호출을 도구 카드로도 내면 두 번 보인다. 이름 전체가 같을 때만 본다(인자는 모델이 정한다). */
function isAskQuestion(update: Record<string, unknown>): boolean {
  return typeof update.name === "string" && /^ask_question$/i.test(update.name.trim());
}

function normalizeUpdate(update: Record<string, unknown>): AgentEventContent[] {
  const kind = typeof update.sessionUpdate === "string" ? update.sessionUpdate : "";
  switch (kind) {
    case "agent_message_chunk": {
      const text = blockText(update.content);
      return text ? [{ type: "text_delta", text }] : [];
    }
    case "agent_thought_chunk": {
      const text = blockText(update.content);
      return text ? [{ type: "reasoning", text }] : [];
    }
    case "agent_message": {
      const text = blockText(update.content);
      return isBlankAssistantText(text) ? [] : [{ type: "text", text }];
    }
    case "agent_thought": {
      const text = blockText(update.content);
      return text.trim() ? [{ type: "reasoning", text }] : [];
    }
    case "tool_call": {
      const id = typeof update.toolCallId === "string" ? update.toolCallId : "";
      if (!id || isAskQuestion(update)) return [];
      const name = toolName(update);
      const input = inputOf(update);
      const toolKind = antigravityToolKind(update);
      const paths = toolKind === "file_change" ? changedPaths(update, input) : {};
      return [{ type: "tool_call", toolId: id, name, toolKind, target: toolTarget(input, name), ...paths, input }];
    }
    case "tool_call_update": {
      // 진행 중 갱신(in_progress·pending)은 같은 호출의 중간 상태다. 완료와 실패만 결과로 낸다.
      const id = typeof update.toolCallId === "string" ? update.toolCallId : "";
      const status = String(update.status ?? "");
      if (!id || isAskQuestion(update) || !TERMINAL_STATUS_RE.test(status)) return [];
      const failed = /fail|error|cancel|reject|denied/i.test(status);
      return [{ type: "tool_result", toolId: id, output: outputText(update, status), ...(failed ? { isError: true as const } : {}) }];
    }
    case "available_commands_update": {
      const cmds = Array.isArray(update.availableCommands) ? update.availableCommands : [];
      const names = cmds.map((c) => asRecord(c)?.name).filter((n): n is string => typeof n === "string" && !!n);
      return [{ type: "commands_available", names }];
    }
    case "usage_update": {
      const used = update.used;
      const size = update.size;
      return typeof used === "number" && typeof size === "number" && size > 0 ? [{ type: "usage_update", totalTokens: used, maxTokens: size }] : [];
    }
    default:
      // user_message_chunk(회상 첨부 등), session_info_update(제목), current_mode_update, config_option_update는 화면 사건이 아니다.
      return [];
  }
}

const statusOf = (params: Record<string, unknown> | null) => (typeof params?.errorStatus === "number" ? params.errorStatus : undefined);

/** 한도 오류면 막힘 알림을, 아니면 일반 오류 알림을 만든다. 리셋 시각은 params에 숫자로 있을 때만 싣는다. */
function errorNotice(text: string, params: Record<string, unknown> | null): AgentEventContent {
  if (!isAntigravityRateLimit(text, statusOf(params))) return { type: "provider_notice", kind: "error", severity: "blocked", detail: text };
  const resetsAt = typeof params?.resetsAt === "number" ? params.resetsAt : undefined;
  return { type: "provider_notice", kind: "rate_limit", severity: "blocked", detail: text, ...(resetsAt ? { resetsAt } : {}) };
}

function normalizeMsg(msg: AgyMsg): AgentEventContent[] {
  if (msg.method === "session/prompt_started") return [{ type: "turn_started" }];
  if (msg.method === "session/prompt_result") {
    const params = asRecord(msg.params);
    const status = stopStatus(params?.stopReason);
    const error = status === "failed" && typeof params?.error === "string" ? params.error : undefined;
    const completed: AgentEventContent = { type: "turn_completed", status, ...(error ? { error } : {}) };
    // 한도 오류로 실패했으면 막힘 알림을 실패보다 앞에 낸다(한 사건 안에서 배열 순서가 곧 도착 순서다).
    return error && isAntigravityRateLimit(error, statusOf(params)) ? [errorNotice(error, params), completed] : [completed];
  }
  if (msg.method === "error") {
    const params = asRecord(msg.params);
    const text = typeof params?.message === "string" ? params.message : jsonText(params);
    return text.trim() ? [errorNotice(text, params)] : [];
  }
  const update = updateOf(msg);
  return update ? normalizeUpdate(update) : [];
}

export function normalizeAntigravity(ev: AetherEvent): AgentEvent[] {
  let items: AgentEventContent[];
  if (isControlEvent(ev, "user_msg")) {
    const text = ev.text.trim();
    items = text ? [{ type: "user_text", text }] : [];
  } else if (isControlEvent(ev, "ctx")) {
    items = [{ type: "usage_update", totalTokens: ev.totalTokens, maxTokens: ev.maxTokens }];
  } else if (isRaw(ev)) {
    items = normalizeMsg(ev.msg);
  } else {
    items = [];
  }
  return buildAgentEvents(ev, PROVIDER, items);
}
