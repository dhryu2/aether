/**
 * 작업 폴더 파일 라우트(인증 게이트 뒤, 읽기 전용).
 *   [폴더 기준 — 세션 없이도 동작]
 *   GET /api/files/folder?path=                  작업 폴더의 파일 목록(상대 경로)
 *   GET /api/files/folder/content?path=&file=    파일 하나의 내용(앞부분 상한까지)
 *   GET /api/files/folder/tree?path=&dir=        폴더 하나의 바로 아래 항목만(지연 로드 폴더 트리)
 *
 *   [세션 기준 — 기존 호환]
 *   GET /api/files/:id                 작업 폴더의 파일 목록(상대 경로)
 *   GET /api/files/:id/content?path=   파일 하나의 내용(앞부분 상한까지)
 *   GET /api/files/:id/tree?dir=       폴더 하나의 바로 아래 항목만(지연 로드 폴더 트리)
 * 기준 폴더는 요청 폴더 또는 세션 목록의 cwd다(격리 복사본을 쓰는 세션은 그 복사본). 경로는 폴더 밖·비밀 파일을 모두 거른다.
 */
import fs from "node:fs";
import path from "node:path";
import { Router, type Request, type Response } from "express";
import type { WorkspaceFileResponse, WorkspaceFilesResponse } from "../../shared/http";
import type { ProjectTreeEntry, ProjectTreeResponse } from "../../shared/project";
import { st } from "../i18n";
import { reportResponseError, rejectRequest } from "../observability/http";
import { folderFileListAsync } from "../sessions/isolatedWorkspace";
import { readBefore } from "../sessions/mutationPreview";
import {
  folderReasonOf,
  isSensitiveEntry,
  isSensitiveRealSync,
  resolveFileUnderCwd,
  resolveWorkFolderAsync,
  sensitiveIdsAsync,
  sensitiveIdsSync,
  type FolderReason,
} from "../sessions/safePath";
import { isSecretPath } from "../sessions/secretPaths";
import { isHomeFolder } from "../sessions/projectGit";
import { sessionManager } from "../sessions/SessionManager";
import { canonPath, isSecretTarget } from "../sessions/workspaceFiles";
import { isHiddenName } from "./fsPlaces";

export const filesRouter = Router();

const SESSION_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_FILES = 20000;
const MAX_DIRS = 2000;
const MAX_PATH_LEN = 4096;
export const MAX_TREE_ENTRIES = 500;
const SKIP = new Set([".env", ".git", "node_modules"]); // routes/fs.ts의 DENY와 같은 집합
const FOLDER_STATUS: Record<FolderReason, number> = { invalid: 400, not_directory: 400, denied: 403, not_found: 404 };

/** git 저장소가 아닌 폴더를 너비 우선으로 훑는다. 숨은 이름·SKIP·링크는 건너뛰고, 폴더는 MAX_DIRS개까지만 연다. */
export async function walkFiles(root: string, max: number): Promise<{ files: string[]; truncated: boolean }> {
  const files: string[] = [];
  const queue = [""];
  const sensitiveIds = await sensitiveIdsAsync();
  const realRoot = canonPath(root); // 경로 표기(대소문자·링크)가 달라도 보호 폴더를 알아보도록 실제 경로 기준으로 본다
  if (isSensitiveRealSync(realRoot, sensitiveIds)) return { files, truncated: false };
  let opened = 0;
  let truncated = false;
  while (queue.length) {
    if (opened >= MAX_DIRS) { truncated = true; break; }
    const dir = queue.shift() as string;
    opened++;
    let entries: fs.Dirent[];
    try {
      entries = await fs.promises.readdir(path.join(root, dir), { withFileTypes: true });
    } catch {
      continue; // 읽을 수 없는 폴더는 목록에서 빠질 뿐이다
    }
    for (const e of entries) {
      if (isHiddenName(e.name) || SKIP.has(e.name.toLowerCase()) || e.isSymbolicLink()) continue;
      const rel = dir ? `${dir}/${e.name}` : e.name;
      if (await isSensitiveEntry(path.join(realRoot, rel), e.name, sensitiveIds)) continue; // 홈의 보호 폴더는 열지 않는다(맥 권한 창도 띄우지 않는다)
      if (e.isDirectory()) queue.push(rel);
      else if (e.isFile()) {
        if (files.length >= max) return { files, truncated: true };
        files.push(rel);
      }
    }
  }
  return { files, truncated };
}

function sessionCwd(req: Request, res: Response): string | null {
  const id = String(req.params.id);
  const item = SESSION_ID_RE.test(id) ? sessionManager.list().find((s) => s.id === id) : undefined;
  if (!item) {
    rejectRequest(res, 404, { error: st("routes.common.sessionNotFound") });
    return null;
  }
  return item.cwd;
}

async function queryFolderCwd(req: Request, res: Response): Promise<string | null> {
  const raw = req.query.path;
  if (typeof raw !== "string" || !raw.trim() || raw.length > MAX_PATH_LEN) {
    rejectRequest(res, 400, { error: st("routes.files.pathInvalid") });
    return null;
  }
  try {
    return await resolveWorkFolderAsync(raw);
  } catch (error) {
    const reason = folderReasonOf(error);
    if (reason) rejectRequest(res, FOLDER_STATUS[reason], { error: (error as Error).message });
    else {
      void reportResponseError(res, error, { component: "routes", operation: "files.folder.resolve" });
      res.status(500).json({ error: st("routes.files.readFailed") });
    }
    return null;
  }
}

async function sendFileList(res: Response, cwd: string, sessionId?: string) {
  try {
    const listed = await folderFileListAsync(cwd);
    const found = listed ? { files: listed, truncated: false } : await walkFiles(cwd, MAX_FILES + 1);
    const depth = (f: string) => f.split("/").length;
    const sorted = found.files
      .filter((f) => !isSecretPath(f))
      .sort((a, b) => depth(a) - depth(b) || (a < b ? -1 : a > b ? 1 : 0));
    const body: WorkspaceFilesResponse = { files: sorted.slice(0, MAX_FILES), truncated: found.truncated || sorted.length > MAX_FILES };
    res.json(body);
  } catch (error) {
    void reportResponseError(res, error, { component: "routes", operation: "files.list", ...(sessionId ? { session_id: sessionId } : {}) });
    res.status(500).json({ error: st("routes.files.readFailed") });
  }
}

function sendFileContent(res: Response, cwd: string, want: unknown, sessionId?: string) {
  if (typeof want !== "string" || !want) return rejectRequest(res, 400, { error: st("routes.files.pathInvalid") });
  const redacted = () => {
    const body: WorkspaceFileResponse = { path: want, redacted: true };
    res.json(body);
  };
  try {
    if (isSecretTarget(cwd, want)) return redacted();
    let resolved: ReturnType<typeof resolveFileUnderCwd>;
    try {
      resolved = resolveFileUnderCwd(fs.realpathSync(cwd), want);
    } catch {
      return rejectRequest(res, 400, { error: st("routes.files.pathInvalid") }); // 폴더 밖·끊긴 링크·접근 불가
    }
    if (resolved.isNew) return rejectRequest(res, 404, { error: st("routes.files.notFound") });
    if (fs.statSync(resolved.real).isDirectory()) return rejectRequest(res, 400, { error: st("routes.files.notFile") });
    // 링크를 푼 실제 경로로 한 번 더 본다. 작업 폴더가 홈이면 폴더 고르기가 막는 보호 폴더(~/Library 등)도 가린다.
    if (isSecretTarget(cwd, resolved.real) || isSensitiveRealSync(resolved.real, sensitiveIdsSync())) return redacted();
    const r = readBefore(resolved.real);
    const body: WorkspaceFileResponse = r.binary
      ? { path: want, binary: true, totalBytes: r.totalBytes }
      : { path: want, text: r.before ?? "", truncated: r.truncated, totalBytes: r.totalBytes };
    res.json(body);
  } catch (error) {
    void reportResponseError(res, error, { component: "routes", operation: "files.content", ...(sessionId ? { session_id: sessionId } : {}) });
    res.status(500).json({ error: st("routes.files.readFailed") });
  }
}

async function sendFileTree(res: Response, cwd: string, dirQ: unknown, sessionId?: string) {
  if (dirQ !== undefined && typeof dirQ !== "string") return rejectRequest(res, 400, { error: st("routes.files.pathInvalid") });
  const dir = (dirQ ?? "").replace(/^[\\/]+|[\\/]+$/g, "");
  try {
    const root = fs.realpathSync.native(cwd);
    let target = root;
    if (dir) {
      if (isSecretTarget(cwd, dir) || dir.split(/[\\/]/).some((seg) => SKIP.has(seg.toLowerCase()))) return rejectRequest(res, 400, { error: st("routes.files.pathInvalid") });
      try {
        target = resolveFileUnderCwd(root, dir).real;
      } catch {
        return rejectRequest(res, 400, { error: st("routes.files.pathInvalid") }); // 폴더 밖·끊긴 링크·접근 불가
      }
      let isDir = false;
      try { isDir = fs.statSync(target).isDirectory(); } catch { return rejectRequest(res, 404, { error: st("routes.files.notFound") }); }
      if (!isDir) return rejectRequest(res, 400, { error: st("routes.files.notDir") });
    }
    const sensitiveIds = await sensitiveIdsAsync();
    if (isSecretTarget(cwd, target) || isSensitiveRealSync(target, sensitiveIds)) return rejectRequest(res, 400, { error: st("routes.files.pathInvalid") });
    const hideDots = isHomeFolder(cwd);
    const dirents = await fs.promises.readdir(target, { withFileTypes: true });
    const kept: ProjectTreeEntry[] = [];
    for (const e of dirents) {
      if (e.isSymbolicLink() || SKIP.has(e.name.toLowerCase()) || (hideDots && isHiddenName(e.name))) continue;
      const rel = dir ? `${dir}/${e.name}` : e.name;
      if (isSecretPath(rel) || isSecretTarget(cwd, rel) || (await isSensitiveEntry(path.join(target, e.name), e.name, sensitiveIds))) continue;
      if (e.isDirectory()) kept.push({ name: e.name, path: rel, kind: "dir" });
      else if (e.isFile()) kept.push({ name: e.name, path: rel, kind: "file" });
    }
    kept.sort((a, b) => (a.kind === b.kind ? 0 : a.kind === "dir" ? -1 : 1) || a.name.localeCompare(b.name, undefined, { sensitivity: "base" }) || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    const entries = kept.slice(0, MAX_TREE_ENTRIES);
    await Promise.all(entries.map(async (e) => {
      if (e.kind !== "file") return;
      try { e.size = (await fs.promises.stat(path.join(target, e.name))).size; } catch { /* 크기는 없어도 된다 */ }
    }));
    const body: ProjectTreeResponse = { dir, entries, truncated: kept.length > MAX_TREE_ENTRIES };
    res.json(body);
  } catch (error) {
    void reportResponseError(res, error, { component: "routes", operation: "files.tree", ...(sessionId ? { session_id: sessionId } : {}) });
    res.status(500).json({ error: st("routes.files.readFailed") });
  }
}

// ── 폴더 기준 파일 API (세션 없이도 동작) ──
filesRouter.get("/folder", async (req: Request, res: Response) => {
  const cwd = await queryFolderCwd(req, res);
  if (cwd === null) return;
  await sendFileList(res, cwd);
});

filesRouter.get("/folder/content", async (req: Request, res: Response) => {
  const cwd = await queryFolderCwd(req, res);
  if (cwd === null) return;
  sendFileContent(res, cwd, req.query.file);
});

filesRouter.get("/folder/tree", async (req: Request, res: Response) => {
  const cwd = await queryFolderCwd(req, res);
  if (cwd === null) return;
  await sendFileTree(res, cwd, req.query.dir);
});

// ── 세션 기준 파일 API (기존 호환 유지) ──
filesRouter.get("/:id", async (req: Request, res: Response) => {
  const cwd = sessionCwd(req, res);
  if (cwd === null) return;
  await sendFileList(res, cwd, String(req.params.id));
});

filesRouter.get("/:id/content", (req: Request, res: Response) => {
  const cwd = sessionCwd(req, res);
  if (cwd === null) return;
  sendFileContent(res, cwd, req.query.path, String(req.params.id));
});

/**
 * 폴더 하나의 바로 아래 항목만 돌려준다(폴더 먼저, 이름 오름차순). 하위 폴더는 화면이 열 때 다시 부른다.
 * 숨김(점) 이름은 작업 폴더가 홈일 때만 가린다. 일반 저장소의 .gitignore 같은 설정 파일은 보여 준다.
 * .git·node_modules·비밀 파일·보호 폴더·심볼릭 링크는 어느 경우에나 뺀다.
 */
filesRouter.get("/:id/tree", async (req: Request, res: Response) => {
  const cwd = sessionCwd(req, res);
  if (cwd === null) return;
  await sendFileTree(res, cwd, req.query.dir, String(req.params.id));
});
