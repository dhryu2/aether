/**
 * 작업 복사본 간 충돌 예보. 같은 원 폴더에서 갈라진 복사본들이 같은 파일을 고쳤으면 반영 전에 알린다.
 *
 * 읽기만 한다. git 실행과 가상 합치기는 isolatedWorkspace가 맡는다.
 */
import path from "node:path";
import type { WorktreeConflict } from "../../shared/brain";
import { FailureTracker } from "../providers/failureTracking";
import { copiesConflictOn, workspaceCopyChanges, type CopyChanges } from "./isolatedWorkspace";

const failures = new FailureTracker();

export type SessionCopyRecord = {
  id: string;
  title: string;
  provider: string;
  cwd: string;
  workspaceSource: string;
  attention?: string;
  lastActivityAt: number;
};

const BUSY = new Set(["running", "waiting", "background"]);

function report(error: unknown, key: string): void {
  failures.report(error, { component: "session", operation: "session.workspace.inspect", severity: "warning" }, key);
}

let running: Promise<WorktreeConflict[]> | null = null;
let queued: Promise<WorktreeConflict[]> | null = null;

/** 한 번에 하나만 계산한다. 도는 동안 온 요청들은 끝난 뒤의 새 계산 하나를 함께 받는다(도는 계산은 방금 바뀐 파일을 못 봤을 수 있다). */
export function sharedWorktreeConflicts(copies: () => readonly SessionCopyRecord[]): Promise<WorktreeConflict[]> {
  if (!running) return (running = detectWorktreeConflicts(copies()).finally(() => (running = null)));
  return (queued ??= running.catch(() => {}).then(() => {
    queued = null;
    return sharedWorktreeConflicts(copies);
  }));
}

// shortcut: 가상 합치기는 한 번에 5초까지만 한다. 넘으면 남은 파일은 충돌 여부를 모른 채 「같은 파일을 고쳤다」로만 알린다. 자주 넘으면 git 실행을 묶는다.
const MERGE_BUDGET_MS = 5_000;

export async function detectWorktreeConflicts(copies: readonly SessionCopyRecord[], mergeBudgetMs = MERGE_BUDGET_MS): Promise<WorktreeConflict[]> {
  // shortcut: 한 복사본 폴더를 여러 세션이 함께 쓰면 앞에 온(가장 최근) 세션만 대표로 둔다. 모두에게 알려야 하면 폴더별 세션 목록을 싣는다.
  const groups = new Map<string, Map<string, SessionCopyRecord>>();
  for (const rec of copies) {
    const source = path.resolve(rec.workspaceSource);
    let group = groups.get(source);
    if (!group) groups.set(source, (group = new Map()));
    if (!group.has(path.resolve(rec.cwd))) group.set(path.resolve(rec.cwd), rec);
  }
  const out: WorktreeConflict[] = [];
  let left = mergeBudgetMs;
  for (const group of groups.values()) {
    if (group.size < 2) continue;
    const read: { rec: SessionCopyRecord; changes: CopyChanges }[] = [];
    for (const rec of group.values()) {
      try {
        read.push({ rec, changes: await workspaceCopyChanges(rec.cwd, rec.workspaceSource) });
        failures.clear(`copy:${rec.cwd}`);
      } catch (error) {
        report(error, `copy:${rec.cwd}`); // 지워진 복사본 하나가 나머지를 막지 않는다
      }
    }
    const byPath = new Map<string, typeof read>();
    for (const copy of read) {
      for (const rel of copy.changes.files.keys()) byPath.set(rel, [...(byPath.get(rel) ?? []), copy]);
    }
    for (const [rel, touched] of byPath) {
      if (touched.length < 2) continue;
      const workspaceSource = touched[0].rec.workspaceSource;
      let conflict = false;
      const startedAt = Date.now();
      for (let i = 0; i < touched.length && !conflict && left > 0; i++) {
        for (let j = i + 1; j < touched.length && !conflict; j++) {
          try {
            conflict = await copiesConflictOn(touched[i].changes, touched[j].changes, rel);
            failures.clear(`merge:${workspaceSource}`);
          } catch (error) {
            report(error, `merge:${workspaceSource}`);
            conflict = true; // 모르면 알리는 쪽
          }
        }
      }
      left -= Date.now() - startedAt;
      // 먼저 반영할 쪽: 일하는 중이 아닌 세션, 반영할 파일이 적은 쪽, 마지막 활동이 이른 쪽.
      const busy = (r: SessionCopyRecord) => Number(BUSY.has(r.attention ?? "idle"));
      const [first] = [...touched].sort((a, b) =>
        busy(a.rec) - busy(b.rec) || a.changes.files.size - b.changes.files.size || a.rec.lastActivityAt - b.rec.lastActivityAt || a.rec.id.localeCompare(b.rec.id));
      out.push({
        path: rel,
        workspaceSource,
        conflict,
        sessions: touched
          .map(({ rec, changes }) => ({
            id: rec.id,
            title: rec.title,
            provider: rec.provider,
            ...(rec.attention ? { attention: rec.attention } : {}),
            seq: changes.files.get(rel)!.mtime,
            lastActivityAt: rec.lastActivityAt,
          }))
          .sort((a, b) => b.lastActivityAt - a.lastActivityAt),
        suggestedFirstSessionId: first.rec.id,
      });
    }
  }
  return out.sort((a, b) => Number(b.conflict) - Number(a.conflict) || b.sessions[0].lastActivityAt - a.sessions[0].lastActivityAt);
}
