/**
 * Claude 터미널 뷰 — 대화형 화면을 띄울 명령과, 터미널 동안 쌓인 기록 읽기.
 *
 * 기록은 SDK가 세션 파일에서 읽는다(프로세스를 띄우지 않는다). 권한 모드는 TUI 인자로 옮긴다.
 */
import type { SessionMessage as ClaudeSessionMessage } from "@anthropic-ai/claude-agent-sdk";
import type { PermissionMode } from "../../../shared/http";
import { resolveClaudeBin } from "../../auth/claudeLogin";
import { resolveLaunch } from "../installed";
import { TerminalCursorLostError, type ProviderTerminal, type TerminalHistory, type TerminalHistoryEvent } from "../types";
import { claudeCredentials, claudeModelEnv } from "./credentials";
import { loadClaudeSdk } from "./sdk";

/** 권한 모드 → TUI 인자. */
const MODE: Record<PermissionMode, string[]> = {
  manual: ["--permission-mode", "manual"],
  edits: ["--permission-mode", "acceptEdits"],
  auto: ["--permission-mode", "auto"],
  full: ["--dangerously-skip-permissions"],
};

/** CLI 내부 로컬 명령 기록 태그. 세션 파일에 user 메시지로 남지만 사람 대화가 아니다. */
const LOCAL_CMD_RE = /^\s*<(?:command-name|command-message|command-args|local-command-stdout|local-command-stderr|local-command-caveat)\b/;

/** 사람이 친 글이면 그 글을, 도구 결과·빈 글이면 undefined. */
function humanText(message: unknown): string | undefined {
  const content = (message as { content?: unknown } | null)?.content;
  if (typeof content === "string") return content || undefined;
  if (!Array.isArray(content) || content.some((b) => (b as { type?: unknown })?.type === "tool_result")) return undefined;
  const text = content.map((b) => ((b as { type?: unknown })?.type === "text" ? String((b as { text?: unknown }).text ?? "") : "")).join("");
  return text || undefined;
}

/** 커서는 `마지막 메시지 uuid@시각(ms)`. 시각은 압축으로 uuid를 잃었을 때 쓴다. 옛 형식(uuid만)도 읽는다. */
const cursorOf = (uuid: string, lastStamp: number) => `${uuid}@${Math.max(Number.isFinite(lastStamp) ? lastStamp + 1 : 0, Date.now())}`;
/** SDK 실제 반환에는 있으나 타입에는 없는 시각 필드. */
const stampOf = (m: ClaudeSessionMessage) => Date.parse((m as { timestamp?: string }).timestamp ?? "");

/**
 * SDK가 읽어 온 메시지를 가져올 사건으로 바꾼다. 시험용으로 따로 export.
 * 터미널 안에서 대화가 압축되면 SDK가 압축 경계 앞 메시지를 돌려주지 않아 커서 uuid가 사라진다.
 * 그때는 커서에 적힌 시각 이후의 메시지만 하나씩 가려 가져온다(압축 보존 구간의 옛 메시지는 거른다).
 * 압축 전 터미널 대화는 가져올 수 없으므로, 압축 요약 글은 일부러 남겨 빠진 부분을 사람이 볼 수 있게 한다.
 */
export function claudeHistoryFrom(msgs: ClaudeSessionMessage[], since?: string): TerminalHistory {
  let from = 0;
  let lostUuid = false;
  let at = NaN;
  if (since) {
    const sep = since.lastIndexOf("@");
    const uuid = sep < 0 ? since : since.slice(0, sep);
    if (sep >= 0) at = Number(since.slice(sep + 1));
    const found = msgs.findIndex((m) => m.uuid === uuid);
    if (found >= 0) from = found + 1;
    else {
      if (!Number.isFinite(at) || !msgs.some((m) => stampOf(m) >= at)) throw new TerminalCursorLostError("터미널 진입 시점의 기록을 찾지 못했다");
      lostUuid = true;
    }
  }
  const mapped: TerminalHistoryEvent[] = msgs.slice(from).flatMap((m): TerminalHistoryEvent[] => {
    if (lostUuid && !(stampOf(m) >= at)) return [];
    const text = m.type === "user" && m.parent_tool_use_id === null ? humanText(m.message) : undefined;
    if (text !== undefined) {
      if (LOCAL_CMD_RE.test(text)) return [];
      return [{ kind: "user_msg", text }];
    }
    return [{ kind: "sdk", msg: { type: m.type, uuid: m.uuid, session_id: m.session_id, message: m.message, parent_tool_use_id: m.parent_tool_use_id } }];
  });
  // 세션 파일에는 턴 끝 결과가 없다. 대화 중 저장되는 것과 같게, 다음 사람 글 앞과 맨 끝에 결과를 합성해 턴을 닫는다.
  const turnEnd: TerminalHistoryEvent = { kind: "sdk", msg: { type: "result", subtype: "success", is_error: false } };
  const events: TerminalHistoryEvent[] = [];
  let open = false;
  for (const e of mapped) {
    if (e.kind === "user_msg" && open) events.push(turnEnd);
    events.push(e);
    open = true;
  }
  if (open) events.push(turnEnd);
  const lastMsg = msgs.at(-1);
  return { events, cursor: lastMsg?.uuid ? cursorOf(lastMsg.uuid, stampOf(lastMsg)) : since ?? "" };
}

export const claudeTerminal: ProviderTerminal = {
  async launch(o) {
    const l = resolveLaunch(resolveClaudeBin());
    return {
      file: l.command,
      args: [...l.args, "--resume", o.resumeKey, ...(o.model ? ["--model", o.model] : []), ...(o.effort ? ["--effort", o.effort] : []), ...MODE[o.permissionMode]],
      // 두 번째 인자 false: 접속 이름표(CLAUDE_CODE_ENTRYPOINT)를 지운 채 둔다. 터미널은 사람이 직접 쓰는 화면이라 서버 이름을 달지 않는다.
      // 전체 화면 모드(사용자 설정 tui: fullscreen)는 지나간 줄을 터미널에 남기지 않아 스크롤바와 터치 스크롤이 듣지 않는다
      env: { ...claudeModelEnv(claudeCredentials, false), DISABLE_AUTOUPDATER: "1", CLAUDE_CODE_DISABLE_ALTERNATE_SCREEN: "1" },
    };
  },
  async history(o, since, timeoutMs) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const sdk = await loadClaudeSdk();
      const msgs = await Promise.race([
        sdk.getSessionMessages(o.resumeKey, { dir: o.cwd }),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error("기록 읽기 시간 초과")), timeoutMs);
        }),
      ]);
      return claudeHistoryFrom(msgs, since);
    } finally {
      clearTimeout(timer);
    }
  },
};
