/**
 * Agent Brain REST 응답 모양 (Phase 9e).
 *
 * 과거 대화 검색 API가 JSON으로 주는 형태다. 화면과 서버가 이 파일만 본다.
 * 탭 이름·하이라이트 분해처럼 화면만 쓰는 값은 여기 두지 않는다.
 */
import type { MutationPreview } from "./http";

export type SearchStatusFilter = "all" | "active" | "archived" | "deleted";
export type SearchRoleFilter = "all" | "user" | "assistant" | "tool";

export type SearchHit = {
  id: number;
  sessionId: string;
  seq: number;
  part: number;
  role: "user" | "assistant" | "tool";
  ts: number;
  snippet: string;
  session: { displayName: string | null; cwd: string | null; model: string | null; createdAt: number | null };
  /** 원본을 정리한 보관 세션(폴더 없음)이다. 검색 색인에만 대화가 남아 있어 열 수 없고 읽기 전용 글로만 본다. */
  deleted?: boolean;
  /** 보관 중인 세션이다. */
  archived?: boolean;
  /** 세션 제목이 검색어와 일치한 결과다. */
  matchedTitle?: boolean;
};

export type SearchResponse = {
  results: SearchHit[];
  hasMore: boolean;
  nextOffset: number;
};

/** 원본이 정리되고 검색 글자만 남은 세션 한 개. 「보관됨」 안에서 읽기 전용으로 보인다. */
export type CompactedSession = {
  id: string;
  displayName: string | null;
  cwd: string | null;
  model: string | null;
  createdAt: number | null;
  lastActivityAt: number;
};

/** 지운 세션의 대화 글 한 줄(검색 색인에 남은 것). `id`는 다음 쪽을 부를 때 넘긴다. */
export type DeletedSessionRow = {
  id: number;
  seq: number;
  part: number;
  role: "user" | "assistant" | "tool";
  ts: number;
  content: string;
};

/** 스킬 폴더의 범위 — 사용자 전체 또는 프로젝트. 스킬 폴더 경로 계산(skillPaths)이 쓴다. */
export type SkillTarget = "user" | "project";

/** 작업 검토함 — 한 세션의 기록에서 모은 요약. 모든 값에는 그 사건의 순번(seq)이 붙어 세션의 그 지점으로 갈 수 있다. */
export type ReviewSummary = {
  /** 바뀐 파일. 실패한 수정은 빠지고, 같은 경로는 마지막 변경만 남는다. */
  changedFiles: { path: string; seq: number }[];
  /** 실패한 채 끝난 명령. 범위 안 마지막 성공 명령 뒤의 실패이고, 같은 명령은 마지막 하나만 남는다. */
  failedCommands: { text: string; seq: number }[];
  /** 도중에 실패했지만 뒤에 다른 명령이 성공한 것. 같은 명령이 뒤에서 성공했으면 빠진다. 먼저 볼 것 판단에 넣지 않는다. */
  otherFailures: { text: string; seq: number }[];
  /** 범위의 마지막 턴이 실패나 중단으로 끝났다. */
  turnFailed?: "failed" | "interrupted";
  /** 마지막 할 일 목록의 끝나지 않은 항목. */
  openTodos: { text: string; seq: number }[];
  /** 범위 안 마지막 사람 지시(300자로 자름). */
  lastPrompt?: { text: string; seq: number };
  /** 마지막 턴이 실패했을 때의 오류 글. */
  turnError?: { text: string; seq: number };
};

/** 검토 대상 세션의 공통 머리 정보. */
export type ReviewSessionHead = {
  id: string;
  /** 세션 목록과 같은 표시 이름. 비어 있으면 화면이 기본 문구를 채운다. */
  title: string;
  /** 프로젝트 폴더. 작업 복사본이면 원래 폴더. */
  projectPath: string;
  projectName: string;
  /** 세션의 작업 폴더. 파일 경로를 줄여 보일 때 기준이다. */
  cwd: string;
  lastActivityAt: number;
  /** 읽은 범위의 마지막 사건 순번. 검토 완료는 이 값을 저장한다. */
  lastSeq: number;
  /** 사건이 많아 최근 일부만 읽었다. */
  partial: boolean;
};

export type ReviewRow = ReviewSessionHead & {
  fileCount: number;
  failureCount: number;
  todoCount: number;
  /** 실패한 채 끝난 명령, 실패·중단으로 끝난 턴, 남은 할 일 중 하나가 있다. */
  needsAttention: boolean;
  turnFailed?: "failed" | "interrupted";
};

export type ReviewListResponse = { rows: ReviewRow[] };

/** git 상태: 읽었음 / 읽지 못함 / 아직 읽지 않음(?git=0). */
export type ReviewGitState = "ok" | "unavailable" | "skipped";

export type ReviewDetailResponse = ReviewSessionHead & ReviewSummary & {
  git: ReviewGitState;
  /** 저장소 상태를 읽었을 때만 채운다. changedFiles와 같은 순서이고 uncommitted는 커밋 안 됨, clean은 지금은 변경 없음, unknown은 저장소 밖이거나 무시된 파일이라 알 수 없음. */
  fileStates: ("uncommitted" | "clean" | "unknown")[];
  /** 그 폴더의 커밋 안 된 변경 중 이 세션 기록에 없는 것(최대 200개). */
  unrecorded: string[];
  /** 세션 작업 폴더 밖에서 바뀐 파일(시스템 임시 폴더 제외). git 유무와 상관없이 채운다. */
  outsideFiles: string[];
  /** 지운 파일·정의의 이름이 저장소에 아직 남은 곳. git을 읽었을 때만 채운다. */
  leftovers: ReviewLeftover[];
  /** 찾는 데 시간이 걸려 일부만 찾았다. */
  leftoversIncomplete?: true;
};

/** 지운 이름 하나와 그 이름이 아직 쓰이는 곳. from은 지운 파일 이름인지 지운 정의 이름인지. */
export type ReviewLeftover = {
  name: string;
  from: "file" | "definition";
  /** 정의를 지운 사건의 순번(파일 삭제는 없다). */
  seq?: number;
  hits: { path: string; line: number; text: string }[];
};

/** 바뀐 파일 하나의 변경 내용. record는 세션 기록에서, git은 기록에 내용이 없어 커밋 안 된 변경에서 온다. none이면 보여 줄 내용이 없다(edits에 잘린 조각만 남을 수 있다). */
export type ReviewFileDiffResponse = {
  path: string;
  source: "record" | "git" | "none";
  edits: MutationPreview[];
  partial: boolean;
};

/** 검토 완료·되돌리기 응답. previous는 되돌릴 때 쓸 이전 위치(없으면 처음 처리한 것). 되돌릴 때 본문의 expected는 그 완료가 저장한 reviewedSeq이고, 지금 값과 다르면 409다. */
export type ReviewMarkResponse = { reviewedSeq: number | null; previous: number | null };

/** 다른 AI에게 검토 맡기기. provider는 검토할 AI의 id, 응답 id는 새로 열린 검토 세션이다. */
export type ReviewRequestBody = { provider: string };
export type ReviewRequestResponse = { id: string };

/**
 * 턴 영수증 — 사용자 말 하나로 시작한 일에서 실제로 바뀐 파일, 실패한 명령, 남은 할 일.
 * AI 판정 없이 기록과 턴 스냅샷에서만 모은다.
 */
export type TurnReceiptFile = {
  /** 작업 폴더 안이면 상대 경로, 밖이면 절대 경로. */
  path: string;
  seq: number;
  /** record는 수정 도구 기록, snapshot은 기록에 없고 턴 앞뒤 폴더 상태를 견줘 찾은 것(셸 명령 등). */
  source: "record" | "snapshot";
  /** 비밀 파일이라 내용을 보여 주지 않는다. */
  redacted?: true;
};

export type TurnReceiptResponse = Pick<ReviewSummary, "failedCommands" | "otherFailures" | "turnFailed" | "turnError"> & {
  /** 턴을 연 사용자 말의 순번. */
  turnSeq: number;
  endSeq: number;
  prompt: { text: string; seq: number };
  changedFiles: TurnReceiptFile[];
  /** 턴이 끝난 시점의 미완료 할 일. 앞 턴에서 만든 목록이 남아 있으면 그것도 든다. */
  openTodos: { text: string; seq: number }[];
  /** 턴 앞뒤 폴더 상태를 견줬는가. shared는 같은 폴더에서 다른 세션이 함께 일해 견주지 않았고, none은 스냅샷이 없다. */
  snapshot: "used" | "shared" | "none";
  /** 바뀐 파일이 너무 많아 일부만 담았다. */
  partial: boolean;
  /** ?leftovers=1일 때만 채운다. */
  leftovers?: ReviewLeftover[];
  leftoversIncomplete?: true;
};

/** 턴 안에서 바뀐 파일 하나의 변경 내용. snapshot은 턴 앞뒤 폴더 상태의 차이다. */
export type TurnFileDiffResponse = {
  path: string;
  source: "record" | "snapshot" | "git" | "none";
  edits: MutationPreview[];
};

/** 사람이 카드에서 직접 고른 결정 하나와 그 출처. */
export type SessionDecision = {
  seq: number;
  at: number;
  question: string;
  answer: string;
  source: "question_card" | "brief";
};

/** 최신이 위. */
export type SessionDecisionsResponse = { decisions: SessionDecision[] };

/** 사람이 허용한 도구 실행 하나. 대상이 비밀 파일을 가리키면 target 없이 redacted만 있다. */
export type TraceApproval = { seq: number; tool: string; target?: string; redacted?: true };

/** 파일을 고친 세션 하나. 그 파일을 고친 턴마다의 사람 지시와 실행 명령이 붙는다. */
export type FileTraceEntry = {
  sessionId: string;
  title: string;
  at: number;
  seq: number;
  prompt?: { text: string; seq: number };
  commands: { text: string; seq: number }[];
  /** 그 턴에서 사람이 고른 답. 없으면 생략한다. */
  decisions?: SessionDecision[];
  /** 그 턴에서 사람이 허용한 도구 실행. 없으면 생략한다. */
  approvals?: TraceApproval[];
};

/** 최신이 위. partial이면 시간 제한으로 일부 세션만 훑었다. */
export type FileTraceResponse = { path: string; entries: FileTraceEntry[]; partial: boolean };

/** 폴더 재진입 요약의 세션 하나. */
export type ProjectRecapSession = {
  id: string;
  title: string;
  lastActivityAt: number;
  lastSeq: number;
  state: "running" | "waiting" | "failed" | "interrupted" | "done";
  lastPrompt?: { text: string; seq: number };
  lastError?: { text: string; seq: number };
  recentFiles: { path: string; seq: number }[];
  openTodos: { text: string; seq: number }[];
};

export type ProjectRecapResponse = { sessions: ProjectRecapSession[] };

/** 다중 세션이 같은 폴더의 같은 파일을 함께 고쳤을 때의 경고 항목. */
export type FileConflictSession = {
  id: string;
  title: string;
  provider: string;
  attention?: string;
  seq: number;
  lastActivityAt: number;
};

export type FileConflict = {
  /** 작업 폴더(cwd) 기준 표시 경로. */
  path: string;
  cwd: string;
  sessions: FileConflictSession[];
};

/** 같은 원 폴더에서 갈라진 작업 복사본들이 같은 파일을 고쳤을 때의 예보. */
export type WorktreeConflict = {
  /** 저장소 맨 위 기준 표시 경로. */
  path: string;
  workspaceSource: string;
  /** 반영하면 실제로 충돌하는지. false면 같은 파일을 고쳤을 뿐 합쳐진다. */
  conflict: boolean;
  /** seq는 그 복사본 파일의 수정 시각(ms, 삭제면 0)이다. 내용이 바뀌면 닫은 배너를 다시 보이게 한다. */
  sessions: FileConflictSession[];
  suggestedFirstSessionId: string;
};

export type FileConflictsResponse = { conflicts: FileConflict[]; worktreeConflicts?: WorktreeConflict[] };
