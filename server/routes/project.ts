/**
 * 프로젝트 패널 라우트(인증 게이트 뒤).
 *   GET    /api/project/list                      프로젝트 목록(세션 폴더 + 고정 폴더)과 요약
 *   POST   /api/project/list                      { path } 프로젝트 폴더 고정 추가
 *   DELETE /api/project/list?path=                프로젝트 폴더 고정 해제
 *
 *   [폴더 기준 — 세션이 없어도 동작]
 *   GET  /api/project/folder/changes?path=&sessionId=
 *   GET  /api/project/folder/diff?path=&file=&staged=0|1&sessionId=
 *   POST /api/project/folder/git/stage            { path, paths? | all? }
 *   POST /api/project/folder/git/unstage          { path, paths? | all? }
 *   POST /api/project/folder/git/discard          { path, file, untracked? }
 *   POST /api/project/folder/git/commit           { path, message }
 *   (아래 세션 기준의 git/branches·checkout·push·pr·ci-failed-log와 worktree-setup도 같은 이름으로 있다. path를 함께 보낸다)
 *   GET/PUT /api/project/folder/notes             ?path= / { path, markdown, todos }
 *   GET/PUT /api/project/folder/commands          ?path=&sessionId= / { path, saved, sessionId? }
 *   POST/DELETE /api/project/folder/commands/run  { path, command, sessionId?, stream? } / ?path=&sessionId=
 *   GET  /api/project/folder/commands/stream      ?path=&sessionId=  실행 출력 SSE
 *
 *   [세션 기준 — 기존 데스크톱·호환 경로]
 *   GET  /api/project/:id/changes                 Git 상태(스테이징·변경·새 파일·최근 커밋)와 이 세션이 고친 파일
 *   GET  /api/project/:id/diff?path=&staged=0|1   파일 하나의 diff(Git → 없으면 세션 기록 → 없으면 none)
 *   POST /api/project/:id/git/stage    { paths? | all? }
 *   POST /api/project/:id/git/unstage  { paths? | all? }
 *   POST /api/project/:id/git/discard  { path, untracked? }
 *   POST /api/project/:id/git/commit   { message }   → { ok, commitHash }
 *   GET  /api/project/:id/git/branches            로컬 브랜치와 push할 곳
 *   POST /api/project/:id/git/checkout { branch, create? }  커밋 안 된 변경이 있으면 409
 *   POST /api/project/:id/git/push     { setUpstream?, branch? }  비밀번호 재확인. 강제 push는 없다
 *   GET  /api/project/:id/git/pr       현재 브랜치의 열린 PR(gh가 없으면 available: false)
 *   POST /api/project/:id/git/pr       { title, body, draft?, base? }  비밀번호 재확인
 *   POST /api/project/:id/git/ci-failed-log       가장 최근 실패한 CI 실행의 실패 로그 끝부분
 *   GET/PUT /api/project/:id/worktree-setup       작업 복사본 준비 설정(저장한 것과 저장소의 제안)
 *   GET/PUT /api/project/:id/notes     { markdown, todos } 프로젝트 메모. 데이터 폴더에만 저장한다
 *   GET/PUT /api/project/:id/commands  저장한 명령 + 프로젝트 설정 파일에서 찾은 후보 + 실행 중인 명령
 *   POST/DELETE /api/project/:id/commands/run  { command, stream? } 실행(최대 30분) / 실행 중인 명령 중단
 *     stream: true면 시작만 하고 202로 답한다. 아니면 끝날 때까지 기다려 결과를 답한다.
 *   GET  /api/project/:id/commands/stream  실행 출력 SSE(snapshot·chunk·done). 연결은 다음 실행까지 이어진다
 * 경로는 모두 작업 폴더 기준이고, 폴더 밖이면 400이다.
 */
import path from "node:path";
import { Router, type Request, type Response } from "express";
import type { MutationPreview } from "../../shared/http";
import type {
  ProjectCommandsResponse,
  ProjectCommandStreamEvent,
  ProjectChangesResponse,
  ProjectFileDiffResponse,
  ProjectGitActionResponse,
  ProjectListResponse,
  ProjectPrCreateResponse,
  ProjectPushResponse,
} from "../../shared/project";
import { registerLiveStream } from "../auth/liveStreams";
import { requireReauth, requireRemoteAllowed } from "../auth/reauth";
import { config } from "../config";
import { endIfRevoked } from "../middleware/auth";
import { st } from "../i18n";
import { reportResponseError, rejectRequest } from "../observability/http";
import { checkoutProjectBranch, commitProjectChanges, createProjectPr, discardProjectPath, isHomeFolder, listProjectBranches, ProjectGitError, pushProjectBranch, readFailedCiLog, readProjectGitDiff, readProjectGitStatus, readProjectPr, stageProjectPaths, unstageProjectPaths } from "../sessions/projectGit";
import { parseNotesBody, projectNotesKey, readProjectNotes, writeProjectNotes } from "../sessions/projectNotes";
import { parseWorktreeSetup, worktreeSetupResponse, writeWorktreeSetup } from "../sessions/worktreeConfig";
import { detectSuggestedCommands, parseCommandsBody, projectCommandRunner, readSavedCommands, writeSavedCommands } from "../sessions/projectCommands";
import { addPinnedProject, removePinnedProject } from "../sessions/projectPins";
import { listProjects } from "../sessions/projectList";
import { sessionManager } from "../sessions/SessionManager";
import { fileEditPreview } from "../sessions/fileEdits";
import { canonPath, isSecretTarget } from "../sessions/workspaceFiles";
import { folderReasonOf, isSensitiveRealSync, resolveWorkFolderAsync, sensitiveIdsSync, type FolderReason } from "../sessions/safePath";
import type { FileEdit } from "../sessions/codec/types";
import { isGitRepoAsync } from "../sessions/isolatedWorkspace";
import { compute, readRange } from "./review";
import { lastSeqFromDisk } from "../sessions/persistence";
import { SSE_HEADERS } from "./stream";

export const projectRouter = Router();

const SESSION_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_PATHS = 200;
const MAX_PATH_LEN = 4096;
const MAX_MESSAGE_LEN = 10_000;
const FOLDER_STATUS: Record<FolderReason, number> = { invalid: 400, not_directory: 400, denied: 403, not_found: 404 };

type Item = ReturnType<typeof sessionManager.list>[number];

type FolderCtx = {
  cwd: string;
  /** 메모와 저장된 명령은 원본 폴더 기준(격리 작업 복사본도 원본과 공유). */
  notesRoot: string;
  /** 명령 실행기 키(세션이 있으면 세션 id, 없으면 폴더 해시). */
  runKey: string;
  /** 선택적으로 연결된 세션(해당 폴더의 세션 기록 diff·변경 파일 표시에 사용). */
  item?: Item;
};

function handleProjectError(res: Response, error: unknown, operation: string, sessionId?: string) {
  // SSE 머리글을 이미 보낸 뒤에는 상태 코드나 JSON을 쓸 수 없다.
  if (res.headersSent) {
    void reportResponseError(res, error, { component: "routes", operation, ...(sessionId ? { session_id: sessionId } : {}) });
    return void res.end();
  }
  if (error instanceof ProjectGitError) return void rejectRequest(res, error.status, { error: st(error.key) });
  const reason = folderReasonOf(error);
  if (reason) return void rejectRequest(res, FOLDER_STATUS[reason], { error: (error as Error).message });
  void reportResponseError(res, error, { component: "routes", operation, ...(sessionId ? { session_id: sessionId } : {}) });
  res.status(500).json({ error: st("routes.project.gitFailed") });
}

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
    handleProjectError(res, error, operation, id);
  }
}

/**
 * 폴더 경로 검증 뒤 일을 돌린다.
 * 허용 루트·보호 폴더·디렉터리 검사를 모두 `resolveWorkFolderAsync`에 맡긴다.
 */
async function withFolder(req: Request, res: Response, operation: string, run: (ctx: FolderCtx) => Promise<void>) {
  const body = req.body && typeof req.body === "object" ? (req.body as Record<string, unknown>) : undefined;
  const rawPath = typeof req.query.path === "string" ? req.query.path : typeof body?.path === "string" ? body.path : "";
  if (!rawPath.trim() || rawPath.length > MAX_PATH_LEN) {
    return void rejectRequest(res, 400, { error: st("routes.files.pathInvalid") });
  }
  const rawSid = typeof req.query.sessionId === "string" ? req.query.sessionId : typeof body?.sessionId === "string" ? body.sessionId : "";
  try {
    const cwd = await resolveWorkFolderAsync(rawPath);
    const cwdCanon = canonPath(cwd);
    const allSessions = sessionManager.list();
    let item: Item | undefined;
    if (rawSid && SESSION_ID_RE.test(rawSid)) {
      const found = allSessions.find((s) => s.id === rawSid);
      if (found && canonPath(found.cwd) === cwdCanon) item = found;
    }
    // 격리 작업 복사본 폴더를 세션 id 없이 직접 열어도 원본 폴더와 메모·저장 명령을 공유한다.
    const matchedCopy = item ?? allSessions.find((s) => s.workspaceSource && canonPath(s.cwd) === cwdCanon);
    const notesRoot = matchedCopy?.workspaceSource || cwd;
    const runKey = item ? item.id : `folder:${projectNotesKey(cwd)}`;
    await run({ cwd, notesRoot, runKey, item });
  } catch (error) {
    handleProjectError(res, error, operation, rawSid || undefined);
  }
}

/** 문자열 배열이고 개수·길이가 상한 안이면 그대로, 아니면 undefined. */
function stringList(v: unknown): string[] | undefined {
  if (!Array.isArray(v) || !v.length || v.length > MAX_PATHS) return undefined;
  return v.every((p) => typeof p === "string" && p.length > 0 && p.length <= MAX_PATH_LEN) ? (v as string[]) : undefined;
}

const selection = (b: Record<string, unknown>) => {
  if (b.all === true) return { all: true };
  const paths = stringList(b.paths);
  if (!paths) throw new ProjectGitError(400, "routes.project.bodyInvalid");
  return { paths };
};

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

async function buildChanges(res: Response, cwd: string, item?: Item): Promise<ProjectChangesResponse> {
  const git = await readProjectGitStatus(cwd);
  let sessionFiles: ProjectChangesResponse["sessionFiles"] = [];
  if (item) {
    try {
      const cwdReal = canonPath(cwd);
      sessionFiles = compute(item.id, 0).summary.changedFiles.map((f) => {
        const abs = path.resolve(cwd, f.path);
        const rel = path.relative(cwdReal, canonPath(abs));
        return { path: rel && !rel.startsWith("..") && !path.isAbsolute(rel) ? rel.split(path.sep).join("/") : f.path, seq: f.seq };
      });
    } catch (error) {
      void reportResponseError(res, error, { component: "routes", operation: "project.changes.session", session_id: item.id });
    }
  }
  return {
    sessionId: item?.id ?? "",
    cwd,
    projectName: path.basename(cwd) || cwd,
    isHome: isHomeFolder(cwd),
    ...git,
    sessionFiles,
  };
}

async function buildDiff(cwd: string, want: string, staged: boolean, item?: Item): Promise<ProjectFileDiffResponse> {
  if (await isGitRepoAsync(cwd)) {
    const g = await readProjectGitDiff(cwd, want, staged);
    if (g) return { path: want, source: "git", staged, edits: [g] };
  }
  if (item) {
    const rec = recordEdits(item, want);
    if (rec.length) return { path: want, source: "record", edits: rec };
  }
  return { path: want, source: "none", edits: [] };
}

function buildCommands(notesRoot: string, cwd: string, runKey: string): ProjectCommandsResponse {
  const { key, saved } = readSavedCommands(notesRoot);
  const running = projectCommandRunner.runningOf(runKey);
  return { projectKey: key, saved, suggested: detectSuggestedCommands(cwd), ...(running ? { running } : {}) };
}

/** 실행 시작. stream: true면 바로 202로 답하고, 아니면 끝날 때까지 기다린다. 검증 실패·중복 실행은 두 방식 모두 던진다. */
async function startCommand(req: Request, res: Response, runKey: string, cwd: string) {
  const body = req.body as { command?: unknown; stream?: unknown } | undefined;
  const finished = projectCommandRunner.run(runKey, cwd, body?.command);
  if (body?.stream !== true) return void res.json(await finished);
  void finished; // 거부되지 않는 promise다. 결과는 SSE로 나간다.
  res.status(202).json(projectCommandRunner.runningOf(runKey));
}

const MAX_STREAM_BACKLOG_BYTES = 4 * 1024 * 1024;

/** 실행 출력 SSE. 머리글·심장박동·느린 연결 정리는 세션 스트림과 같은 방식이다. */
function streamCommands(req: Request, res: Response, runKey: string) {
  if (req.socket.destroyed) return; // 검사를 기다리는 사이 끊긴 연결
  res.writeHead(200, SSE_HEADERS);
  res.flushHeaders?.();
  let closed = false;
  let unsubscribe: (() => void) | undefined;
  const unregister = registerLiveStream(req.auth?.tokenId, () => {
    cleanup();
    res.end();
  });
  const write = (frame: string) => {
    if (closed) return;
    try {
      if (!res.write(frame) && res.writableLength > MAX_STREAM_BACKLOG_BYTES) {
        cleanup();
        res.destroy();
      }
    } catch {
      cleanup(); // 끊긴 클라이언트 연결은 구독만 정리한다.
    }
  };
  const hb = setInterval(() => {
    endIfRevoked(req, res, cleanup);
    write("event: ping\ndata: {}\n\n");
  }, config.heartbeatMs);
  function cleanup() {
    if (closed) return;
    closed = true;
    unregister();
    clearInterval(hb);
    unsubscribe?.();
  }
  res.on("close", cleanup);
  res.on("error", cleanup);
  unsubscribe = projectCommandRunner.subscribe(runKey, (event: ProjectCommandStreamEvent) => write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`));
  if (closed) unsubscribe();
}

const bodyOf = (req: Request): Record<string, unknown> => (req.body && typeof req.body === "object" ? (req.body as Record<string, unknown>) : {});
const badBody = () => new ProjectGitError(400, "routes.project.bodyInvalid");
const MAX_PR_TITLE = 256;
const MAX_PR_BODY = 60_000;

/** 브랜치, push, PR, 복사본 준비 설정. 폴더 기준과 세션 기준 주소가 같은 처리기를 쓴다. */
const REMOTE_GIT = {
  branches: (cwd: string) => listProjectBranches(cwd),
  checkout: async (cwd: string, b: Record<string, unknown>) => {
    if (typeof b.branch !== "string" || (b.create !== undefined && typeof b.create !== "boolean")) throw badBody();
    if (sessionManager.isFolderWorking(cwd)) throw new ProjectGitError(409, "routes.project.folderWorking");
    await checkoutProjectBranch(cwd, { branch: b.branch, create: b.create === true });
    return { ok: true } satisfies ProjectGitActionResponse;
  },
  push: async (cwd: string, b: Record<string, unknown>) => {
    if ((b.setUpstream !== undefined && typeof b.setUpstream !== "boolean") || (b.branch !== undefined && typeof b.branch !== "string")) throw badBody();
    return { ok: true, ...(await pushProjectBranch(cwd, { setUpstream: b.setUpstream === true, branch: b.branch as string | undefined })) } satisfies ProjectPushResponse;
  },
  pr: (cwd: string) => readProjectPr(cwd),
  createPr: async (cwd: string, b: Record<string, unknown>) => {
    const { title, body = "", draft, base } = b;
    if (typeof title !== "string" || title.length > MAX_PR_TITLE || typeof body !== "string" || body.length > MAX_PR_BODY) throw badBody();
    if ((draft !== undefined && typeof draft !== "boolean") || (base !== undefined && typeof base !== "string")) throw badBody();
    return { ok: true, ...(await createProjectPr(cwd, { title, body, draft: draft === true, base })) } satisfies ProjectPrCreateResponse;
  },
  ciLog: (cwd: string) => readFailedCiLog(cwd),
};

/** 준비 설정은 원본 폴더 기준이다. 저장하면 복사본을 만들 때 명령이 실행되므로 「실행」 탭과 같은 스위치와 재확인을 거친다. */
function putWorktreeSetup(root: string, req: Request) {
  writeWorktreeSetup(root, parseWorktreeSetup(bodyOf(req)));
  return worktreeSetupResponse(root);
}

// ── 프로젝트 목록 및 고정 폴더 ──
projectRouter.get("/list", async (_req, res) => {
  try {
    const body: ProjectListResponse = { projects: await listProjects() };
    res.json(body);
  } catch (error) {
    handleProjectError(res, error, "project.list");
  }
});

projectRouter.post("/list", async (req, res) => {
  const raw = req.body && typeof req.body === "object" ? (req.body as { path?: unknown }).path : undefined;
  if (typeof raw !== "string" || !raw.trim() || raw.length > MAX_PATH_LEN) {
    return void rejectRequest(res, 400, { error: st("routes.files.pathInvalid") });
  }
  try {
    const pin = addPinnedProject(raw);
    const projects = await listProjects();
    res.json({ ok: true, path: pin.path, projects });
  } catch (error) {
    handleProjectError(res, error, "project.list.add");
  }
});

projectRouter.delete("/list", async (req, res) => {
  const body = req.body && typeof req.body === "object" ? (req.body as { path?: unknown }) : undefined;
  const raw = typeof req.query.path === "string" ? req.query.path : typeof body?.path === "string" ? body.path : "";
  if (!raw.trim() || raw.length > MAX_PATH_LEN) {
    return void rejectRequest(res, 400, { error: st("routes.files.pathInvalid") });
  }
  try {
    const removed = removePinnedProject(raw);
    const projects = await listProjects();
    res.json({ ok: true, removed, projects });
  } catch (error) {
    handleProjectError(res, error, "project.list.remove");
  }
});

// ── 폴더 기준 프로젝트 API (세션이 없어도 동작) ──
projectRouter.get("/folder/changes", (req, res) =>
  withFolder(req, res, "project.folder.changes", async ({ cwd, item }) => {
    res.json(await buildChanges(res, cwd, item));
  }),
);

projectRouter.get("/folder/diff", (req, res) =>
  withFolder(req, res, "project.folder.diff", async ({ cwd, item }) => {
    const want = req.query.file;
    if (typeof want !== "string" || !want || want.length > MAX_PATH_LEN) return void rejectRequest(res, 400, { error: st("routes.files.pathInvalid") });
    const staged = req.query.staged === "1";
    res.json(await buildDiff(cwd, want, staged, item));
  }),
);

type Mut = (cwd: string, body: Record<string, unknown>) => Promise<string | void>;

function folderMutation(name: string, mut: Mut) {
  return (req: Request, res: Response) =>
    withFolder(req, res, `project.folder.${name}`, async ({ cwd }) => {
      const body = req.body && typeof req.body === "object" ? (req.body as Record<string, unknown>) : {};
      const commitHash = await mut(cwd, body);
      const out: ProjectGitActionResponse = { ok: true, ...(commitHash ? { commitHash } : {}) };
      res.json(out);
    });
}

projectRouter.post("/folder/git/stage", folderMutation("stage", (cwd, b) => stageProjectPaths(cwd, selection(b))));
projectRouter.post("/folder/git/unstage", folderMutation("unstage", (cwd, b) => unstageProjectPaths(cwd, selection(b))));
projectRouter.post("/folder/git/discard", folderMutation("discard", (cwd, b) => {
  if (typeof b.file !== "string" || !b.file || b.file.length > MAX_PATH_LEN || (b.untracked !== undefined && typeof b.untracked !== "boolean")) {
    throw new ProjectGitError(400, "routes.project.bodyInvalid");
  }
  return discardProjectPath(cwd, b.file, b.untracked === true);
}));
projectRouter.post("/folder/git/commit", folderMutation("commit", (cwd, b) => {
  if (typeof b.message !== "string" || b.message.length > MAX_MESSAGE_LEN) throw new ProjectGitError(400, "routes.project.bodyInvalid");
  return commitProjectChanges(cwd, b.message);
}));

projectRouter.get("/folder/git/branches", (req, res) =>
  withFolder(req, res, "project.folder.branches", async ({ cwd }) => {
    res.json(await REMOTE_GIT.branches(cwd));
  }),
);

projectRouter.post("/folder/git/checkout", (req, res) =>
  withFolder(req, res, "project.folder.checkout", async ({ cwd }) => {
    res.json(await REMOTE_GIT.checkout(cwd, bodyOf(req)));
  }),
);

projectRouter.post("/folder/git/push", requireReauth, (req, res) =>
  withFolder(req, res, "project.folder.push", async ({ cwd }) => {
    res.json(await REMOTE_GIT.push(cwd, bodyOf(req)));
  }),
);

projectRouter.get("/folder/git/pr", (req, res) =>
  withFolder(req, res, "project.folder.pr", async ({ cwd }) => {
    res.json(await REMOTE_GIT.pr(cwd));
  }),
);

projectRouter.post("/folder/git/pr", requireReauth, (req, res) =>
  withFolder(req, res, "project.folder.pr.create", async ({ cwd }) => {
    res.json(await REMOTE_GIT.createPr(cwd, bodyOf(req)));
  }),
);

projectRouter.post("/folder/git/ci-failed-log", (req, res) =>
  withFolder(req, res, "project.folder.ci_log", async ({ cwd }) => {
    res.json(await REMOTE_GIT.ciLog(cwd));
  }),
);

projectRouter.get("/folder/worktree-setup", (req, res) =>
  withFolder(req, res, "project.folder.worktree_setup.read", async ({ notesRoot }) => {
    res.json(worktreeSetupResponse(notesRoot));
  }),
);

projectRouter.put("/folder/worktree-setup", requireRemoteAllowed("remoteShellCommands"), requireReauth, (req, res) =>
  withFolder(req, res, "project.folder.worktree_setup.write", async ({ notesRoot }) => {
    res.json(putWorktreeSetup(notesRoot, req));
  }),
);

projectRouter.get("/folder/notes", (req, res) =>
  withFolder(req, res, "project.folder.notes.read", async ({ notesRoot }) => {
    res.json(readProjectNotes(notesRoot));
  }),
);

projectRouter.put("/folder/notes", (req, res) =>
  withFolder(req, res, "project.folder.notes.write", async ({ notesRoot }) => {
    res.json(writeProjectNotes(notesRoot, parseNotesBody(req.body)));
  }),
);

projectRouter.get("/folder/commands", (req, res) =>
  withFolder(req, res, "project.folder.commands.read", async ({ notesRoot, cwd, runKey }) => {
    res.json(buildCommands(notesRoot, cwd, runKey));
  }),
);

projectRouter.put("/folder/commands", (req, res) =>
  withFolder(req, res, "project.folder.commands.write", async ({ notesRoot, cwd, runKey }) => {
    writeSavedCommands(notesRoot, parseCommandsBody(req.body));
    res.json(buildCommands(notesRoot, cwd, runKey));
  }),
);

projectRouter.post("/folder/commands/run", requireRemoteAllowed("remoteShellCommands"), requireReauth, (req, res) =>
  withFolder(req, res, "project.folder.commands.run", ({ cwd, runKey }) => startCommand(req, res, runKey, cwd)),
);

projectRouter.get("/folder/commands/stream", (req, res) =>
  withFolder(req, res, "project.folder.commands.stream", async ({ runKey }) => streamCommands(req, res, runKey)),
);

projectRouter.delete("/folder/commands/run", (req, res) =>
  withFolder(req, res, "project.folder.commands.cancel", async ({ runKey }) => {
    res.json({ ok: true, cancelled: projectCommandRunner.cancel(runKey) });
  }),
);

// ── 세션 기준 프로젝트 API (기존 호환 유지) ──
projectRouter.get("/:id/changes", (req, res) =>
  withSession(req, res, "project.changes", async (item) => {
    res.json(await buildChanges(res, item.cwd, item));
  }),
);

projectRouter.get("/:id/diff", (req, res) =>
  withSession(req, res, "project.diff", async (item) => {
    const want = req.query.path;
    if (typeof want !== "string" || !want || want.length > MAX_PATH_LEN) return void rejectRequest(res, 400, { error: st("routes.files.pathInvalid") });
    const staged = req.query.staged === "1";
    res.json(await buildDiff(item.cwd, want, staged, item));
  }),
);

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

projectRouter.get("/:id/git/branches", (req, res) =>
  withSession(req, res, "project.branches", async (item) => {
    res.json(await REMOTE_GIT.branches(item.cwd));
  }),
);

projectRouter.post("/:id/git/checkout", (req, res) =>
  withSession(req, res, "project.checkout", async (item) => {
    res.json(await REMOTE_GIT.checkout(item.cwd, bodyOf(req)));
  }),
);

projectRouter.post("/:id/git/push", requireReauth, (req, res) =>
  withSession(req, res, "project.push", async (item) => {
    res.json(await REMOTE_GIT.push(item.cwd, bodyOf(req)));
  }),
);

projectRouter.get("/:id/git/pr", (req, res) =>
  withSession(req, res, "project.pr", async (item) => {
    res.json(await REMOTE_GIT.pr(item.cwd));
  }),
);

projectRouter.post("/:id/git/pr", requireReauth, (req, res) =>
  withSession(req, res, "project.pr.create", async (item) => {
    res.json(await REMOTE_GIT.createPr(item.cwd, bodyOf(req)));
  }),
);

projectRouter.post("/:id/git/ci-failed-log", (req, res) =>
  withSession(req, res, "project.ci_log", async (item) => {
    res.json(await REMOTE_GIT.ciLog(item.cwd));
  }),
);

projectRouter.get("/:id/worktree-setup", (req, res) =>
  withSession(req, res, "project.worktree_setup.read", async (item) => {
    res.json(worktreeSetupResponse(notesPath(item)));
  }),
);

projectRouter.put("/:id/worktree-setup", requireRemoteAllowed("remoteShellCommands"), requireReauth, (req, res) =>
  withSession(req, res, "project.worktree_setup.write", async (item) => {
    res.json(putWorktreeSetup(notesPath(item), req));
  }),
);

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

projectRouter.get("/:id/commands", (req, res) =>
  withSession(req, res, "project.commands.read", async (item) => {
    res.json(buildCommands(notesPath(item), item.cwd, item.id));
  }),
);

projectRouter.put("/:id/commands", (req, res) =>
  withSession(req, res, "project.commands.write", async (item) => {
    writeSavedCommands(notesPath(item), parseCommandsBody(req.body));
    res.json(buildCommands(notesPath(item), item.cwd, item.id));
  }),
);

projectRouter.post("/:id/commands/run", requireRemoteAllowed("remoteShellCommands"), requireReauth, (req, res) =>
  withSession(req, res, "project.commands.run", (item) => startCommand(req, res, item.id, item.cwd)),
);

projectRouter.get("/:id/commands/stream", (req, res) =>
  withSession(req, res, "project.commands.stream", async (item) => streamCommands(req, res, item.id)),
);

projectRouter.delete("/:id/commands/run", (req, res) =>
  withSession(req, res, "project.commands.cancel", async (item) => {
    res.json({ ok: true, cancelled: projectCommandRunner.cancel(item.id) });
  }),
);
