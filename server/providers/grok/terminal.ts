/**
 * Grok 터미널 뷰 — 대화형 화면을 띄울 명령과, 터미널 동안 쌓인 기록 읽기.
 *
 * 기록은 `session/load`가 흘려 주는 지난 알림을 모아 읽는다. 읽는 동안만 프로세스를 띄우고, 어떤 경우에도 끝낸다.
 */
import type { PermissionMode } from "../../../shared/http";
import { resolveLaunch } from "../installed";
import { TerminalCursorLostError, type ProviderTerminal, type TerminalHistory, type TerminalHistoryEvent } from "../types";
import { GROK_CLI_MODE, grokAgentArgs } from "./args";
import { grokChildEnv } from "./env";
import { GROK_CLIENT_INFO, GrokStdio, resolveGrokBin } from "./transport";

const withSandbox = (mode: keyof typeof GROK_CLI_MODE) => ["--permission-mode", GROK_CLI_MODE[mode], "--sandbox", "workspace"];
/** 권한 모드 → TUI 인자. */
const MODE: Record<PermissionMode, string[]> = {
  manual: withSandbox("manual"),
  edits: withSandbox("edits"),
  auto: withSandbox("auto"),
  full: ["--always-approve"],
};

/** 대화 중에도 저장하지 않고 버리는 알림. 사람 말 조각 사이에 끼어도 말이 쪼개지지 않게 먼저 거른다. */
const IGNORED = new Set(["available_commands_update", "current_mode_update", "session_info_update", "config_option_update"]);
/** 대화 내용 알림. 커서는 이 알림들의 개수(`c<N>`)만 센다. 비-대화 알림이 늘거나 줄어도 위치가 어긋나지 않는다. */
const CONTENT = new Set(["user_message_chunk", "agent_message_chunk", "agent_thought_chunk", "tool_call", "tool_call_update"]);
const rec = (v: unknown): Record<string, unknown> | undefined => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined);
const textOf = (update: Record<string, unknown>) => (typeof rec(update.content)?.text === "string" ? (rec(update.content)!.text as string) : "");

/**
 * `session/update` 알림의 params({sessionId, update})를 사람 말 묶음별로 모아 가져올 사건으로 바꾼다.
 * 저장 모양은 대화 중 저장되는 것과 같다: 조각은 이어 붙여 한 건으로, 턴마다 시작·끝 사건을 붙인다.
 * 커서는 `c` + 대화 내용 알림(CONTENT) 개수다(비-대화 알림의 증감에 영향받지 않는다).
 * 옛 형식(`u<N>` 원본 위치, 숫자만=묶음 수)도 함께 읽는다. since보다 기록이 짧으면 TerminalCursorLostError다. 시험용으로 따로 export.
 */
export function grokHistoryFrom(updates: unknown[], since?: string): TerminalHistory {
  const kept: unknown[] = [];
  let contentCount = 0;
  for (const raw of updates) {
    const kind = rec(rec(raw)?.update)?.sessionUpdate;
    if (typeof kind === "string" && !IGNORED.has(kind)) {
      kept.push(raw);
      if (CONTENT.has(kind)) contentCount++;
    }
  }
  let sliceStart = 0;
  let legacyTurnFrom: number | undefined;
  if (since?.startsWith("c")) {
    const cut = Number(since.slice(1));
    if (!Number.isInteger(cut) || cut < 0 || cut > contentCount) throw new TerminalCursorLostError("터미널 진입 시점의 기록을 찾지 못했다");
    let seen = 0;
    sliceStart = kept.length;
    for (let i = 0; i < kept.length; i++) {
      const kind = rec(rec(kept[i])?.update)?.sessionUpdate as string;
      if (seen === cut) {
        sliceStart = i;
        break;
      }
      if (CONTENT.has(kind)) seen++;
    }
  } else if (since?.startsWith("u")) {
    const cut = Number(since.slice(1));
    if (!Number.isInteger(cut) || cut < 0 || cut > kept.length) throw new TerminalCursorLostError("터미널 진입 시점의 기록을 찾지 못했다");
    sliceStart = cut;
  } else if (since) {
    legacyTurnFrom = Number(since);
  }
  type TurnAcc = { user?: string; sessionId: unknown; body: TerminalHistoryEvent[]; thought: string; message: string };
  const turns: TurnAcc[] = [];
  const flushBuffers = (turn: TurnAcc) => {
    if (turn.thought.trim()) {
      turn.body.push({ kind: "grok", msg: { method: "session/update", params: { sessionId: turn.sessionId, update: { sessionUpdate: "agent_thought", content: { type: "text", text: turn.thought } } } } });
    }
    turn.thought = "";
    if (turn.message.trim()) {
      turn.body.push({ kind: "grok", msg: { method: "session/update", params: { sessionId: turn.sessionId, update: { sessionUpdate: "agent_message", content: { type: "text", text: turn.message } } } } });
    }
    turn.message = "";
  };
  // shortcut: 기록에 메시지 식별자가 없어 사람 말 조각이 연달아 오면 한 말로 합친다(응답 없는 턴 뒤의 말과도 합쳐짐), 식별자가 생기면 그걸로 경계를 나눈다.
  let prevUser = false;
  for (const raw of kept.slice(sliceStart)) {
    const update = rec(rec(raw)?.update)!;
    const kind = update.sessionUpdate as string;
    if (kind === "user_message_chunk") {
      if (prevUser && turns.length && turns.at(-1)!.user !== undefined) turns.at(-1)!.user += textOf(update);
      else turns.push({ user: textOf(update), sessionId: rec(raw)?.sessionId, body: [], thought: "", message: "" });
      prevUser = true;
      continue;
    }
    prevUser = false;
    let turn = turns.at(-1);
    if (!turn) {
      if (!CONTENT.has(kind)) continue;
      turn = { sessionId: rec(raw)?.sessionId, body: [], thought: "", message: "" };
      turns.push(turn);
    }
    if (kind === "agent_thought_chunk") turn.thought += textOf(update);
    else if (kind === "agent_message_chunk") turn.message += textOf(update);
    else {
      flushBuffers(turn);
      turn.body.push({ kind: "grok", msg: { method: "session/update", params: { sessionId: turn.sessionId, update } } });
    }
  }
  const from = legacyTurnFrom ?? 0;
  if (!Number.isInteger(from) || from < 0 || from > turns.length) throw new TerminalCursorLostError("터미널 진입 시점의 기록을 찾지 못했다");
  const events: TerminalHistoryEvent[] = [];
  for (const t of turns.slice(from)) {
    flushBuffers(t);
    if (t.user !== undefined) events.push({ kind: "user_msg", text: t.user });
    events.push(
      { kind: "grok", msg: { method: "session/prompt_started", params: { sessionId: t.sessionId } } },
      ...t.body,
      { kind: "grok", msg: { method: "session/prompt_result", params: { stopReason: "end_turn" } } },
    );
  }
  return { events, cursor: `c${contentCount}` };
}

export const grokTerminal: ProviderTerminal = {
  async launch(o) {
    const l = resolveLaunch(resolveGrokBin());
    return {
      file: l.command,
      args: [...l.args, ...MODE[o.permissionMode], "--no-alt-screen", "-r", o.resumeKey, ...(o.model ? ["-m", o.model] : []), ...(o.effort ? ["--reasoning-effort", o.effort] : [])],
      env: grokChildEnv({ GROK_DISABLE_AUTOUPDATER: "1" }),
    };
  },
  async history(o, since, timeoutMs) {
    const updates: unknown[] = [];
    const stdio = new GrokStdio({
      args: grokAgentArgs({ permissionMode: "manual" }),
      env: grokChildEnv(),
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
          await stdio.request("initialize", { protocolVersion: 1, clientInfo: GROK_CLIENT_INFO, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false } }, timeoutMs);
          await stdio.request("session/load", { sessionId: o.resumeKey, cwd: o.cwd, mcpServers: [] }, timeoutMs);
        })(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error("기록 읽기 시간 초과")), timeoutMs);
        }),
      ]);
      return grokHistoryFrom(updates, since);
    } finally {
      clearTimeout(timer);
      await stdio.close().catch(() => {});
    }
  },
};
