/**
 * Antigravity 터미널 뷰 — 대화형 화면을 띄울 명령과, 터미널 동안 쌓인 기록 읽기.
 *
 * 기록은 `session/load`가 흘려 주는 지난 알림을 모아 읽는다. 읽는 동안만 프로세스를 띄우고, 어떤 경우에도 끝낸다.
 */
import type { PermissionMode } from "../../../shared/http";
import { resolveLaunch } from "../installed";
import { TerminalCursorLostError, type ProviderTerminal, type TerminalHistory, type TerminalHistoryEvent } from "../types";
import { antigravityAcpArgs } from "./args";
import { antigravityChildEnv, resolveAntigravityBin } from "./env";
import { ANTIGRAVITY_CLIENT_CAPABILITIES, ANTIGRAVITY_CLIENT_INFO, AntigravityStdio } from "./transport";

/** 권한 모드 → TUI 인자. */
const MODE: Record<PermissionMode, string[]> = {
  manual: [],
  edits: ["--mode", "accept-edits"],
  auto: ["--mode", "auto"],
  full: ["--dangerously-skip-permissions"],
};

/** 대화 중에도 저장하지 않고 버리는 알림. 사람 말 조각 사이에 끼어도 말이 쪼개지지 않게 먼저 거른다. */
const IGNORED = new Set(["available_commands_update", "current_mode_update", "session_info_update", "config_option_update"]);
const rec = (v: unknown): Record<string, unknown> | undefined => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined);
const textOf = (update: Record<string, unknown>) => (typeof rec(update.content)?.text === "string" ? (rec(update.content)!.text as string) : "");

/**
 * `session/update` 알림의 params({sessionId, update})를 사람 말 묶음별로 모아 가져올 사건으로 바꾼다.
 * 저장 모양은 대화 중 저장되는 것과 같다: 조각은 이어 붙여 한 건으로, 턴마다 시작·끝 사건을 붙인다.
 * 커서는 사람 말 묶음 개수이고, since보다 적으면 기록이 줄었으니 TerminalCursorLostError다. 시험용으로 따로 export.
 */
export function antigravityHistoryFrom(updates: unknown[], since?: string): TerminalHistory {
  const turns: { user: string; sessionId: unknown; body: TerminalHistoryEvent[]; thought: string; message: string }[] = [];
  // shortcut: 기록에 메시지 식별자가 없어 사람 말 조각이 연달아 오면 한 말로 합친다(응답 없는 턴 뒤의 말과도 합쳐짐), 식별자가 생기면 그걸로 경계를 나눈다.
  let prevUser = false;
  for (const raw of updates) {
    const update = rec(rec(raw)?.update);
    const kind = update?.sessionUpdate;
    if (!update || typeof kind !== "string") continue;
    if (IGNORED.has(kind)) continue;
    if (kind === "user_message_chunk") {
      if (prevUser && turns.length) turns.at(-1)!.user += textOf(update);
      else turns.push({ user: textOf(update), sessionId: rec(raw)?.sessionId, body: [], thought: "", message: "" });
      prevUser = true;
      continue;
    }
    prevUser = false;
    const turn = turns.at(-1);
    if (!turn) continue;
    if (kind === "agent_thought_chunk") turn.thought += textOf(update);
    else if (kind === "agent_message_chunk") turn.message += textOf(update);
    else turn.body.push({ kind: "antigravity", msg: { method: "session/update", params: { sessionId: turn.sessionId, update } } });
  }
  const from = since ? Number(since) : 0;
  if (!Number.isInteger(from) || from < 0 || from > turns.length) throw new TerminalCursorLostError("터미널 진입 시점의 기록을 찾지 못했다");
  const events: TerminalHistoryEvent[] = [];
  for (const t of turns.slice(from)) {
    const flush = (sessionUpdate: string, text: string): TerminalHistoryEvent[] =>
      text.trim() ? [{ kind: "antigravity", msg: { method: "session/update", params: { sessionId: t.sessionId, update: { sessionUpdate, content: { type: "text", text } } } } }] : [];
    events.push(
      { kind: "user_msg", text: t.user },
      { kind: "antigravity", msg: { method: "session/prompt_started", params: { sessionId: t.sessionId } } },
      ...t.body,
      ...flush("agent_thought", t.thought),
      ...flush("agent_message", t.message),
      { kind: "antigravity", msg: { method: "session/prompt_result", params: { stopReason: "end_turn" } } },
    );
  }
  return { events, cursor: String(turns.length) };
}

export const antigravityTerminal: ProviderTerminal = {
  async launch(o) {
    const l = resolveLaunch(resolveAntigravityBin());
    return {
      file: l.command,
      // agy는 reasoning effort 인자가 없어 넣지 않는다.
      args: [...l.args, "--conversation", o.resumeKey, ...(o.model ? ["--model", o.model] : []), ...MODE[o.permissionMode]],
      env: antigravityChildEnv({ AGY_CLI_DISABLE_AUTO_UPDATE: "1" }),
    };
  },
  async history(o, since, timeoutMs) {
    const updates: unknown[] = [];
    const stdio = new AntigravityStdio({
      args: antigravityAcpArgs("manual"),
      env: antigravityChildEnv(),
      onNotification: (n) => {
        if (n.method === "session/update") updates.push(n.params);
      },
      onServerRequest: async (r) => {
        throw new Error(`기록 읽기는 역방향 요청을 받지 않는다(${r.method})`);
      },
      onExit: () => {},
    });
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        (async () => {
          await stdio.request("initialize", { protocolVersion: 1, clientInfo: ANTIGRAVITY_CLIENT_INFO, clientCapabilities: ANTIGRAVITY_CLIENT_CAPABILITIES }, timeoutMs);
          await stdio.request("session/load", { sessionId: o.resumeKey, cwd: o.cwd, mcpServers: [] }, timeoutMs);
        })(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error("기록 읽기 시간 초과")), timeoutMs);
        }),
      ]);
      return antigravityHistoryFrom(updates, since);
    } finally {
      clearTimeout(timer);
      await stdio.close().catch(() => {});
    }
  },
};
