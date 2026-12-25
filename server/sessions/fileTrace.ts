/**
 * 파일에서 그 파일을 고친 세션 찾기 — 중립 사건을 하나씩 받아 "어느 턴에 어느 파일을 고쳤는지" 모으는 순수 누적기.
 * 그 턴에서 사람이 고른 답(결정)과 허용한 도구 실행(승인)도 함께 모은다.
 * AI도 git도 부르지 않는다. provider 이름이나 도구 원본 이름은 보지 않고 중립 필드(toolKind, paths, isError, user_text)와 Aether 제어 사건만 읽는다.
 * 한계: 셸 명령으로 고친 파일은 기록에 경로가 없다. 호출부가 turns()와 턴 스냅샷을 견줘 채운다.
 */
import type { AgentEvent } from "../../shared/agentEvent";
import type { SessionDecision, TraceApproval } from "../../shared/brain";
import { isControlEvent, type AetherEvent, type PermissionRequest } from "../types";
import type { ProviderEventCodec } from "./codec/types";
import { extractSessionDecisions } from "./decisions";
import { mayChangeFiles } from "./reviewSummary";
import { touchesSecret } from "./secretPaths";
import type { SnapshotTurn } from "./turnSnapshot";

const PROMPT_MAX = 300;
const COMMANDS_PER_TURN = 5;
const COMMAND_MAX = 300;
const APPROVALS_PER_TURN = 5;

export type FileTouch = {
  seq: number;
  at: number;
  prompt?: { text: string; seq: number };
  commands: { text: string; seq: number }[];
  decisions?: SessionDecision[];
  approvals?: TraceApproval[];
};

/** 턴 하나를 스냅샷과 견줄 때 쓰는 값. touch는 그 턴이 파일을 고친 것으로 밝혀졌을 때 내보낼 기록이다. */
export type TraceTurn = SnapshotTurn & { mayChange: boolean; touch: FileTouch };

type Turn = {
  prompt?: { text: string; seq: number };
  commands: { text: string; seq: number }[];
  edits: { toolId: string; keys: string[]; seq: number; at: number }[];
  /** 질문·질문지 사건 원본. 결정은 턴이 다 모인 뒤에 뽑는다. */
  asks: AetherEvent[];
  granted: { req: PermissionRequest; seq: number }[];
  mayChange: boolean;
  /** 마지막 턴 종료 시각. 종료 사건이 없으면 마지막 사건의 시각. */
  endAt?: number;
  lastAt: number;
};

const newTurn = (): Turn => ({ commands: [], edits: [], asks: [], granted: [], mayChange: false, lastAt: 0 });

/** keyOf는 기록의 경로를 비교용 열쇠(실제 절대 경로)로 바꾼다. cwd를 주면 승인 대상이 그 아래 경로일 때 짧은 경로로 보인다. 사건은 오래된 것부터 넣는다. */
export function createFileTouches(keyOf: (p: string) => string, cwd?: string) {
  const turns: Turn[] = [newTurn()];
  const failed = new Map<string, boolean>(); // 같은 toolId의 마지막 결과가 유효하다
  const targets = new Map<string, string>(); // toolId → 호출 기록의 대상 글
  const requests = new Map<string, PermissionRequest>();
  // 브리프 질문지는 앞 턴 끝에 나오고 답은 다음 턴을 연다. 답이 온 턴에서 질문을 찾을 수 있게 마지막 것을 들고 있는다.
  let sheet: AetherEvent | undefined;
  let codec: Pick<ProviderEventCodec, "normalize"> | undefined;

  /** 턴에 붙일 결정과 승인. 없으면 칸을 만들지 않는다. */
  const context = (t: Turn): Pick<FileTouch, "decisions" | "approvals"> => {
    const decisions = codec && t.asks.length ? extractSessionDecisions(t.asks, [], codec) : [];
    const approvals = t.granted.slice(-APPROVALS_PER_TURN).map(({ req, seq }): TraceApproval => {
      const target = targets.get(req.toolUseID) ?? req.mutation?.path;
      const tool = req.displayName || req.toolName;
      if (!target) return { seq, tool };
      return touchesSecret({ paths: [target, req.mutation?.path], command: target }) ? { seq, tool, redacted: true } : { seq, tool, target: (cwd && target.startsWith(`${cwd}/`) ? target.slice(cwd.length + 1) : target).slice(0, COMMAND_MAX) };
    });
    return { ...(decisions.length ? { decisions } : {}), ...(approvals.length ? { approvals } : {}) };
  };

  return {
    add(ev: AgentEvent) {
      if (ev.type === "user_text") {
        const prev = turns[turns.length - 1];
        turns.push({ ...newTurn(), prompt: { text: ev.text.slice(0, PROMPT_MAX), seq: ev.seq }, asks: prev.asks.filter((x) => x.seq === ev.seq) });
        prev.asks = prev.asks.filter((x) => x.seq !== ev.seq);
      }
      const turn = turns[turns.length - 1];
      turn.lastAt = ev.ts;
      if (ev.type === "turn_completed") {
        turn.endAt = ev.ts;
      } else if (ev.type === "tool_result") {
        failed.set(ev.toolId, ev.isError === true);
      } else if (ev.type === "tool_call") {
        const target = ev.target?.trim();
        if (target || ev.paths?.length) targets.set(ev.toolId, target || ev.paths!.join(", "));
        if (mayChangeFiles(ev)) turn.mayChange = true;
        if (ev.toolKind === "file_change" && ev.paths?.length) turn.edits.push({ toolId: ev.toolId, keys: ev.paths.map(keyOf), seq: ev.seq, at: ev.ts });
        else if (ev.toolKind === "bash" && target && turn.commands.length < COMMANDS_PER_TURN) turn.commands.push({ text: target.slice(0, COMMAND_MAX), seq: ev.seq });
      }
    },
    /** 질문·승인 같은 Aether 제어 사건. 같은 원본의 add보다 먼저 부른다. */
    addControl(ev: AetherEvent, c: Pick<ProviderEventCodec, "normalize">) {
      codec = c;
      const turn = turns[turns.length - 1];
      if (isControlEvent(ev, "questionnaire")) sheet = ev;
      else if (isControlEvent(ev, "question_request") || isControlEvent(ev, "question_resolved")) turn.asks.push(ev);
      // 답 글은 곧 새 턴을 연다. add가 같은 순번의 것을 새 턴으로 옮긴다.
      else if (isControlEvent(ev, "user_msg")) turn.asks.push(...(sheet && ev.questionnaireAnswer ? [{ ...sheet, seq: ev.seq }] : []), ev);
      else if (isControlEvent(ev, "permission_request")) requests.set(ev.req.id, ev.req);
      else if (isControlEvent(ev, "permission_resolved") && ev.decision === "allow") {
        const req = requests.get(ev.id);
        if (req) turn.granted.push({ req, seq: ev.seq });
      }
    },
    /** 경로 열쇠 → 그 파일을 고친 턴들(오래된 것부터). 실패한 수정만 있는 턴은 빠진다. */
    result(): Map<string, FileTouch[]> {
      const out = new Map<string, FileTouch[]>();
      for (const t of turns) {
        const last = new Map<string, { seq: number; at: number }>();
        for (const e of t.edits) if (failed.get(e.toolId) !== true) for (const k of e.keys) last.set(k, { seq: e.seq, at: e.at });
        const extra = last.size ? context(t) : {};
        for (const [k, m] of last) out.set(k, [...(out.get(k) ?? []), { ...m, ...(t.prompt ? { prompt: t.prompt } : {}), commands: t.commands, ...extra }]);
      }
      return out;
    },
    /** 사람 말로 시작한 턴들(오래된 것부터). 스냅샷과 견줘 셸 명령이 고친 파일을 찾는 데 쓴다. */
    turns(): TraceTurn[] {
      return turns.flatMap((t, i): TraceTurn[] => {
        if (!t.prompt) return [];
        const nextSeq = turns[i + 1]?.prompt?.seq;
        const endAt = t.endAt ?? t.lastAt;
        return [{ seq: t.prompt.seq, ...(nextSeq !== undefined ? { nextSeq } : {}), endAt, mayChange: t.mayChange, touch: { seq: t.commands[t.commands.length - 1]?.seq ?? t.prompt.seq, at: endAt, prompt: t.prompt, commands: t.commands, ...context(t) } }];
      });
    },
  };
}
