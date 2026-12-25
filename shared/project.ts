/**
 * 프로젝트 패널 REST 응답 모양.
 *
 * 세션 작업 폴더의 변경 사항(Git 저장소면 상태·스테이징·커밋, 아니면 세션이 고친 파일)을
 * 서버가 JSON으로 주는 형태다. 화면과 서버가 이 파일만 본다.
 */
import type { MutationPreview } from "./http";

export type ProjectTab = "changes" | "files" | "run" | "notes";

/** M 수정, A 추가, D 삭제, R 이름 변경, U 충돌, ? 추적 안 함. */
export type ProjectGitStatusCode = "M" | "A" | "D" | "R" | "U" | "?";

export type ProjectGitFile = {
  /** 작업 폴더 기준 상대 경로이고 구분자는 `/`다. */
  path: string;
  status: ProjectGitStatusCode;
  staged: boolean;
  additions?: number;
  deletions?: number;
  /** 이름이 바뀐 파일의 이전 경로. */
  oldPath?: string;
};

export type ProjectGitCommit = {
  hash: string;
  shortHash: string;
  subject: string;
  /** 커밋 시각(ms). */
  at: number;
  author: string;
};

export type ProjectChangesResponse = {
  sessionId: string;
  cwd: string;
  projectName: string;
  isGit: boolean;
  /** 작업 폴더가 홈 폴더 자체인 경우. */
  isHome: boolean;
  branch?: string;
  ahead?: number;
  behind?: number;
  staged: ProjectGitFile[];
  unstaged: ProjectGitFile[];
  untracked: ProjectGitFile[];
  recentCommits: ProjectGitCommit[];
  /** 저장소에 커밋 훅이 있는 경우. 화면 커밋은 훅을 실행하지 않는다. */
  hasCommitHooks?: boolean;
  /** 이 세션이 고친 파일(세션 기록 기준). */
  sessionFiles: { path: string; seq: number }[];
};

/** git: 저장소 diff, record: 세션 기록의 수정 내용, none: 보여 줄 변경 없음. */
export type ProjectFileDiffResponse = {
  path: string;
  source: "git" | "record" | "none";
  staged?: boolean;
  edits: MutationPreview[];
};

export type ProjectGitActionResponse = { ok: true; commitHash?: string };

export type ProjectBranchesResponse = {
  isGit: boolean;
  /** 현재 브랜치. 브랜치 없이 커밋에 직접 서 있으면 없다. */
  current?: string;
  /** 로컬 브랜치 이름(최근 커밋 순). */
  branches: string[];
  /** 지금 push하면 갈 곳. 원격이 없거나 정할 수 없으면 없다. */
  push?: {
    remote: string;
    branch: string;
    /** 원격에 같은 이름으로 처음 올리는 경우. push 요청에 setUpstream: true가 필요하다. */
    needsUpstream: boolean;
    /** 원격에 아직 없는 커밋 수. */
    ahead: number;
  };
};

export type ProjectCheckoutBody = { branch: string; create?: boolean };

export type ProjectPushBody = {
  setUpstream?: boolean;
  /** 사용자가 확인한 브랜치. 그 사이 현재 브랜치가 바뀌었으면 서버가 409로 거절한다. */
  branch?: string;
};

export type ProjectPushResponse = { ok: true; remote: string; branch: string };

export type ProjectPullRequest = {
  number: number;
  title: string;
  url: string;
  isDraft: boolean;
  checks: { total: number; passed: number; failed: number; pending: number };
};

/** GitHub CLI가 없거나 로그인하지 않았거나 GitHub 저장소가 아니면 available: false. */
export type ProjectPrResponse = { available: false } | { available: true; pr: ProjectPullRequest | null };

export type ProjectPrCreateBody = { title: string; body: string; draft?: boolean; base?: string };

export type ProjectPrCreateResponse = { ok: true; url: string };

export type ProjectCiLogResponse =
  | { available: false }
  | {
      available: true;
      /** 이 브랜치에서 가장 최근에 실패한 실행. 없으면 null. */
      run: { id: number; title: string; url: string } | null;
      /** 실패 로그의 마지막 부분(최대 64KB). */
      log: string;
      truncated: boolean;
    };

/** 작업 복사본을 만들 때와 버릴 때 할 일. 사용자가 저장한 것만 실행한다. */
export type WorktreeSetup = {
  /** 원 폴더에서 복사본으로 복사할 파일이나 폴더(원 폴더 기준 상대 경로). */
  copyPaths: string[];
  setupCommand?: string;
  teardownCommand?: string;
};

export type WorktreeSetupResponse = {
  /** 정규화된 프로젝트 경로의 짧은 식별자(절대 경로는 노출하지 않는다). */
  projectKey: string;
  /** 사용자가 승인해 저장한 설정. 이것만 실행한다. */
  saved: WorktreeSetup | null;
  /** 저장소의 `.aether/worktree.json`이 제안하는 설정. 저장하기 전에는 실행하지 않는다. */
  suggested?: WorktreeSetup;
};

export type ProjectTreeEntry = {
  /** 항목 이름(파일명 또는 폴더명). */
  name: string;
  /** 작업 폴더 기준 상대 경로이고 구분자는 `/`다. */
  path: string;
  kind: "dir" | "file";
  /** 파일일 때만 바이트 크기. */
  size?: number;
};

export type ProjectTodoItem = {
  id: string;
  text: string;
  done: boolean;
};

export type ProjectNotesResponse = {
  /** 정규화된 프로젝트 경로의 짧은 식별자(절대 경로는 노출하지 않는다). */
  projectKey: string;
  markdown: string;
  todos: ProjectTodoItem[];
  updatedAt: number;
};

export type ProjectNotesSaveBody = {
  markdown: string;
  todos: ProjectTodoItem[];
};

export type ProjectCommandItem = {
  id: string;
  name: string;
  command: string;
};

export type ProjectSuggestedCommand = {
  name: string;
  command: string;
  source: "package.json" | "Makefile" | "Cargo.toml" | "pyproject.toml" | "go.mod" | "justfile";
};

export type ProjectCommandsResponse = {
  /** 정규화된 프로젝트 경로의 짧은 식별자(절대 경로는 노출하지 않는다). */
  projectKey: string;
  saved: ProjectCommandItem[];
  suggested: ProjectSuggestedCommand[];
  /** 이 세션에서 지금 실행 중인 명령. */
  running?: { command: string; startedAt: number };
};

export type ProjectCommandsSaveBody = {
  saved: ProjectCommandItem[];
};

export type ProjectCommandRunResult = {
  command: string;
  exitCode: number | null;
  signal?: string;
  timedOut: boolean;
  cancelled: boolean;
  /** stdout과 stderr를 합친 출력. 상한(256KB)을 넘으면 마지막 부분만 남는다. */
  output: string;
  truncated: boolean;
  durationMs: number;
};

/** 실행 출력 SSE의 사건. 붙는 순간 snapshot 하나를 받고, 이어서 chunk와 done을 받는다. 새 실행이 시작되면 snapshot이 다시 온다. */
export type ProjectCommandStreamEvent =
  | {
      type: "snapshot";
      /** 도는 명령이 있을 때만. */
      running?: { command: string; startedAt: number; output: string; truncated: boolean };
      /** 도는 명령이 없으면 마지막 결과(없으면 대기 상태). */
      result?: ProjectCommandRunResult;
    }
  | { type: "chunk"; text: string }
  | { type: "done"; result: ProjectCommandRunResult };

export type ProjectTreeResponse = {
  /** 조회한 기준 상대 폴더 경로. 루트면 빈 문자열. */
  dir: string;
  entries: ProjectTreeEntry[];
  truncated: boolean;
};

export type ProjectListItem = {
  /** 정규화된 프로젝트 원본 폴더 경로. */
  path: string;
  /** 화면에 표시할 폴더 이름. */
  name: string;
  /** 사용자가 직접 목록에 추가(고정)한 폴더인지. */
  pinned: boolean;
  isGit: boolean;
  isHome: boolean;
  branch?: string;
  /** 스테이징·변경·새 파일을 합친 변경 파일 수. Git 저장소가 아니거나 읽지 못하면 0. */
  changedCount: number;
  /** 완료되지 않은 프로젝트 할 일 수. */
  openTodoCount: number;
  /** 프로젝트 메모 본문이 비어 있지 않은지. */
  hasNotes: boolean;
  /** 가장 최근 활동 시각(세션·메모·고정 시각 중 최신, ms). */
  lastActivityAt: number;
};

export type ProjectListResponse = {
  projects: ProjectListItem[];
};
