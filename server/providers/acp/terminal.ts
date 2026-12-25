/**
 * 외부 ACP 에이전트의 터미널 뷰. 등록할 때 터미널 인자를 적은 에이전트만 쓸 수 있다.
 * 기록은 `session/load`가 흘려 주는 지난 알림으로 읽는다. 읽는 동안만 프로세스를 띄우고 반드시 끝낸다.
 */
import type { CustomAcpAgent } from "../../../shared/http";
import { st } from "../../i18n";
import { modelEnv } from "../modelEnv";
import { TerminalCursorLostError, type ProviderTerminal, type TerminalHistory, type TerminalHistoryEvent } from "../types";
import { AcpTurn } from "./assemble";
import { ACP_KIND, blockText } from "./codec";
import { openAcpSession } from "./session";
import { acpLaunch } from "./transport";

type Rec = Record<string, unknown>;
const CONTENT = new Set(["user_message_chunk", "agent_message_chunk", "agent_thought_chunk", "tool_call", "tool_call_update", "plan"]);

/** 지난 알림 → 가져올 사건. 커서는 `c<대화 알림 개수>`다. 시험용으로 따로 내보낸다. */
export function acpHistoryFrom(updates: readonly Rec[], since?: string): TerminalHistory {
  const content = updates.filter((u) => CONTENT.has(String(u.sessionUpdate)));
  const from = since === undefined ? 0 : Number(/^c(\d+)$/.exec(since)?.[1] ?? NaN);
  if (!(from <= content.length)) throw new TerminalCursorLostError("터미널 진입 시점의 기록을 찾지 못했다");
  const events: TerminalHistoryEvent[] = [];
  const raw = (method: string, params: Rec) => events.push({ kind: ACP_KIND, msg: { method, params } });
  let user: string | undefined;
  let turn: AcpTurn | null = null;
  const open = () => {
    if (user !== undefined) events.push({ kind: "user_msg", text: user });
    user = undefined;
    raw("session/prompt_started", {});
    return (turn = new AcpTurn((update) => raw("session/update", { update })));
  };
  const close = () => {
    if (user !== undefined) open();
    turn?.end();
    if (turn) raw("session/prompt_result", { stopReason: "end_turn" });
    turn = null;
  };
  for (const update of content.slice(from)) {
    if (update.sessionUpdate !== "user_message_chunk") {
      (turn ?? open()).add(update);
      continue;
    }
    if (user === undefined) close();
    user = (user ?? "") + blockText(update.content);
  }
  close();
  return { events, cursor: `c${content.length}` };
}

export function acpTerminal(agent: CustomAcpAgent): ProviderTerminal {
  const unsupported = () => new Error(st("notice.acp.noTerminal", { name: agent.displayName }));
  return {
    ...(agent.terminalArgs ? {} : { unsupported: true as const }),
    async launch(o) {
      if (!agent.terminalArgs) throw unsupported();
      const { command, args } = acpLaunch(agent);
      return { file: command, args: [...args, ...agent.terminalArgs.map((a) => a.replaceAll("{sessionId}", o.resumeKey))], env: modelEnv() };
    },
    async history(o, since, timeoutMs) {
      if (!agent.terminalArgs) throw unsupported();
      const updates: Rec[] = [];
      const opening = openAcpSession(agent, o.cwd, { onUpdate: (u) => updates.push(u), onRequest: async () => ({ outcome: { outcome: "cancelled" } }) }, o.resumeKey);
      let timer: ReturnType<typeof setTimeout> | undefined;
      const late = new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new Error("기록 읽기 시간 초과")), timeoutMs)));
      try {
        await Promise.race([opening, late]);
        return acpHistoryFrom(updates, since);
      } finally {
        clearTimeout(timer);
        // 시간이 지나 먼저 돌아가더라도 뒤늦게 열린 프로세스를 남기지 않는다.
        void opening.then(({ stdio }) => stdio.close(), () => {});
      }
    },
  };
}
