/**
 * 턴 영수증 — 사용자 말 하나로 시작한 일에서 실제로 바뀐 파일, 실패한 명령, 남은 할 일을 모은다.
 * AI는 부르지 않는다. 기록은 중립 사건으로만 읽고, 셸 명령이 바꾼 파일은 턴 앞뒤 스냅샷을 견준 결과(호출부가 넘긴다)에서 온다.
 * 한계: 사람이 거절한 명령과 실패한 명령은 기록에서 구분되지 않아 함께 실패로 센다(reviewSummary와 같다).
 */
import path from "node:path";
import type { AgentEvent } from "../../shared/agentEvent";
import type { TurnReceiptFile, TurnReceiptResponse } from "../../shared/brain";
import { config } from "../config";
import type { AetherEvent } from "../types";
import type { ProviderEventCodec } from "./codec/types";
import { patch, shownPath, type MutationPreview } from "./mutationPreview";
import { lastSeqFromDisk, readEventsPage, userMessageSeqsNewestFirst } from "./persistence";
import { mayChangeFiles, summarizeReview } from "./reviewSummary";
import { isHiddenSeq, type HiddenRange } from "./rewind";
import type { SnapshotChange, SnapshotTurn, SnapshotTurnChanges } from "./turnSnapshot";
import { canonPath, isSecretTarget } from "./workspaceFiles";

const PAGE = 2_000;
const PROMPT_MAX = 300;
/** 이 턴에 할 일 갱신이 없을 때 앞에서 찾아볼 사건 수. */
const TODO_LOOKBACK = 2_000;

type Codec = Pick<ProviderEventCodec, "normalize">;

export type SessionTurn = SnapshotTurn & {
  /** 이 턴의 마지막 사건 순번. */
  endSeq: number;
  prompt: string;
  /** 숨긴 구간을 뺀 원본 사건. 첫 사건은 턴을 연 사용자 말이다. */
  raw: AetherEvent[];
  events: AgentEvent[];
  completed: boolean;
};

/** 순번이 seq인 사용자 말부터 다음 사용자 말 앞까지. 그 순번이 보이는 사용자 말이 아니면 null이다. */
export function readTurn(id: string, seq: number, ranges: readonly HiddenRange[], codec: Codec): SessionTurn | null {
  const last = lastSeqFromDisk(id);
  const raw: AetherEvent[] = [];
  let nextSeq: number | undefined;
  for (let from = seq; from <= last && nextSeq === undefined; from += PAGE) {
    for (const ev of readEventsPage(id, from + PAGE, PAGE, from).events) {
      if (ranges.length && isHiddenSeq(ev.seq, ranges)) continue;
      if (ev.kind === "user_msg" && ev.seq > seq) { nextSeq = ev.seq; break; }
      if (!raw.length && (ev.kind !== "user_msg" || ev.seq !== seq)) return null;
      raw.push(ev);
    }
  }
  const first = raw[0] as { text?: string } | undefined;
  if (!first) return null;
  const events = raw.flatMap((ev) => codec.normalize(ev));
  const ends = events.filter((e) => e.type === "turn_completed");
  const tail = raw[raw.length - 1];
  return {
    seq,
    ...(nextSeq !== undefined ? { nextSeq } : {}),
    endSeq: tail.seq,
    endAt: ends[ends.length - 1]?.ts ?? tail.ts,
    prompt: (first.text ?? "").slice(0, PROMPT_MAX),
    raw,
    events,
    completed: ends.length > 0 || nextSeq !== undefined,
  };
}

/** 가장 최근에 끝난 턴. 지금 도는 턴은 건너뛴다. */
export function latestCompletedTurn(id: string, ranges: readonly HiddenRange[], codec: Codec): SessionTurn | null {
  for (const seq of userMessageSeqsNewestFirst(id)) {
    if (ranges.length && isHiddenSeq(seq, ranges)) continue;
    const turn = readTurn(id, seq, ranges, codec);
    if (turn?.completed) return turn;
  }
  return null;
}

/** 턴이 시작될 때 남아 있던 마지막 할 일 목록 사건. shortcut: 앞 2,000건까지만 찾는다, 더 긴 턴에서 빠지면 늘린다. */
function todosBefore(id: string, seq: number, ranges: readonly HiddenRange[], codec: Codec): AgentEvent[] {
  const page = readEventsPage(id, seq, TODO_LOOKBACK).events;
  for (let i = page.length - 1; i >= 0; i--) {
    if (ranges.length && isHiddenSeq(page[i].seq, ranges)) continue;
    const plans = codec.normalize(page[i]).filter((e) => e.type === "plan_update" && !e.subtaskOf);
    if (plans.length) return plans.slice(-1);
  }
  return [];
}

export function buildTurnReceipt(id: string, cwd: string, turn: SessionTurn, snapshot: SnapshotTurnChanges | null, ranges: readonly HiddenRange[], codec: Codec): TurnReceiptResponse {
  const planned = turn.events.some((e) => e.type === "plan_update" && !e.subtaskOf);
  const summary = summarizeReview(planned ? turn.events : [...todosBefore(id, turn.seq, ranges, codec), ...turn.events]);
  // 같은 파일이 상대 경로와 절대 경로로 섞여 있어도 한 줄로 모은다.
  const files = new Map<string, TurnReceiptFile>();
  const put = (p: string, seq: number, source: TurnReceiptFile["source"], secret: boolean) => {
    const key = canonPath(path.resolve(cwd, p));
    if (source === "snapshot" && files.has(key)) return;
    files.set(key, { path: shownPath(p, cwd), seq, source, ...(secret || isSecretTarget(cwd, p) ? { redacted: true as const } : {}) });
  };
  for (const f of summary.changedFiles) put(f.path, f.seq, "record", false);
  const compared = snapshot && !snapshot.shared ? snapshot : undefined;
  const lastWork = turn.events.filter(mayChangeFiles).pop()?.seq;
  // 파일을 바꿀 만한 도구를 쓰지 않은 턴이면 그 사이의 변경은 사람이나 다른 프로그램이 한 것이다.
  if (compared && lastWork !== undefined) for (const c of compared.changes) put(c.path, lastWork, "snapshot", !!c.secret);
  return {
    turnSeq: turn.seq,
    endSeq: turn.endSeq,
    prompt: { text: turn.prompt, seq: turn.seq },
    changedFiles: [...files.values()],
    failedCommands: summary.failedCommands,
    otherFailures: summary.otherFailures,
    openTodos: summary.openTodos,
    ...(summary.turnFailed ? { turnFailed: summary.turnFailed } : {}),
    ...(summary.turnError ? { turnError: summary.turnError } : {}),
    snapshot: compared ? "used" : snapshot ? "shared" : "none",
    partial: compared?.truncated ?? false,
  };
}

/** 글로 읽는다. 바이너리면 null. */
function textOf(buf: Buffer | null): string | null {
  if (!buf) return "";
  if (buf.subarray(0, 8192).includes(0)) return null;
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(buf);
  } catch {
    return null;
  }
}

/** 턴 앞뒤 내용의 차이. 내용을 읽을 수 없으면 null이고, 호출부가 다른 수단을 쓴다. */
export async function snapshotPreview(change: SnapshotChange, rel: string): Promise<MutationPreview | null> {
  let before: Buffer | null;
  let after: Buffer | null;
  try {
    [before, after] = await Promise.all([change.before(), change.after()]);
  } catch {
    return null;
  }
  const base: MutationPreview = { kind: change.isCreate ? "write" : "edit", path: rel, ...(change.isCreate ? { isCreate: true } : {}), ...(change.isDelete ? { isDelete: true } : {}) };
  if ((before?.length ?? 0) > config.diffMaxBytes || (after?.length ?? 0) > config.diffMaxBytes) return { ...base, truncated: true };
  const [a, b] = [textOf(before), textOf(after)];
  if (a === null || b === null) return { ...base, binary: true };
  return { ...base, ...patch(rel, a, b) };
}
