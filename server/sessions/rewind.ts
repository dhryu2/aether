import { FailureTracker } from "../providers/failureTracking";
import { classifyError } from "../observability/event";
import { isManagedWorkspacePath } from "./isolatedWorkspace";
/**
 * 대화 되돌리기.
 * 지운 구간은 사건 기록에서 빼지 않고, 순번 범위로 숨긴다.
 * 파일은 그 말 직전에 찍은 작업 폴더 스냅샷(turnSnapshot)으로 되돌리고, 없으면 승인 당시에 남겨 둔 이전 내용만 되돌린다. 모델 실행기에는 손대지 않는다.
 */
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { config } from "../config";
import { deleteLetterRanges } from "../db/sessionLetter";
import { reportError } from "../observability/report";
import type { HiddenRangeSummary, RewindPreviewResponse } from "../../shared/http";
import { isControlEvent, type AetherEvent, type MutationPreview, type SessionMeta, type TextAttachment } from "../types";
import { appendTexts } from "./textAttachments";
import { readBefore } from "./mutationPreview";
import * as store from "./persistence";
import { isSensitiveRealSync, resolveFileUnderCwd, resolveWorkFolder, sensitiveIdsSync } from "./safePath";
import { isSecretPath } from "./secretPaths";
import type { SnapshotPlan } from "./turnSnapshot";

const failures = new FailureTracker();

export type HiddenRange = { after: number; until: number };

export type SkipReason = "secret" | "binary" | "truncated" | "unknown" | "outside";

export type CheckpointNote = {
  seq: number;
  path: string;
  before: string | null;
  isCreate: boolean;
  ok: boolean;
  skip?: SkipReason;
  /** `before`가 파일 전체임을 뜻한다. 이 표시가 없는 옛 기록은 Edit 조각일 수 있어 복원하지 않는다. */
  wholeFile?: true;
  /** 승인 순간 파일의 권한(`stat.mode & 0o777`). 없는 옛 기록은 복원할 때 0600으로 쓴다. */
  mode?: number;
  /** 스냅샷 복원만 쓰는 메모리 값. 있으면 `before` 대신 이 바이트를 쓴다. */
  data?: Buffer;
  /** 스냅샷 복원만 쓰는 메모리 값. 파일을 지운 뒤 비게 된 상위 폴더 가운데 이 시각(ms) 뒤에 생긴 것도 지운다. */
  pruneSince?: number;
};

export class RewindError extends Error {
  constructor(readonly code: "busy" | "missing" | "notfound" | "changed") {
    super(code);
    this.name = "RewindError";
  }
}

export function parseHiddenRanges(raw: unknown): HiddenRange[] {
  if (!Array.isArray(raw)) return [];
  const out: HiddenRange[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const after = (item as { after?: unknown }).after;
    const until = (item as { until?: unknown }).until;
    if (typeof after !== "number" || typeof until !== "number") continue;
    if (!Number.isInteger(after) || !Number.isInteger(until) || until <= after) continue;
    out.push({ after, until });
  }
  return out;
}

export function sessionWasRewound(meta: Pick<SessionMeta, "rewound" | "hiddenRanges" | "reseedText"> | null | undefined): boolean {
  if (!meta) return false;
  return meta.rewound === true || (meta.hiddenRanges?.length ?? 0) > 0 || !!meta.reseedText?.trim();
}

/** 다른 범위에 통째로 들어가지 않는 범위만, after 순으로. 범위끼리는 부분 겹침이 없다. */
export function outerRanges(ranges: readonly HiddenRange[]): HiddenRange[] {
  const out = ranges.filter((r, i) => !ranges.some((o, j) => j !== i && o.after <= r.after && r.until <= o.until && (o.after < r.after || r.until < o.until || j < i)));
  return out.sort((a, b) => a.after - b.after);
}

/** 화면에 접힌 표시줄로 보일 바깥 범위마다 사용자 말 개수를 채운다. */
export function summarizeHiddenRanges(id: string, ranges: readonly HiddenRange[]): HiddenRangeSummary[] {
  return outerRanges(ranges).map((r) => ({ ...r, messages: store.countUserMessages(id, r.after, r.until) }));
}

/** 화면이 아직 서버 번호를 받기 전에 붙인 음수 순번은 숨기지 않는다. */
export function isHiddenSeq(seq: number, ranges: readonly HiddenRange[]): boolean {
  if (seq < 0) return false;
  return ranges.some((range) => seq > range.after && seq <= range.until);
}

export function checkpointFromMutation(seq: number, mutation: MutationPreview | undefined): CheckpointNote | null {
  if (!mutation?.path?.trim()) return null;
  const filePath = mutation.path;
  const isCreate = mutation.isCreate === true;
  if (mutation.redacted) return { seq, path: filePath, before: null, isCreate, ok: false, skip: "secret" };
  if (mutation.binary) return { seq, path: filePath, before: null, isCreate, ok: false, skip: "binary" };
  if (mutation.truncated) return { seq, path: filePath, before: null, isCreate, ok: false, skip: "truncated" };
  if (isCreate) return { seq, path: filePath, before: null, isCreate: true, ok: true };
  if (typeof mutation.before !== "string") {
    return { seq, path: filePath, before: null, isCreate: false, ok: false, skip: "unknown" };
  }
  return { seq, path: filePath, before: mutation.before, isCreate: false, ok: true, wholeFile: true };
}

/**
 * 복원·기록이 건드려도 되는 경로인가. 통과하면 해소된 경로를, 막히면 건너뛸 사유를 돌려준다.
 * base는 실제 경로여야 한다. 링크(부모 포함)를 지나는 경로, 비밀·`.git` 내부, 홈의 보호 폴더는 막는다.
 */
function guardedTarget(base: string, filePath: string): { real: string; rel: string; isNew: boolean } | { skip: SkipReason } {
  const target = resolveFileUnderCwd(base, filePath);
  // 글자 그대로의 경로와 링크를 푼 경로가 다르면 어딘가에 링크가 끼어 있다. 링크 대상은 건드리지 않는다.
  //   맥은 한글 이름을 풀어쓴 꼴로 저장하기도 한다. git이 준 이름과 글자 조합만 다른 것은 링크가 아니다.
  if (path.resolve(base, filePath).normalize("NFC") !== target.real.normalize("NFC")) return { skip: "outside" };
  if (isSecretPath(target.rel) || /(^|\/)\.git(\/|$)/i.test(target.rel.replace(/\\/g, "/"))) return { skip: "secret" };
  if (isSensitiveRealSync(target.real, sensitiveIdsSync())) return { skip: "secret" };
  return target;
}

/** 승인 순간 작업 폴더에 있는 이전 내용. 없으면 새 파일이라 되돌릴 때 지운다. */
function noteFromWorkdir(seq: number, filePath: string, cwd: string): CheckpointNote {
  const shown = filePath.trim();
  // 맥의 /var 처럼 폴더 자체가 심볼릭 링크면, 파일만 실제 경로로 풀었을 때 경계 검사가 실패한다.
  let base = cwd;
  try {
    base = fs.realpathSync.native(cwd);
  } catch (error) {
    if (!isManagedWorkspacePath(cwd) && ((error as NodeJS.ErrnoException)?.code === "EACCES" || (error as NodeJS.ErrnoException)?.code === "EPERM")) classifyError(error as Error, "user_action");
    failures.file(error, { component: "session", operation: "session.workspace.realpath", severity: "warning" }, cwd);
    // 폴더가 없으면 아래 경로 검사에서 실패로 남긴다.
  }
  try {
    if (isSecretPath(shown)) return { seq, path: shown, before: null, isCreate: false, ok: false, skip: "secret" };
    const target = guardedTarget(base, shown);
    if ("skip" in target) return { seq, path: shown, before: null, isCreate: false, ok: false, skip: target.skip };
    const { real, rel, isNew } = target;
    const pathShown = rel || shown;
    if (isSecretPath(pathShown)) return { seq, path: pathShown, before: null, isCreate: isNew, ok: false, skip: "secret" };
    if (isNew) return { seq, path: pathShown, before: null, isCreate: true, ok: true };
    const read = readBefore(real);
    failures.clear(`preview:${cwd}:${shown}`);
    if (read.binary) return { seq, path: pathShown, before: null, isCreate: false, ok: false, skip: "binary" };
    if (read.truncated) return { seq, path: pathShown, before: null, isCreate: false, ok: false, skip: "truncated" };
    if (typeof read.before !== "string") return { seq, path: pathShown, before: null, isCreate: false, ok: false, skip: "unknown" };
    let mode: number | undefined;
    try {
      mode = fs.statSync(real).mode & 0o777;
    } catch { /* 권한을 못 읽으면 기록하지 않는다. 복원은 안전 기본값(0600)으로 한다. */ }
    return { seq, path: pathShown, before: read.before, isCreate: false, ok: true, wholeFile: true, mode };
  } catch (error) {
    failures.report(error, { component: "session", operation: "session.checkpoint.preview", severity: "warning" }, `preview:${cwd}:${shown}`);
    return { seq, path: shown, before: null, isCreate: false, ok: false, skip: "outside" };
  }
}

/**
 * 승인한 변경의 복원 기록.
 * 파일 목록이 있으면 승인 순간에 작업 폴더에서 파일마다 이전 내용을 읽는다.
 * 목록이 없고 미리보기에 이전 내용이 있으면 그 한 파일을 그대로 쓴다.
 */
export function checkpointsForApproval(seq: number, mutation: MutationPreview | undefined, cwd: string): CheckpointNote[] {
  if (!mutation) return [];
  const files = mutation.files?.filter((file) => file.path.trim()) ?? [];
  if (files.length) {
    if (mutation.redacted) {
      return files.map((file) => ({
        seq,
        path: file.path.trim(),
        before: null,
        isCreate: file.isCreate === true,
        ok: false,
        skip: "secret" as const,
      }));
    }
    return files.map((file) => noteFromWorkdir(seq, file.path, cwd));
  }
  const one = checkpointFromMutation(seq, mutation);
  return one ? [one] : [];
}

/** 범위 안에서 경로마다 가장 이른 기록만 쓴다. 그 기록이 불완전하면 그 파일은 건너뛴다. */
export function planRewind(
  notes: readonly CheckpointNote[],
  after: number,
  until: number,
): { restore: CheckpointNote[]; skipped: { path: string; reason: SkipReason }[] } {
  const earliest = new Map<string, CheckpointNote>();
  for (const note of notes) {
    if (note.seq <= after || note.seq > until) continue;
    const prev = earliest.get(note.path);
    if (!prev || note.seq < prev.seq) earliest.set(note.path, note);
  }
  const restore: CheckpointNote[] = [];
  const skipped: { path: string; reason: SkipReason }[] = [];
  for (const note of earliest.values()) {
    if (note.ok) restore.push(note);
    else skipped.push({ path: note.path, reason: note.skip ?? "unknown" });
  }
  restore.sort((a, b) => a.path.localeCompare(b.path));
  skipped.sort((a, b) => a.path.localeCompare(b.path));
  return { restore, skipped };
}

export function rewindTarget(
  events: readonly { seq: number; kind: string }[],
  seq: number,
  ranges: readonly HiddenRange[],
): { after: number; until: number } {
  const target = events.find((event) => event.seq === seq);
  if (!target || target.kind !== "user_msg" || isHiddenSeq(seq, ranges)) throw new RewindError("notfound");
  let until = seq;
  for (const event of events) {
    if (isHiddenSeq(event.seq, ranges)) continue;
    if (event.seq > until) until = event.seq;
  }
  // 고른 말까지 숨긴다. 글은 화면이 입력창으로 돌려놓아, 고쳐 보내면 그 자리에서 대화가 이어진다.
  return { after: seq - 1, until };
}

const RESEED_CAP = 16_000;

/** 되돌리기가 보는 중립 사건의 칸들. */
type Normalize = (event: AetherEvent) => readonly {
  type: string;
  text?: string;
  subtaskOf?: string;
  toolId?: string;
  toolKind?: string;
  paths?: string[];
  isError?: boolean;
}[];

export function linesForReseed(
  events: readonly AetherEvent[],
  ranges: readonly HiddenRange[],
  normalize: Normalize,
): { role: "user" | "assistant"; text: string }[] {
  const lines: { role: "user" | "assistant"; text: string }[] = [];
  for (const event of events) {
    if (isHiddenSeq(event.seq, ranges)) continue;
    if (event.kind === "user_msg" && "text" in event && typeof event.text === "string") {
      // 글자 파일 첨부는 모델이 받았던 모양 그대로 붙여 새 실행기도 내용을 본다.
      const full = appendTexts(event.text, (event as { texts?: TextAttachment[] }).texts).trim();
      if (full) {
        lines.push({ role: "user", text: full });
        continue;
      }
    }
    const assistant: string[] = [];
    let user = "";
    for (const piece of normalize(event)) {
      if (piece.type === "tool_result" || piece.type === "text_delta") continue;
      if (piece.type === "user_text" && piece.text?.trim()) user = piece.text.trim();
      else if (piece.type === "text" && !piece.subtaskOf && piece.text?.trim()) assistant.push(piece.text.trim());
    }
    if (user) lines.push({ role: "user", text: user });
    else if (assistant.length) lines.push({ role: "assistant", text: assistant.join("\n") });
  }
  return lines;
}

export type RewindOutcome = {
  restored: string[];
  skipped: { path: string; reason: SkipReason }[];
  after: number;
  until: number;
  /** 숨김 범위 밖에 붙인 완료 순번. 이 순번이 보여야 되돌린 자리가 쉰 상태가 된다. */
  idleSeq?: number;
  /** 같은 폴더에서 다른 세션도 작업해, 스냅샷 대신 승인 기록만으로 되돌렸다. */
  sharedCwd?: true;
};

/** 없는 파일도 비교할 수 있게, 있는 조상까지만 링크를 풀고 나머지는 붙인다. */
function realOf(abs: string): string {
  try {
    return fs.realpathSync.native(abs);
  } catch {
    const parent = path.dirname(abs);
    return parent === abs ? abs : path.join(realOf(parent), path.basename(abs));
  }
}

/**
 * 숨길 구간의 파일 변경 가운데 승인 기록으로 되돌릴 수 없는 것. 셸 명령이 바꾼 파일은 기록에 없어 찾지 못한다.
 * unknownPath는 경로를 알 수 없는 변경이, ranCommand는 셸 명령이 있었다는 뜻이다.
 * covers는 작업 폴더 스냅샷이 맡는 경로를 답한다. 있으면 승인 기록 대신 이것만 본다.
 * 이미 숨겨진 구간의 사건도 planRewind처럼 범위 안이면 함께 본다. 그 변경이 디스크에 남아 있을 수 있다.
 */
function findUnbacked(
  events: readonly AetherEvent[],
  notes: readonly CheckpointNote[],
  after: number,
  until: number,
  cwd: string,
  normalize: Normalize,
  covers?: (rel: string) => boolean,
): { unbacked: string[]; unknownPath: boolean; ranCommand: boolean } {
  const base = realOf(path.resolve(cwd));
  const keyOf = (p: string) => realOf(path.resolve(base, p));
  const approvals = new Map<number, string>(); // 승인 요청 순번 → 도구 호출 id
  const requests = new Map<string, string>(); // 승인 요청 id → 도구 호출 id
  const denied = new Set<string>();
  const failed = new Set<string>();
  let ranCommand = false;
  const calls: { seq: number; toolId: string; paths: string[] }[] = [];
  for (const event of events) {
    if (event.seq <= after || event.seq > until) continue;
    if (isControlEvent(event, "permission_request")) {
      approvals.set(event.seq, event.req.toolUseID);
      requests.set(event.req.id, event.req.toolUseID);
    } else if (isControlEvent(event, "permission_resolved")) {
      // 거절한 뒤 중단되면 실패 결과가 남지 않는다. 같은 호출을 다시 물어 허용했으면 마지막 답을 따른다.
      const toolId = requests.get(event.id);
      if (toolId && event.decision === "deny") denied.add(toolId);
      else if (toolId) denied.delete(toolId);
    }
    for (const piece of normalize(event)) {
      if (piece.type === "tool_call" && piece.toolKind === "bash") ranCommand = true;
      if (!piece.toolId) continue;
      if (piece.type === "tool_result" && piece.isError) failed.add(piece.toolId);
      else if (piece.type === "tool_call" && piece.toolKind === "file_change") calls.push({ seq: event.seq, toolId: piece.toolId, paths: piece.paths ?? [] });
    }
  }
  const firstNote = new Map<string, number>(); // 경로 → 가장 이른 기록 순번
  const backed = new Set<string>(); // 기록이 있는 (도구 호출, 경로)
  const approved = new Set<string>();
  for (const note of notes) {
    if (note.seq <= after || note.seq > until) continue;
    const key = keyOf(note.path);
    firstNote.set(key, Math.min(note.seq, firstNote.get(key) ?? note.seq));
    const toolId = approvals.get(note.seq);
    if (toolId === undefined) continue;
    approved.add(toolId);
    backed.add(`${toolId}\0${key}`);
  }
  const unbacked = new Set<string>();
  let unknownPath = false;
  for (const call of calls) {
    if (failed.has(call.toolId) || denied.has(call.toolId)) continue;
    if (!call.paths.length && !covers && !approved.has(call.toolId)) unknownPath = true;
    for (const p of call.paths) {
      const key = keyOf(p);
      const rel = path.relative(base, key);
      const inside = !!rel && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
      if (covers) {
        if (!inside || !covers(rel.split(path.sep).join("/"))) unbacked.add(inside ? rel : key);
        continue;
      }
      const first = firstNote.get(key);
      // 기록이 있어도 그보다 앞선 무기록 수정은 복원해도 남는다. 승인한 호출은 id로 가려 순번 선후에 기대지 않는다.
      if (first !== undefined && (backed.has(`${call.toolId}\0${key}`) || call.seq >= first)) continue;
      unbacked.add(inside ? rel : key);
    }
  }
  return { unbacked: [...unbacked].sort(), unknownPath, ranCommand };
}

export type FileRestore = "none" | "all" | "partial" | "unchanged";

/** 작업 폴더 스냅샷으로 이미 되돌린 결과. */
type SnapshotOutcome = { restored: string[]; skipped: { path: string; reason: SkipReason }[]; covers: (rel: string) => boolean };

/** 깨어 있는 세션과 잠든 세션이 같은 기준으로 파일을 되돌리고 결과 상태를 정한다. snapshot이 있으면 파일은 이미 되돌렸으므로 승인 기록을 쓰지 않는다. */
export function rewindFiles(
  id: string,
  cwd: string,
  events: readonly AetherEvent[],
  after: number,
  until: number,
  restoreFiles: boolean,
  normalize: Normalize,
  snapshot?: SnapshotOutcome,
): { restored: string[]; skipped: { path: string; reason: SkipReason }[]; fileRestore: FileRestore; ranCommand: boolean; snapshot?: true } {
  if (!restoreFiles) return { restored: [], skipped: [], fileRestore: "none", ranCommand: false };
  if (snapshot) {
    const { unbacked, ranCommand } = findUnbacked(events, [], after, until, cwd, normalize, snapshot.covers);
    const { restored, skipped } = snapshot;
    return { restored, skipped, fileRestore: skipped.length || unbacked.length ? "partial" : restored.length ? "all" : "unchanged", ranCommand, snapshot: true };
  }
  const notes = loadCheckpoints(id);
  // 복원이 파일을 지우면 경로 비교가 달라질 수 있어 먼저 찾는다.
  const { unbacked, unknownPath, ranCommand } = findUnbacked(events, notes, after, until, cwd, normalize);
  const plan = planRewind(notes, after, until);
  const applied = applyRestore(cwd, plan.restore);
  const skipped = [...plan.skipped, ...applied.failed];
  const fileRestore = skipped.length || unbacked.length || unknownPath ? "partial" : applied.restored.length ? "all" : "unchanged";
  return { restored: applied.restored, skipped, fileRestore, ranCommand };
}

/** 되돌리기 전에 복원할 수 있는 파일과 없는 파일을 알려 준다. 아무것도 바꾸지 않는다. */
export function previewRewind(
  meta: Pick<SessionMeta, "id" | "hiddenRanges"> & Partial<Pick<SessionMeta, "cwd">>,
  seq: number,
  normalize: Normalize = () => [],
  snapshot?: SnapshotPlan | null,
): RewindPreviewResponse {
  const events = store.readEventsSince(meta.id, 0);
  const target = rewindTarget(events, seq, parseHiddenRanges(meta.hiddenRanges));
  let until = target.until;
  for (const event of events) if (event.seq > until) until = event.seq;
  if (snapshot && !snapshot.sharedCwd) {
    const unbacked = meta.cwd ? findUnbacked(events, [], target.after, until, meta.cwd, normalize, snapshot.covers).unbacked : [];
    return { restore: snapshot.restore.map((note) => note.path), skipped: snapshot.skipped, unbacked, snapshot: true, planKey: snapshot.key, ...(snapshot.removes.length ? { removes: snapshot.removes } : {}), ...(snapshot.branchChanged ? { branchChanged: snapshot.branchChanged } : {}) };
  }
  const notes = loadCheckpoints(meta.id);
  const plan = planRewind(notes, target.after, until);
  const unbacked = meta.cwd ? findUnbacked(events, notes, target.after, until, meta.cwd, normalize).unbacked : [];
  return { restore: plan.restore.map((note) => note.path), skipped: plan.skipped, unbacked, planKey: "", ...(snapshot?.sharedCwd ? { sharedCwd: true as const } : {}) };
}

/** 잠든 세션. 실행기를 깨우지 않고 기록과 파일만 되돌린다. */
export function rewindDisk(
  meta: SessionMeta,
  seq: number,
  normalize: Normalize,
  restoreFiles = true,
  snapshot?: SnapshotOutcome,
): RewindOutcome {
  if (!meta.cwd) throw new RewindError("missing");
  const events = store.readEventsSince(meta.id, 0);
  const ranges = parseHiddenRanges(meta.hiddenRanges);
  const target = rewindTarget(events, seq, ranges);
  let until = target.until;
  for (const event of events) if (event.seq > until) until = event.seq;
  const files = rewindFiles(meta.id, meta.cwd, events, target.after, until, restoreFiles, normalize, snapshot);
  const hiddenRanges = [...ranges, { after: target.after, until }];
  const reseedText = buildReseed(linesForReseed(events, hiddenRanges, normalize), files);
  // 고른 말 뒤의 완료 사건은 숨는다. 그대로 두면 화면이 그 말을 아직 진행 중인 턴으로 본다.
  // 숨김 범위 밖에 조용한 완료를 붙여, 새로고침 뒤에도 쉰 상태로 읽히게 한다.
  const idleSeq = until + 1;
  store.appendEvent(meta.id, { seq: idleSeq, ts: Date.now(), kind: "status", status: "completed" });
  store.saveMeta({ ...meta, resumeKey: undefined, hiddenRanges, reseedText, rewound: true });
  return {
    restored: files.restored,
    skipped: files.skipped,
    after: target.after,
    until,
    idleSeq,
  };
}

/**
 * 되돌려 숨긴 글을 검색 색인에서 지운다. 실패해도 되돌리기는 성공으로 둔다.
 * 숨김 범위가 메타에 있어 다음 부팅의 재생성이 다시 지운다.
 */
export async function forgetRewoundLetters(id: string, range: { after: number; until: number }): Promise<void> {
  try {
    await deleteLetterRanges(id, [range]);
  } catch (error) {
    void reportError(error, { component: "session", operation: "session.rewind.letters", session_id: id });
    console.error("[aether] 되돌린 글 색인 정리 실패:", error);
  }
}

const RESEED_FILE_NOTE: Record<FileRestore | "unspecified", string> = {
  none: "대화만 중간으로 되돌려졌다. 디스크의 파일 변경은 되돌리지 않고 그대로 두었다.",
  all: "이 대화는 중간으로 되돌려졌다. 그 뒤에 오간 말과 그때 바뀐 파일은 되돌렸다.",
  partial:
    "이 대화는 중간으로 되돌려졌다. 일부 파일 변경은 되돌리지 못해 디스크에 남아 있을 수 있다. 파일을 수정하기 전에 현재 내용을 다시 확인하라.",
  unchanged: "대화만 중간으로 되돌려졌다. 그 뒤에 오간 말은 취소됐다.",
  unspecified: "이 대화는 중간으로 되돌려졌다. 그 뒤에 오간 말은 취소됐다. 파일을 수정하기 전에 현재 내용을 다시 확인하라.",
};

export function buildReseed(
  lines: readonly { role: "user" | "assistant"; text: string }[],
  opts: number | { cap?: number; fileRestore?: FileRestore; ranCommand?: boolean; snapshot?: boolean } = {},
): string {
  const { cap = RESEED_CAP, fileRestore, ranCommand, snapshot } = typeof opts === "number" ? { cap: opts } : opts;
  // 첫 말을 되돌리면 남은 대화가 없다. 안내만 심으면 모델이 없는 대화를 찾는다.
  if (!lines.length) return "";
  // 셸 명령이 무엇을 바꿨는지는 기록에 없다. 다 되돌렸다고 읽히지 않게 덧붙인다.
  const commandNote = snapshot
    ? " 단, .gitignore 대상 파일, 커밋과 스테이징, 데이터베이스, 외부에 보낸 요청은 되돌리지 않았다."
    : ranCommand && (fileRestore === "all" || fileRestore === "unchanged") ? " 단, 그 사이 셸 명령이 바꾼 것은 디스크에 남아 있을 수 있다." : "";
  const header = `${RESEED_FILE_NOTE[fileRestore ?? "unspecified"]}${commandNote} 아래는 남겨 둔 대화다. 각 말의 이어지는 줄은 두 칸 들여 썼다. 이 내용만 이어서 답하라.`;
  const body = lines
    .map((line) => `${line.role === "user" ? "사용자" : "도우미"}: ${line.text.trim().replace(/\r?\n/g, "\n  ")}`)
    .filter((line) => !line.endsWith(":"))
    .join("\n\n");
  const room = cap - header.length - 2;
  if (body.length <= room) return `${header}\n\n${body}`.trim();
  const kept = body.slice(Math.max(0, body.length - Math.max(0, room - 40)));
  return `${header}\n\n(앞부분이 길어 잘랐다.)\n\n${kept}`.trim();
}

/** dir부터 위로 올라가며 since 뒤에 생긴 빈 폴더를 지운다. 작업 폴더 자체와 원래 있던 폴더는 남긴다. */
function pruneNewEmptyDirs(base: string, dir: string, since: number): void {
  try {
    for (let d = dir; d.startsWith(base + path.sep) && fs.statSync(d).birthtimeMs >= since; d = path.dirname(d)) fs.rmdirSync(d);
  } catch { /* 비어 있지 않거나 이미 없다 */ }
}

export function applyRestore(
  cwd: string,
  notes: readonly CheckpointNote[],
): { restored: string[]; failed: { path: string; reason: SkipReason }[] } {
  // 맥의 /var 처럼 폴더 자체가 심볼릭 링크면, 파일만 실제 경로로 풀었을 때 경계 검사가 실패한다.
  let base = cwd;
  try {
    base = fs.realpathSync.native(cwd);
  } catch (error) {
    if (!isManagedWorkspacePath(cwd) && ((error as NodeJS.ErrnoException)?.code === "EACCES" || (error as NodeJS.ErrnoException)?.code === "EPERM")) classifyError(error as Error, "user_action");
    failures.file(error, { component: "session", operation: "session.workspace.realpath", severity: "warning" }, cwd);
    // 폴더가 없으면 아무것도 쓰지 않는다. 쓰면 버린 작업 복사본 자리에 일반 폴더가 다시 생긴다.
    return {
      restored: [],
      failed: notes.map((note) => ({ path: note.path, reason: note.ok ? "outside" : (note.skip ?? "unknown") })),
    };
  }
  try {
    resolveWorkFolder(base); // 보호 폴더이거나 폴더가 아니면 아무것도 쓰지 않는다
  } catch {
    return { restored: [], failed: notes.map((note) => ({ path: note.path, reason: note.ok ? "secret" : (note.skip ?? "unknown") })) };
  }
  const restored: string[] = [];
  const failed: { path: string; reason: SkipReason }[] = [];
  for (const note of notes) {
    if (!note.ok) {
      failed.push({ path: note.path, reason: note.skip ?? "unknown" });
      continue;
    }
    try {
      const target = guardedTarget(base, note.path);
      if ("skip" in target) {
        failed.push({ path: note.path, reason: target.skip });
        continue;
      }
      const { real, isNew } = target;
      const existing = fs.lstatSync(real, { throwIfNoEntry: false });
      if (existing && !existing.isFile()) {
        failed.push({ path: note.path, reason: "outside" });
        continue;
      }
      if (note.isCreate || (note.before == null && !note.data)) {
        if (!isNew && existing) fs.unlinkSync(real);
        if (note.pruneSince !== undefined) pruneNewEmptyDirs(base, path.dirname(real), note.pruneSince);
      } else {
        fs.mkdirSync(path.dirname(real), { recursive: true });
        const mode = typeof note.mode === "number" ? note.mode & 0o777 : 0o600;
        // 같은 폴더의 임시 파일에 쓴 뒤 이름을 바꿔, 쓰는 도중 끊겨도 원본이 반쯤 덮이지 않게 한다.
        const tmp = path.join(path.dirname(real), `.aether-restore-${randomUUID()}.tmp`);
        const fd = fs.openSync(tmp, "wx", mode);
        try {
          fs.writeFileSync(fd, note.data ?? note.before ?? "");
          fs.fchmodSync(fd, mode);
        } finally {
          fs.closeSync(fd);
        }
        try {
          fs.renameSync(tmp, real);
        } catch (error) {
          fs.rmSync(tmp, { force: true });
          throw error;
        }
      }
      failures.clear(`restore:${cwd}:${note.path}`);
      restored.push(note.path);
    } catch (error) {
      failures.report(error, { component: "session", operation: "session.checkpoint.restore", severity: "warning" }, `restore:${cwd}:${note.path}`);
      failed.push({ path: note.path, reason: "outside" });
    }
  }
  return { restored, failed };
}

function checkpointsFile(id: string): string {
  return path.join(config.dataDir, id, "checkpoints.json");
}

function isNote(value: unknown): value is CheckpointNote {
  if (!value || typeof value !== "object") return false;
  const note = value as CheckpointNote;
  return typeof note.seq === "number" && typeof note.path === "string" && typeof note.ok === "boolean" && typeof note.isCreate === "boolean";
}

export function loadCheckpoints(id: string): CheckpointNote[] {
  try {
    const parsed = JSON.parse(fs.readFileSync(checkpointsFile(id), "utf8")) as { notes?: unknown };
    if (!parsed || !Array.isArray(parsed.notes)) {
      failures.file(new Error("파일 복원 기록 형식 손상"), { component: "session", operation: "session.checkpoints.read", session_id: id }, checkpointsFile(id));
      return [];
    }
    failures.recoveredFile(checkpointsFile(id));
    // 옛 기록은 Edit 조각과 전체 내용을 구별할 수 없어, 파일을 덮지 않고 건너뛴다.
    return parsed.notes.filter(isNote).map((note) =>
      note.ok && !note.isCreate && typeof note.before === "string" && !note.wholeFile
        ? { ...note, before: null, ok: false, skip: "unknown" as const }
        : note,
    );
  } catch (error) {
    failures.file(error, { component: "session", operation: "session.checkpoints.read", session_id: id }, checkpointsFile(id));
    return [];
  }
}

export function appendCheckpoint(id: string, note: CheckpointNote): void {
  const notes = loadCheckpoints(id);
  notes.push(note);
  const file = checkpointsFile(id);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${randomUUID()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({ notes }), { mode: 0o600 });
  fs.renameSync(tmp, file);
}
