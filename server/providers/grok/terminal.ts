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
const IGNORED = new Set(["available_commands_update", "current_mode_update"]);
/** 대화 내용 알림. 커서는 이 중 마지막 것까지만 센다. */
const CONTENT = new Set(["user_message_chunk", "agent_message_chunk", "agent_thought_chunk", "tool_call", "tool_call_update"]);
const rec = (v: unknown): Record<string, unknown> | undefined => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined);
const textOf = (update: Record<string, unknown>) => (typeof rec(update.content)?.text === "string" ? (rec(update.content)!.text as string) : "");

/**
 * `session/update` 알림의 params({sessionId, update})를 사람 말 묶음별로 모아 가져올 사건으로 바꾼다.
 * 저장 모양은 대화 중 저장되는 것과 같다: 조각은 이어 붙여 한 건으로, 턴마다 시작·끝 사건을 붙인다.
 * 커서는 `u` + 걸러낸 뒤 남은 원본 알림 중 마지막 대화 내용 알림의 위치+1이다(꼬리에 붙는 메타 알림은 세지 않는다. 말 묶음 수를 쓰면 답 없이 끝난 마지막 턴에 터미널 첫 말이 합쳐져 빠진다).
 * 그 위치에서 자른 뒤 묶는다. 옛 형식(숫자만, 묶음 수)도 읽는다. since보다 기록이 짧으면 TerminalCursorLostError다. 시험용으로 따로 export.
 */
export function grokHistoryFrom(updates: unknown[], since?: string): TerminalHistory {
  const kept: unknown[] = [];
  for (const raw of updates) {
    const kind = rec(rec(raw)?.update)?.sessionUpdate;
    if (typeof kind === "string" && !IGNORED.has(kind)) kept.push(raw);
  }
  // 새 형식 커서면 그 위치에서 먼저 자른다. 옛 형식은 전부 묶은 뒤 묶음 수로 자른다.
  const cut = since?.startsWith("u") ? Number(since.slice(1)) : undefined;
  if (cut !== undefined && (!Number.isInteger(cut) || cut < 0 || cut > kept.length)) throw new TerminalCursorLostError("터미널 진입 시점의 기록을 찾지 못했다");
  const turns: { user: string; sessionId: unknown; body: TerminalHistoryEvent[]; thought: string; message: string }[] = [];
  // shortcut: 기록에 메시지 식별자가 없어 사람 말 조각이 연달아 오면 한 말로 합친다(응답 없는 턴 뒤의 말과도 합쳐짐), 식별자가 생기면 그걸로 경계를 나눈다.
  let prevUser = false;
  for (const raw of kept.slice(cut ?? 0)) {
    const update = rec(rec(raw)?.update)!;
    const kind = update.sessionUpdate as string;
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
    else turn.body.push({ kind: "grok", msg: { method: "session/update", params: { sessionId: turn.sessionId, update } } });
  }
  const from = cut !== undefined ? 0 : since ? Number(since) : 0;
  if (!Number.isInteger(from) || from < 0 || from > turns.length) throw new TerminalCursorLostError("터미널 진입 시점의 기록을 찾지 못했다");
  const events: TerminalHistoryEvent[] = [];
  for (const t of turns.slice(from)) {
    const flush = (sessionUpdate: string, text: string): TerminalHistoryEvent[] =>
      text.trim() ? [{ kind: "grok", msg: { method: "session/update", params: { sessionId: t.sessionId, update: { sessionUpdate, content: { type: "text", text } } } } }] : [];
    events.push(
      { kind: "user_msg", text: t.user },
      { kind: "grok", msg: { method: "session/prompt_started", params: { sessionId: t.sessionId } } },
      ...t.body,
      ...flush("agent_thought", t.thought),
      ...flush("agent_message", t.message),
      { kind: "grok", msg: { method: "session/prompt_result", params: { stopReason: "end_turn" } } },
    );
  }
  return { events, cursor: `u${kept.map((raw) => CONTENT.has(rec(rec(raw)?.update)?.sessionUpdate as string)).lastIndexOf(true) + 1}` };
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
