/**
 * 프로젝트 패널 라우트(인증 게이트 뒤).
 *   GET  /api/project/:id/changes                 Git 상태(스테이징·변경·새 파일·최근 커밋)와 이 세션이 고친 파일
 *   GET  /api/project/:id/diff?path=&staged=0|1   파일 하나의 diff(Git → 없으면 세션 기록 → 없으면 none)
 *   POST /api/project/:id/git/stage    { paths? | all? }
 *   POST /api/project/:id/git/unstage  { paths? | all? }
 *   POST /api/project/:id/git/discard  { path, untracked? }
 *   POST /api/project/:id/git/commit   { message }   → { ok, commitHash }
 *   GET/PUT /api/project/:id/notes     { markdown, todos } 프로젝트 메모. 데이터 폴더에만 저장한다
 *   GET/PUT /api/project/:id/commands  저장한 명령 + package.json·Makefile에서 찾은 후보 + 실행 중인 명령
 *   POST/DELETE /api/project/:id/commands/run  { command } 실행(최대 60초) / 실행 중인 명령 중단
 * 경로는 모두 세션 작업 폴더 기준이고, 폴더 밖이면 400이다. push는 없다.
 */
import path from "node:path";
import { Router, type Request, type Response } from "express";
import type { MutationPreview } from "../../shared/http";
import type { ProjectCommandsResponse, ProjectChangesResponse, ProjectFileDiffResponse, ProjectGitActionResponse } from "../../shared/project";
import { requireReauth, requireRemoteAllowed } from "../auth/reauth";
import { st } from "../i18n";
import { reportResponseError, rejectRequest } from "../observability/http";
import { commitProjectChanges, discardProjectPath, isHomeFolder, ProjectGitError, readProjectGitDiff, readProjectGitStatus, stageProjectPaths, unstageProjectPaths } from "../sessions/projectGit";
import { parseNotesBody, readProjectNotes, writeProjectNotes } from "../sessions/projectNotes";
import { detectSuggestedCommands, parseCommandsBody, projectCommandRunner, readSavedCommands, writeSavedCommands } from "../sessions/projectCommands";
import { sessionManager } from "../sessions/SessionManager";
import { fileEditPreview } from "../sessions/fileEdits";
import { canonPath, isSecretTarget } from "../sessions/workspaceFiles";
import { isSensitiveRealSync, sensitiveIdsSync } from "../sessions/safePath";
import type { FileEdit } from "../sessions/codec/types";
import { isGitRepoAsync } from "../sessions/isolatedWorkspace";
import { compute, readRange } from "./review";
import { lastSeqFromDisk } from "../sessions/persistence";

export const projectRouter = Router();

const SESSION_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_PATHS = 200;
const MAX_PATH_LEN = 4096;
const MAX_MESSAGE_LEN = 10_000;

type Item = ReturnType<typeof sessionManager.list>[number];

/** 세션 검증 뒤 일을 돌린다. 이름 붙은 Git 오류는 그 상태 코드로, 나머지는 500으로 답한다. */
async function withSession(req: Request, res: Response, operation: string, run: (item: Item) => Promise<void>) {
  const id = String(req.params.id);
  if (!SESSION_ID_RE.test(id) || (!sessionManager.get(id) && !sessionManager.hasDiskSession(id))) {
    return void rejectRequest(res, 404, { error: st("routes.common.sessionNotFound") });
  }
  const item = sessionManager.list().find((s) => s.id === id);
  if (!item) return void rejectRequest(res, 404, { error: st("routes.common.sessionNotFound") });
  try {
    await run(item);
  } catch (error) {
    if (error instanceof ProjectGitError) return void rejectRequest(res, error.status, { error: st(error.key) });
    void reportResponseError(res, error, { component: "routes", operation, session_id: id });
    res.status(500).json({ error: st("routes.project.gitFailed") });
  }
}

/** 문자열 배열이고 개수·길이가 상한 안이면 그대로, 아니면 undefined. */
function stringList(v: unknown): string[] | undefined {
  if (!Array.isArray(v) || !v.length || v.length > MAX_PATHS) return undefined;
  return v.every((p) => typeof p === "string" && p.length > 0 && p.length <= MAX_PATH_LEN) ? (v as string[]) : undefined;
}

projectRouter.get("/:id/changes", (req, res) =>
  withSession(req, res, "project.changes", async (item) => {
    const git = await readProjectGitStatus(item.cwd);
    // 세션 기록은 읽기 실패가 Git 목록을 막지 않게 따로 다룬다.
    let sessionFiles: ProjectChangesResponse["sessionFiles"] = [];
    try {
      const cwdReal = canonPath(item.cwd);
      sessionFiles = compute(item.id, 0).summary.changedFiles.map((f) => {
        const abs = path.resolve(item.cwd, f.path);
        const rel = path.relative(cwdReal, canonPath(abs));
        return { path: rel && !rel.startsWith("..") && !path.isAbsolute(rel) ? rel.split(path.sep).join("/") : f.path, seq: f.seq };
      });
    } catch (error) {
      void reportResponseError(res, error, { component: "routes", operation: "project.changes.session", session_id: item.id });
    }
    const body: ProjectChangesResponse = {
      sessionId: item.id,
      cwd: item.cwd,
      projectName: path.basename(item.cwd) || item.cwd,
      isHome: isHomeFolder(item.cwd),
      ...git,
      sessionFiles,
    };
    res.json(body);
  }),
);

/** 세션 기록에서 이 파일의 수정 조각을 모아 미리보기로 만든다(실패한 도구 호출은 뺀다). 비밀 파일이면 가린다. */
function recordEdits(item: Item, want: string): MutationPreview[] {
  if (isSecretTarget(item.cwd, want) || isSensitiveRealSync(canonPath(path.resolve(item.cwd, want)), sensitiveIdsSync())) return [{ kind: "edit", path: want, redacted: true }];
  const { codec, raw } = readRange(item.id, 0, lastSeqFromDisk(item.id));
  const target = path.resolve(item.cwd, want);
  const byTool = new Map<string, FileEdit[]>();
  for (const ev of raw) {
    const group = new Map<string, FileEdit[]>();
    for (const e of codec.fileEdits(ev)) group.set(e.toolId, [...(group.get(e.toolId) ?? []), e]);
    for (const [toolId, edits] of group) byTool.set(toolId, edits);
  }
  const failed = new Map<string, boolean>();
  for (const e of raw.flatMap((ev) => codec.normalize(ev))) if (e.type === "tool_result") failed.set(e.toolId, e.isError === true);
  const mine = [...byTool.values()].flat().filter((e) => [e.path, e.movePath].some((p) => p && path.resolve(item.cwd, p) === target));
  if (mine.some((e) => [e.path, e.movePath].some((p) => p && isSecretTarget(item.cwd, p)))) return [{ kind: "edit", path: want, redacted: true }];
  return mine.filter((e) => failed.get(e.toolId) !== true).map((e) => fileEditPreview(e, want)).filter((p) => p.hunks?.length || p.truncated);
}

projectRouter.get("/:id/diff", (req, res) =>
  withSession(req, res, "project.diff", async (item) => {
    const want = req.query.path;
    if (typeof want !== "string" || !want || want.length > MAX_PATH_LEN) return void rejectRequest(res, 400, { error: st("routes.files.pathInvalid") });
    const staged = req.query.staged === "1";
    const done = (source: ProjectFileDiffResponse["source"], edits: MutationPreview[]) => {
      const body: ProjectFileDiffResponse = { path: want, source, ...(source === "git" ? { staged } : {}), edits };
      res.json(body);
    };
    if (await isGitRepoAsync(item.cwd)) {
      const g = await readProjectGitDiff(item.cwd, want, staged);
      if (g) return done("git", [g]);
    }
    const rec = recordEdits(item, want);
    return rec.length ? done("record", rec) : done("none", []);
  }),
);

type Mut = (cwd: string, body: Record<string, unknown>) => Promise<string | void>;

/** 변경 요청 공통: 본문 검증은 mut가 던지는 bodyInvalid로 거른다. */
function mutation(name: string, mut: Mut) {
  return (req: Request, res: Response) =>
    withSession(req, res, `project.${name}`, async (item) => {
      const body = req.body && typeof req.body === "object" ? (req.body as Record<string, unknown>) : {};
      const commitHash = await mut(item.cwd, body);
      const out: ProjectGitActionResponse = { ok: true, ...(commitHash ? { commitHash } : {}) };
      res.json(out);
    });
}

const selection = (b: Record<string, unknown>) => {
  if (b.all === true) return { all: true };
  const paths = stringList(b.paths);
  if (!paths) throw new ProjectGitError(400, "routes.project.bodyInvalid");
  return { paths };
};

projectRouter.post("/:id/git/stage", mutation("stage", (cwd, b) => stageProjectPaths(cwd, selection(b))));
projectRouter.post("/:id/git/unstage", mutation("unstage", (cwd, b) => unstageProjectPaths(cwd, selection(b))));
projectRouter.post("/:id/git/discard", mutation("discard", (cwd, b) => {
  if (typeof b.path !== "string" || !b.path || b.path.length > MAX_PATH_LEN || (b.untracked !== undefined && typeof b.untracked !== "boolean")) {
    throw new ProjectGitError(400, "routes.project.bodyInvalid");
  }
  return discardProjectPath(cwd, b.path, b.untracked === true);
}));
projectRouter.post("/:id/git/commit", mutation("commit", (cwd, b) => {
  if (typeof b.message !== "string" || b.message.length > MAX_MESSAGE_LEN) throw new ProjectGitError(400, "routes.project.bodyInvalid");
  return commitProjectChanges(cwd, b.message);
}));

/** 메모는 원본 폴더 기준이라 작업 복사본 세션도 원본과 같은 메모를 본다. */
const notesPath = (item: Item) => item.workspaceSource || item.cwd;

projectRouter.get("/:id/notes", (req, res) =>
  withSession(req, res, "project.notes.read", async (item) => {
    res.json(readProjectNotes(notesPath(item)));
  }),
);

projectRouter.put("/:id/notes", (req, res) =>
  withSession(req, res, "project.notes.write", async (item) => {
    res.json(writeProjectNotes(notesPath(item), parseNotesBody(req.body)));
  }),
);

/** 저장 위치는 메모와 같이 원본 폴더 기준이고, 후보 감지와 실행은 세션의 작업 폴더에서 한다. */
function commandsOf(item: Item): ProjectCommandsResponse {
  const { key, saved } = readSavedCommands(notesPath(item));
  const running = projectCommandRunner.runningOf(item.id);
  return { projectKey: key, saved, suggested: detectSuggestedCommands(item.cwd), ...(running ? { running } : {}) };
}

projectRouter.get("/:id/commands", (req, res) =>
  withSession(req, res, "project.commands.read", async (item) => {
    res.json(commandsOf(item));
  }),
);

projectRouter.put("/:id/commands", (req, res) =>
  withSession(req, res, "project.commands.write", async (item) => {
    writeSavedCommands(notesPath(item), parseCommandsBody(req.body));
    res.json(commandsOf(item));
  }),
);

projectRouter.post("/:id/commands/run", requireRemoteAllowed("remoteShellCommands"), requireReauth, (req, res) =>
  withSession(req, res, "project.commands.run", async (item) => {
    res.json(await projectCommandRunner.run(item.id, item.cwd, (req.body as { command?: unknown } | undefined)?.command));
  }),
);

projectRouter.delete("/:id/commands/run", (req, res) =>
  withSession(req, res, "project.commands.cancel", async (item) => {
    res.json({ ok: true, cancelled: projectCommandRunner.cancel(item.id) });
  }),
);
