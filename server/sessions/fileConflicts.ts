/**
 * 다중 세션 동시 파일 수정 충돌 감지기.
 *
 * 같은 작업 폴더(cwd) 안에서 둘 이상의 활성 세션이 같은 파일을 수정했을 때 중립 변경 파일 목록만으로
 * 충돌 후보를 뽑는다. 격리 복사본 세션은 cwd가 서로 다르므로 원본 폴더 세션과 잘못 겹치지 않는다.
 */
import path from "node:path";
import type { FileConflict, FileConflictSession } from "../../shared/brain";

export type SessionFileRecord = {
  id: string;
  title: string;
  provider: string;
  cwd: string;
  attention?: string;
  lastActivityAt: number;
  changedFiles: readonly { path: string; seq: number }[];
};

function normDir(dir: string): string {
  return path.resolve(dir).replace(/[\\/]+$/, "");
}

function relOrAbs(cwd: string, filePath: string): { key: string; display: string } {
  const abs = path.isAbsolute(filePath) ? path.resolve(filePath) : path.resolve(cwd, filePath);
  const rel = path.relative(cwd, abs);
  const inside = rel && !rel.startsWith("..") && !path.isAbsolute(rel);
  const display = inside ? rel.split(path.sep).join("/") : abs;
  return { key: `${normDir(cwd)}\0${abs}`, display };
}

/**
 * 같은 작업 폴더(cwd)에서 2개 이상 세션이 함께 고친 파일 목록을 최신 활동 순으로 돌려준다.
 */
export function detectFileConflicts(records: readonly SessionFileRecord[]): FileConflict[] {
  const byKey = new Map<string, { cwd: string; path: string; sessions: Map<string, FileConflictSession> }>();
  for (const rec of records) {
    if (!rec.cwd || !rec.changedFiles.length) continue;
    const base = normDir(rec.cwd);
    for (const f of rec.changedFiles) {
      if (!f.path?.trim()) continue;
      const { key, display } = relOrAbs(base, f.path.trim());
      let bucket = byKey.get(key);
      if (!bucket) {
        bucket = { cwd: base, path: display, sessions: new Map() };
        byKey.set(key, bucket);
      }
      const prev = bucket.sessions.get(rec.id);
      if (!prev || f.seq > prev.seq) {
        bucket.sessions.set(rec.id, {
          id: rec.id,
          title: rec.title,
          provider: rec.provider,
          ...(rec.attention ? { attention: rec.attention } : {}),
          seq: f.seq,
          lastActivityAt: rec.lastActivityAt,
        });
      }
    }
  }
  const out: FileConflict[] = [];
  for (const bucket of byKey.values()) {
    if (bucket.sessions.size < 2) continue;
    const sessions = [...bucket.sessions.values()].sort((a, b) => b.lastActivityAt - a.lastActivityAt);
    out.push({ path: bucket.path, cwd: bucket.cwd, sessions });
  }
  return out.sort((a, b) => (b.sessions[0]?.lastActivityAt ?? 0) - (a.sessions[0]?.lastActivityAt ?? 0));
}
