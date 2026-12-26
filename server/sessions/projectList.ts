/**
 * 프로젝트 목록 수집과 요약.
 * 보관되지 않은 세션의 작업 폴더와 사용자가 직접 고정한 폴더를 합쳐,
 * 각 폴더의 Git 브랜치·변경 파일 수·남은 할 일 수·최근 활동 시각을 계산한다.
 */
import fs from "node:fs";
import path from "node:path";
import type { ProjectListItem } from "../../shared/project";
import { isHomeFolder, readProjectGitStatus } from "./projectGit";
import { readProjectNotes } from "./projectNotes";
import { readPinnedProjects } from "./projectPins";
import { sessionManager } from "./SessionManager";
import { canonPath } from "./workspaceFiles";

const GIT_CONCURRENCY = 4;
const MAX_PROJECTS = 100;

function folderLabel(folder: string): string {
  const base = path.basename(folder);
  return base || folder;
}

async function mapLimited<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    for (let i = next++; i < items.length; i = next++) out[i] = await fn(items[i]);
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

type Candidate = {
  path: string;
  pinned: boolean;
  lastActivityAt: number;
};

export async function listProjects(): Promise<ProjectListItem[]> {
  const byKey = new Map<string, Candidate>();

  const upsert = (rawPath: string | undefined, activityAt: number, pinned: boolean) => {
    const trimmed = (rawPath ?? "").trim();
    if (!trimmed) return;
    const normalized = trimmed === "/" ? "/" : trimmed.replace(/[\\/]+$/, "") || trimmed;
    const key = canonPath(normalized);
    const prev = byKey.get(key);
    if (!prev) {
      byKey.set(key, { path: normalized, pinned, lastActivityAt: activityAt });
    } else {
      prev.pinned = prev.pinned || pinned;
      if (activityAt > prev.lastActivityAt) prev.lastActivityAt = activityAt;
    }
  };

  for (const s of sessionManager.list()) {
    if (s.archivedAt) continue;
    const folder = s.workspaceSource || s.cwd;
    const ts = Math.max(s.lastActivityAt ?? 0, s.lastInputAt ?? 0, s.createdAt ?? 0);
    upsert(folder, ts, false);
  }

  for (const pin of readPinnedProjects()) {
    upsert(pin.path, pin.addedAt, true);
  }

  // 너무 많으면 고정한 폴더와 최근에 쓴 폴더부터 남긴다.
  const candidates = [...byKey.values()].sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.lastActivityAt - a.lastActivityAt).slice(0, MAX_PROJECTS);

  const items = await mapLimited(candidates, GIT_CONCURRENCY, async (cand): Promise<ProjectListItem> => {
    const notes = readProjectNotes(cand.path);
    const openTodoCount = notes.todos.filter((t) => !t.done).length;
    const hasNotes = notes.markdown.trim().length > 0;
    const lastActivityAt = Math.max(cand.lastActivityAt, notes.updatedAt ?? 0);
    const home = isHomeFolder(cand.path);

    let isGit = false;
    let branch: string | undefined;
    let changedCount = 0;

    // 폴더가 실제로 존재하고 홈 폴더가 아닐 때만 Git 상태를 읽는다.
    let exists = false;
    try {
      exists = fs.statSync(cand.path).isDirectory();
    } catch {
      exists = false;
    }
    if (exists && !home) {
      try {
        const git = await readProjectGitStatus(cand.path);
        isGit = git.isGit;
        branch = git.branch;
        if (git.isGit) {
          changedCount = git.staged.length + git.unstaged.length + git.untracked.length;
        }
      } catch {
        // 읽기 실패한 프로젝트 하나가 전체 목록을 막지 않게 한다.
      }
    }

    return {
      path: cand.path,
      name: folderLabel(cand.path),
      pinned: cand.pinned,
      isGit,
      isHome: home,
      ...(branch ? { branch } : {}),
      changedCount,
      openTodoCount,
      hasNotes,
      lastActivityAt,
    };
  });

  items.sort((a, b) => {
    if (b.lastActivityAt !== a.lastActivityAt) return b.lastActivityAt - a.lastActivityAt;
    return a.name.localeCompare(b.name, undefined, { sensitivity: "base" });
  });

  return items;
}
