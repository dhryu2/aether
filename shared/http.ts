/**
 * 사람이 붙는 REST와 SSE 공통 문의 응답 모양 (Phase 9e).
 *
 * 화면과 서버가 이 파일만 본다. 웹은 응답 모양을 손으로 베끼지 않는다. 웹 생산 코드는 server/를 import하지 않는다.
 * 디스크에 남는 모델 원본 봉투(`kind` + `msg`)는 여기 없다.
 * 화면 사건 본문과 계약 버전은 `agentEvent.ts`다. 이 파일은 HTTP 봉투와 REST 응답만 둔다.
 *
 * 런타임 검사: `server/test/door_wire.ts`가 실제 SSE와 `GET /events` 모양을 고정한다.
 */
import type { AgentEvent, BackgroundTask, ToolKind } from "./agentEvent";

/** REST 오류 본문. 라우트가 실패를 JSON으로 줄 때 이 칸만 쓴다. */
export type ApiErrorBody = { error: string; code?: string };

/** `caught_up` 표지. 계약 버전이 없거나 다른 타입이면 화면이 구버전 서버로 보고 안내를 보류한다. */
export type CaughtUpInfo = { contractVersion?: unknown; hiddenRanges?: HiddenRangeSummary[]; queue?: QueueState };

/** 되돌려서 숨긴 대화 구간 하나. messages는 그 안의 사용자 말 개수다. */
export type HiddenRangeSummary = { after: number; until: number; messages: number };

/** 되돌리기 확인창이 보여 줄 파일. */
export type RewindPreviewResponse = {
  /** 되돌릴 파일. 지울 파일(removes)도 들어 있다. */
  restore: string[];
  skipped: { path: string; reason: string }[];
  unbacked: string[];
  /** 그 말 직전에 찍은 작업 폴더 스냅샷으로 되돌린다. 자동 승인 편집과 셸 명령이 바꾼 파일도 들어 있다. */
  snapshot?: true;
  /** 그 뒤에 새로 생겨서 되돌리면 지워지는 파일. */
  removes?: string[];
  /** 이 계획의 지문. 되돌리기 요청에 그대로 보내면, 그 사이 파일이 바뀌었을 때 서버가 거절한다. */
  planKey: string;
  /** 스냅샷을 찍은 뒤로 브랜치가 바뀌었다. */
  branchChanged?: { from: string; to: string };
  /** 스냅샷은 있지만 같은 폴더에서 다른 세션도 작업해, 승인 기록만으로 되돌린다. */
  sharedCwd?: true;
};

/** `backlog_info` — 초기 replay가 꼬리를 잘랐을 때 무한스크롤 상태. */
export type BacklogInfo = { oldestSeq: number; hasOlder: boolean };

export type DerivedStatus = "active" | "ended" | "crashed" | "interrupted" | "corrupted";

export type ImageAttachment = { media_type: string; data: string };
export type DocAttachment = { name: string; media_type: string; data: string };
/**
 * 서버가 세션 폴더에 저장한 첨부의 참조. ref는 `<내용 SHA-256 소문자 16진수 64자>.<png|jpg|gif|webp|pdf>`다.
 * 이미지는 같은 세션의 `GET /api/sessions/:id/attachments/:ref`로 읽는다.
 * 새 기록은 ref를, 옛 기록은 data(base64 또는 저장 때 바꾼 표식 글)를 싣는다.
 */
export type ImageRef = { media_type: string; ref: string };
export type DocRef = { name: string; media_type: string; ref: string };
export type UserImage = ImageAttachment | ImageRef;
export type UserDoc = DocAttachment | DocRef;
/** 글자 파일 첨부. data는 UTF-8 원문이다. 대화창에는 칩으로 보이고 모델에는 서버가 본문 뒤에 붙여 보낸다. */
export type TextAttachment = { name: string; data: string };

/** 서버가 들고 있다가 턴이 끝나면 차례로 보내는 대기 메시지. */
export type QueuedMessage = {
  qid: string;
  clientMessageId: string;
  createdAt: number;
  text: string;
  images?: ImageRef[];
  documents?: DocRef[];
  texts?: TextAttachment[];
  brief?: true;
};
/** 목록에 싣는 모양. 글자 파일은 원문 대신 이름만 있다. */
export type QueuedMessageView = Omit<QueuedMessage, "clientMessageId" | "texts"> & { textNames?: string[] };
/** rev는 늘기만 한다. held면 자동으로 보내지 않고 다음 정상 턴이나 사람의 요청을 기다린다. */
export type QueueState = { rev: number; held: boolean; items: QueuedMessageView[] };

/**
 * 권한 모드(중립). 어느 모드가 있는지는 provider가 알려 준다 — 공통 코드는 받은 목록만 본다.
 *   manual: 파일 수정·명령 실행 전에 묻는다 · edits: 파일 편집은 바로 하고 명령은 묻는다
 *   auto: 안전한 작업은 AI 서비스가 판단해 실행한다 · full: 묻지 않고 모두 실행한다
 */
export type PermissionMode = "manual" | "edits" | "auto" | "full";
export const PERMISSION_MODES: readonly PermissionMode[] = ["manual", "edits", "auto", "full"];

/** 터미널 뷰의 단계. 없으면 터미널이 열려 있지 않다. */
export type TerminalPhase = "starting" | "running" | "stopping";
/** 터미널 전환이 막힌 이유. */
export type TerminalBlockReason =
  | "busy" | "waiting" | "background" | "no_resume_key" | "archived" | "isolated" | "handoff"
  | "auto_resume" | "transitioning" | "limit" | "unsupported" | "unavailable" | "history_unavailable" | "launch_failed";
export type TerminalErrorCode = TerminalBlockReason | "terminal_active" | "terminal_inactive" | "input_gap" | "not_participant";
export type TerminalErrorResponse = { error: string; code: TerminalErrorCode; expected?: number };
export type TerminalStartRequest = { clientId: string; cols: number; rows: number };
export type TerminalInputRequest = { clientId: string; seq: number; data: string; claim: boolean };
export type TerminalResizeRequest = { clientId: string; cols: number; rows: number };
/** chars는 직전 ack 이후로 받은 `data` 문자열 길이(UTF-16 코드 단위)의 증분이다. */
export type TerminalAckRequest = { clientId: string; chars: number };
export type TerminalStopResponse = { ok: true; imported: number; importFailed?: true };
export type TerminalStreamMessage =
  | { t: "snapshot"; data: string; cols: number; rows: number; owner?: string }
  | { t: "out"; data: string }
  | { t: "size"; cols: number; rows: number; owner?: string }
  | { t: "exit" };
/** 서버 컴퓨터의 단일 OS 셸 터미널 상태. */
export type ServerTerminalStatusResponse = {
  running: boolean;
  hostname: string;
  username: string;
  startedAt?: number;
  /** 현재 요청 출처(로컬 또는 원격 스위치)에서 서버 터미널을 열 수 있는가. */
  allowed: boolean;
};
export type ServerTerminalStartResponse = {
  ok: true;
  already?: true;
  hostname: string;
  username: string;
  startedAt?: number;
};
/** 권한이 넓은 순서(낮을수록 좁다). 모드가 좁아졌는지 가를 때 쓴다. */
export const PERMISSION_RANK: Record<PermissionMode, number> = { manual: 0, edits: 1, auto: 2, full: 3 };
/** 세션 하나의 권한 모드 목록 응답. */
export type PermissionModesResponse = { modes: PermissionMode[]; current: PermissionMode };

/** provider마다 어휘가 다르다. 실제 목록은 라이브 세션의 모델 목록이 정본이다. */
export type SessionEffort = string;

export type ProviderInfo = {
  id: string;
  displayName: string;
  /** 계획문을 승인·수정요청·취소로 검토한다. 없으면 그 컨트롤을 그리지 않는다. */
  planReview?: boolean;
  /** 원격 터미널에서 사용자가 직접 로그인할 때 실행할 명령 안내(표시·복사 전용, 자동 실행 안 함). */
  loginCommand?: string;
};
export type ProviderList = ProviderInfo[];
/**
 * provider를 지금 쓸 수 있는가. 못 쓰면 이유를 중립 낱말로 준다. 문구는 화면이 언어에 맞춰 고른다.
 *   not_installed: 실행 프로그램이 없다 · logged_out: 로그인이 안 됐다 · unreachable: 모델 서버가 응답하지 않는다
 *   no_models: 모델 서버에 모델이 없다 · check_failed: 확인하다 실패했다
 *   sdk_unavailable: 이 서비스를 쓰는 데 필요한 구성 요소를 불러오지 못했다
 *   api_key_missing: API 키 방식을 골랐는데 저장된 키가 없다
 */
export type ProviderUnavailableReason = "not_installed" | "logged_out" | "unreachable" | "no_models" | "check_failed" | "sdk_unavailable" | "api_key_missing";
export type ProviderAvailability =
  | { available: true }
  | {
      available: false;
      reason: ProviderUnavailableReason;
      /** 이 서비스를 쓰려면 함께 있어야 하는 다른 프로그램의 표시 이름. 어댑터가 채운다. */
      requires?: string;
    };
/** 모델 호출에 쓰는 인증 방식. 어느 provider든 같은 낱말을 쓴다. */
export type CredentialMode = "subscription" | "api_key";
export type CredentialState = {
  /** 이 provider가 지원하는 방식. 화면은 이 목록만 보고 선택지를 그린다. */
  modes: CredentialMode[];
  current: CredentialMode;
  /** 저장된 API 키가 있을 때 끝 4자리만. 전체 키는 어디로도 내보내지 않는다. */
  apiKeyHint?: string;
};
export type ProviderCredentialsResponse = { credentials: Record<string, CredentialState> };
export type ProviderAvailabilityResponse = { availability: Record<string, ProviderAvailability> };
/** 세션이 뜰 때 받아 저장해 둔 provider별 모델 목록. 프로그램을 띄우지 않고 저장본만 읽는다. */
export type RememberedModelsResponse = { models: Record<string, ModelInfo[]> };
export type ProvidersResponse = { providers: ProviderList };

/** 사용자가 등록한 외부 ACP(Agent Client Protocol) 에이전트. 명령은 셸을 거치지 않고 인자 배열로 실행한다. */
export type CustomAcpAgent = {
  /** `acp:<이름>` — 소문자·숫자·하이픈 1~32자 */
  id: string;
  displayName: string;
  /** 실행 파일 이름이나 절대 경로 */
  command: string;
  args: string[];
  /** 터미널로 열 때 명령 뒤에 붙일 인자. `{sessionId}`는 이어 갈 세션 식별자로 바뀐다. 없으면 터미널로 열 수 없다. */
  terminalArgs?: string[];
};
export type CustomAcpAgentsResponse = { agents: CustomAcpAgent[] };
export type CreateCustomAcpAgentRequest = Omit<CustomAcpAgent, "args"> & { args?: string[] };

export type UsageWindow = {
  key: string;
  utilization: number | null;
  resetsAt?: string | null;
  windowMinutes?: number;
  /** 한도 창이 특정 모델군이나 묶음에 속할 때의 이름. 없으면 서비스 전체 창이다. */
  group?: string;
};
export type UsageResponse = {
  costUsd?: number;
  subscriptionType?: string;
  windowsAvailable: boolean;
  windows: UsageWindow[];
  /** 지금 문맥 창에 들어 있는 토큰. 구독 한도 창과 별개다. 아직 모르면 칸 자체를 안 싣는다. */
  context?: { used: number; size: number };
};

/** 세션과 상관없는 계정 한도. `usage`가 null이면 이번에 확인하지 못했다는 뜻이다. */
export type AccountUsageEntry = {
  provider: string;
  displayName: string;
  usage: Pick<UsageResponse, "windowsAvailable" | "windows"> | null;
};
export type AccountUsageResponse = { providers: AccountUsageEntry[] };

export type LocalizedText = {
  text?: string;
  byLocale?: Readonly<Record<string, string>>;
};

export type SlashCommandInfo = {
  name: string;
  description: LocalizedText;
  argumentHint: LocalizedText;
  aliases?: string[];
  startsTurn: boolean;
  /**
   * 서버가 아니라 화면이 처리할 동작. 값이 없으면 POST /commands 로 보낸다.
   * 화면은 명령 이름을 해석하지 않고 이 표시만 본다.
   */
  uiAction?: "newSession" | "rename" | "delete" | "settings" | "help" | "find" | "status";
};

/** `POST /api/sessions/:id/commands`가 수락했을 때. 거부는 `{ error }` 본문이다. */
export type CommandExecutionResult = {
  ok: true;
  accepted: true;
  startsTurn: boolean;
  sessionUpdate?: { model?: string; effort?: SessionEffort };
};

export type ModelInfo = {
  value: string;
  displayName: string;
  description?: string;
  isDefault?: boolean;
  resolvedModel?: string;
  supportsEffort?: boolean;
  supportedEffortLevels?: readonly string[];
  supportedEffortDescriptions?: Readonly<Record<string, LocalizedText>>;
  /** 강도를 고르지 않으면 provider가 이 모델에 적용하는 강도. provider가 알려 줄 때만 있다. */
  defaultEffort?: string;
  /**
   * 이 줄은 계정 기본 모델을 따라가는 "기본값" 선택지다. 어댑터만 채운다.
   * `isDefault`(고르지 않은 세션이 쓰는 모델 표시)와 뜻이 다르다 — 실제 모델 줄에 `isDefault`를 붙이는 provider가 있다.
   */
  followsAccountDefault?: boolean;
  /** 이 줄의 value는 버전이 오르면 다른 정식 id를 가리키게 되는 별칭이다. 어댑터만 채운다. */
  movingAlias?: boolean;
  /**
   * 지금 provider가 준 목록에는 없고, 허브가 최근에 받은 더 긴 목록에서 기억한 줄이다(공통 계층이 채운다).
   * 고를 수는 있다. provider가 거부하면 지금의 오류 표시가 나온다.
   */
  remembered?: boolean;
};

export type PermissionPolicyScope = "user" | "project" | "local";
export type PermissionPolicy = {
  bypassAll: boolean;
  autoApproveRules: number;
  autoApproveMode?: string;
  sources: PermissionPolicyScope[];
};

/** 다음에 사람이 할 일. 수명 `status`와 섞지 않는다. */
export type SessionAttention = "idle" | "running" | "background" | "waiting" | "done" | "failed";
/** 주의의 이유. `waiting`/`done`/`failed`일 때만 온다. */
export type SessionAttentionKind =
  | "permission"
  | "question"
  | "plan"
  | "done"
  | "failed"
  | "rate_limit"
  | "crashed"
  | "auth"
  | "interrupted_request";

export type SessionListItem = {
  id: string;
  cwd: string;
  /** 목록에 올릴 제목. 사람 이름 또는 첫 말에서 뽑은 제목. 둘 다 없으면 빈 문자열 — 화면이 '새 작업'으로 채운다. */
  displayName: string;
  /** 사람이 직접 붙인 이름이면 true. 자동 제목·빈 이름은 false. */
  named?: boolean;
  provider: string;
  model: string;
  /** 마지막으로 확인한 계정 기본 모델의 정식 id. 고른 모델과 스트림에서 본 모델이 둘 다 없을 때 목록 카드가 쓴다(표시 전용). */
  accountDefaultModel?: string;
  /** 스트림에서 마지막으로 본 실제 모델. 있으면 목록 카드가 이 값을 우선한다. */
  observedModel?: string;
  /** 목록 카드용 표시 이름. 서버가 모델 목록에서 찾았고, 비어 있으면 화면이 직접 번역한다. */
  modelLabel?: string;
  effort?: SessionEffort;
  /** provider가 마지막 턴에 실제로 적용했다고 알린 강도. 강도나 모델을 바꾸면 다음 턴까지 비운다. */
  observedEffort?: string;
  permissionMode: PermissionMode;
  /** 터미널 뷰가 열려 있으면 그 단계. */
  terminal?: TerminalPhase;
  status: DerivedStatus;
  createdAt: number;
  lastActivityAt?: number;
  /** 사람이 마지막으로 글을 보낸 시각. 사이드바 정렬 기준이다. 없으면 입력 전이다. */
  lastInputAt?: number;
  /** 작업 폴더가 원 폴더와 분리돼 있으면 true. */
  isolated?: boolean;
  /** 분리했을 때 원래 고른 폴더. 코어는 이 경로의 생성 수단을 모른다. */
  workspaceSource?: string;
  /** 복사본에 원 폴더로 아직 반영하지 않은 변경이 있다. */
  needsApply?: boolean;
  /** 원 폴더에 다른 변경이 있어 지금은 반영할 수 없다. */
  applyBlocked?: boolean;
  /** 마지막 사용자·모델 말의 짧은 미리보기. 없으면 빈 문자열. */
  preview?: string;
  /** 다음에 사람이 할 일. 없으면 옛 화면은 수명 점만 그린다. */
  attention?: SessionAttention;
  attentionKind?: SessionAttentionKind;
  /** 알림 본문과 같은 한 줄. */
  attentionPreview?: string;
  /** 사람을 기다리기 시작한 시각(ms). `waiting`일 때만 온다. */
  attentionSince?: number;
  /** 메인 턴이 끝난 뒤에도 뒤에서 도는 작업. 살아 있는 세션만 채운다. */
  backgroundTasks?: BackgroundTask[];
  /** provider가 뒤 작업 중지를 지원하고 중지할 작업이 있으면 true. */
  backgroundCanStop?: boolean;
  /** 이 세션 대화 통로가 마지막으로 따라잡은 시각. */
  lastViewedAt?: number;
  /** 보관한 시각(ms). 있으면 보관된 세션이다 — 대화·폴더는 그대로이고 새 대화만 막힌다. */
  archivedAt?: number;
  /** 한도 풀림을 기다리는 자동 재개 예약. `at`이나 `gaveUp`이 있을 때만 온다. */
  autoResume?: AutoResumePlan;
} & HandoffFields;

/** 인계서가 만들어진 방식. skeleton은 모델이 쓰지 못해 Aether가 기록에서 모은 것이고, review는 검토 맡기기가 만든 검토 요청 글이다. */
export type HandoffSource = "model" | "skeleton" | "review";
/** asking은 이전 세션 AI가 넘기기 전에 사람에게 물어 답을 기다리는 중이다. */
export type HandoffState = "writing" | "asking" | "waiting_limit" | "copy_ready";

/** 넘기기 작업(이전 세션 쪽). 저장 파일에도 이 모양으로 남는다. */
export type HandoffJob = {
  /** 사람이 적은 다음에 할 일(선택). */
  focus?: string;
  provider?: string;
  cwd?: string;
  copyOnly?: boolean;
  state: HandoffState;
  requestedAt: number;
  /** 지금까지 사람에게 물은 횟수. 없으면 0. */
  askRounds?: number;
  /** 더 묻지 말고 쓰라는 마지막 요청을 이미 보냈다. */
  forced?: true;
  /** 다른 컴퓨터(복사만) 결과이거나, 새 세션을 만들지 못했을 때 남긴 글. */
  result?: { text: string; source: HandoffSource; error?: string };
};

/** POST /api/sessions/:id/handoff 본문. 옛 화면이 보내는 purpose·includeMethod는 무시한다. */
export type HandoffRequestBody = {
  focus?: string;
  provider?: string;
  cwd?: string;
  copyOnly?: boolean;
  /** 한도에 막혀 있으면 기다리지 않고 기록으로 만든 초안으로 바로 넘긴다. */
  immediate?: boolean;
};

/** GET /api/sessions/:id/handoff 응답. 새 세션의 입력창 초안(incoming)과 복사 결과(result). */
export type HandoffInfo = {
  incoming?: { fromSessionId: string; fromName: string; text: string; source: HandoffSource };
  result?: NonNullable<HandoffJob["result"]>;
};

/** 목록·방·실시간 갱신에 실리는 넘기기 연결 정보. 모두 선택 필드다. */
export type HandoffFields = {
  /** 이 세션이 이어 받은 이전 세션. */
  handoffFrom?: string;
  /** 이 세션이 넘겨 준 다음 세션. 마지막 하나만 둔다. */
  handoffTo?: string;
  handoffState?: HandoffState;
  /** 입력창에 넣을 인계서가 아직 보내지지 않았다. */
  handoffDraftPending?: true;
};

/** 한도로 멈춘 세션을 풀릴 때 자동으로 이어 가는 예약. 세션마다 하나다. */
export type AutoResumePlan = {
  /** 실행할 동작. 문장 보내기, 또는 한도 때문에 미룬 인계서 쓰기. */
  action: { type: "send"; text: string } | { type: "handoff" };
  /** 다음 시도 시각(ms). 없으면 이미 보냈고 결과를 기다리는 중이거나 포기했다. */
  at?: number;
  /** 자동으로 보낸 횟수(0..3). */
  attempts: number;
  /** 사람 확인 필요(3번을 다 썼거나 보내지 못함). */
  gaveUp?: true;
  /** 서버 재시작으로 끊긴 턴. 저절로 보내지 않고 사람이 누르면 이어 간다. 값은 끊긴 시각(ms). */
  restartCutAt?: number;
  /** 사람이 직접 예약한 메시지. 자동 재개 전역 설정이 꺼져 있어도 예약 시각에 전송한다. */
  manual?: true;
};

/** 맡겨 두는 작업 대기열. 줄은 서버에 하나이고 한 번에 한 작업만 돈다. */
export type TaskQueueRun = "stopped" | "scheduled" | "running";
export type TaskQueueItemState = "waiting" | "running" | "done" | "failed" | "cut";
export type TaskQueueItem = {
  id: string;
  /** 미리 만들어 둔 작업 복사본 세션. 차례가 오면 text를 첫 글로 보낸다. */
  sessionId: string;
  text: string;
  state: TaskQueueItemState;
  addedAt: number;
  startedAt?: number;
  endedAt?: number;
  /** 끝난 이유. failed·cut일 때만 온다. */
  reason?: "restart" | "deadline" | "gone" | "send_failed" | "limit";
};
export type TaskQueueStopReason = "all_done" | "deadline" | "failures" | "limit" | "missed" | "manual";
export type TaskQueueResponse = {
  run: TaskQueueRun;
  /** 예약 시작 시각(ms). scheduled일 때만 온다. */
  startAt?: number;
  /** 전체 시간 상한이 닿는 시각(ms). */
  deadlineAt?: number;
  limitHours: number;
  limitChoices: number[];
  stopReason?: TaskQueueStopReason;
  items: TaskQueueItem[];
  maxItems: number;
};

/** 자동 재개 전역 설정. text는 비워 두면 기본 문장이 채워져 온다. */
export type AutoResumeSettings = { enabled: boolean; text: string; defaultText: string };

export type WorkspaceRoomKind = "dm";

export type WorkspaceRoom = {
  id: string; // dm:<세션 id>
  kind: WorkspaceRoomKind;
  title: string;
  sourceSessionId?: string;
  cwd?: string;
  provider?: string; // 표시 태그. 화면이 이 문자열로 분기하지 않음
  terminal?: TerminalPhase;
  status: DerivedStatus;
  attention?: SessionAttention;
  attentionKind?: SessionAttentionKind;
  attentionPreview?: string;
  attentionSince?: number;
  /** 메인 턴이 끝난 뒤에도 뒤에서 도는 작업. 살아 있는 세션만 채운다. */
  backgroundTasks?: BackgroundTask[];
  /** provider가 뒤 작업 중지를 지원하고 중지할 작업이 있으면 true. */
  backgroundCanStop?: boolean;
  lastViewedAt?: number;
  /** 보관한 시각(ms). 있으면 보관된 방이다. */
  archivedAt?: number;
  /** 한도 풀림을 기다리는 자동 재개 예약. `at`이나 `gaveUp`이 있을 때만 온다. */
  autoResume?: AutoResumePlan;
  lastActivityAt?: number;
  /** 사람이 마지막으로 글을 보낸 시각. 사이드바 정렬 기준이다. 없으면 입력 전이다. */
  lastInputAt?: number;
  preview?: string;
  asleep?: boolean;
} & HandoffFields;

export type WorkspaceListResponse = {
  contractVersion: number;
  rooms: WorkspaceRoom[];
  /** 옛 화면 호환. dm만. id = sourceSessionId. 새 화면은 이 배열을 방 목록으로 쓰지 않는다. */
  sessions: SessionListItem[];
};

/** `GET /api/presence/stream`이 처음 보내는 전 세션 스냅샷. */
export type PresenceSnapshot = {
  contractVersion: number;
  channels: PresenceSession[]; // id = dm:<세션 id>
  sessions: PresenceSession[]; // 옛 화면. dm만, id = sourceSessionId
};
/** 주의 통로가 실어 보내는 짧은 세션 칸. 대화 글자·도구 인자·카드 원문은 없다. */
export type PresenceSession = {
  id: string;
  terminal?: TerminalPhase;
  /** 목록 제목. 첫 턴 중에 요약 제목이 도착하면 이 칸으로 바뀐다. 비어 있으면 화면이 기본 문구를 쓴다. */
  displayName?: string;
  attention: SessionAttention;
  attentionKind?: SessionAttentionKind;
  attentionPreview?: string;
  attentionSince?: number;
  /** 메인 턴이 끝난 뒤에도 뒤에서 도는 작업. 살아 있는 세션만 채운다. */
  backgroundTasks?: BackgroundTask[];
  /** provider가 뒤 작업 중지를 지원하고 중지할 작업이 있으면 true. */
  backgroundCanStop?: boolean;
  lastActivityAt?: number;
  /** 사람이 마지막으로 글을 보낸 시각. 사이드바 정렬 기준이다. 없으면 입력 전이다. */
  lastInputAt?: number;
  preview?: string;
  status: DerivedStatus;
  lastViewedAt?: number;
  observedEffort?: string;
  /** 보관한 시각(ms). 보관·해제 때 이 칸이 바뀐 갱신이 흘러간다. */
  archivedAt?: number;
  /** 자동 재개 예약. 예약 문장(사람이 정한 짧은 문장)은 싣는다. `at`이나 `gaveUp`이 있을 때만 온다. */
  autoResume?: AutoResumePlan;
} & HandoffFields;

export type MutationHunk = {
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  lines: string[];
};
/** 한 승인 안에 들어 있는 파일 하나. 이전 본문은 승인 순간에 디스크에서 읽는다. */
export type MutationFile = {
  path: string;
  isCreate?: boolean;
};

/** 작업 폴더 파일 목록. 경로는 작업 폴더 기준 상대 경로이고 구분자는 `/`다. */
export type WorkspaceFilesResponse = { files: string[]; truncated: boolean };

/** 작업 폴더 파일 하나의 내용. redacted면 비밀 파일이라 내용 없음, binary면 글자 파일이 아님. */
export type WorkspaceFileResponse = { path: string; text?: string; truncated?: boolean; binary?: boolean; totalBytes?: number; redacted?: boolean };

export type MutationPreview = {
  kind: "edit" | "write" | "notebook" | "multiedit";
  path: string;
  before?: string | null;
  after?: string;
  hunks?: MutationHunk[];
  replaceAll?: boolean;
  isCreate?: boolean;
  /** 파일을 지우는 변경. */
  isDelete?: boolean;
  truncated?: boolean;
  totalBytes?: number;
  binary?: boolean;
  redacted?: boolean;
  inexact?: boolean;
  additions?: number;
  deletions?: number;
  /** 수정 조각이라 hunk의 줄 번호가 파일 안 위치가 아니다(검토함 diff). */
  fragment?: boolean;
  /** 전체 쓰기인데 수정 전 내용이 기록에 없어 전체를 추가로 보여 준다(검토함 diff). */
  beforeUnknown?: boolean;
  /** 복원은 이 목록을 따른다. 화면용 path 한 줄로 되돌리지 않는다. 목록이 없으면 `before`는 파일 전체여야 한다. */
  files?: MutationFile[];
};

export type PermissionRequest = {
  id: string;
  toolName: string;
  input: Record<string, unknown>;
  displayName?: string;
  title?: string;
  toolUseID: string;
  createdAt: number;
  description?: string;
  decisionReason?: string;
  blockedPath?: string;
  mutation?: MutationPreview;
  /** 도구 종류. 화면이 파일 변경 요청을 가려내는 데 쓴다. 옛 서버가 보낸 요청에는 없다. */
  toolKind?: ToolKind;
};

export type AetherQuestion = {
  question: string;
  header?: string;
  multiSelect?: boolean;
  options: { label: string; description?: string; preview?: string }[];
};

/** 브리프 질문지 한 문항. 모델이 상자에 넣은 JSON을 서버가 검사해 남긴 것이다. */
export type QuestionnaireQuestion = {
  id: string;
  text: string;
  kind: "single" | "multi" | "text" | "check";
  options?: { label: string; description?: string }[];
  recommended?: string | string[];
};

/** 카드로 고른 답 한 문항. 건너뛴 문항은 skipped만 있다. */
export type QuestionnaireAnswerValue = {
  skipped?: true;
  chosen?: string[];
  custom?: string;
  note?: string;
};

export type QuestionRequest = {
  id: string;
  toolUseID: string;
  questions: AetherQuestion[];
  createdAt: number;
  /** 이 질문 앞에 확정된 사용자용 설명. 없으면 카드만 그린다. */
  lead?: string;
};

/** 계획 검토 카드. 권한 카드·질문 카드와 다른 세 갈래다. */
export type PlanRequest = {
  id: string;
  planId: string;
  text: string;
  createdAt: number;
};

/**
 * SSE와 `GET /events`가 보내는 클라이언트 봉투.
 * 모델이 만든 것은 `events`로만 온다. 원본 `msg`는 타입에 없다.
 */
export type AetherEvent =
  | { seq: number; ts: number; kind: "agent"; events?: AgentEvent[] }
  | {
      seq: number;
      ts: number;
      kind: "user_msg";
      text: string;
      images?: UserImage[];
      documents?: UserDoc[];
      texts?: TextAttachment[];
      clientMessageId?: string;
      /** Aether가 대신 보낸 글(자동 재개). 없으면 사람이 쓴 글이다. */
      sentBy?: "aether";
      /** 넘기기로 이어 받은 첫 말이다. 값은 이전 세션 id. 화면은 접힌 카드로 그린다. */
      handoffFrom?: string;
      briefId?: string;
      /** 카드로 답한 질문지. 이 필드가 없으면 그 글은 채팅으로 질문지를 닫은 것이다. */
      questionnaireAnswer?: { id: string; answers: Record<string, QuestionnaireAnswerValue> };
      events?: AgentEvent[];
    }
  | {
      seq: number;
      ts: number;
      kind: "questionnaire";
      id: string;
      sourceSeq: number;
      sourcePart: number;
      questions?: QuestionnaireQuestion[];
      invalid?: true;
      error?: string;
      events?: AgentEvent[];
    }
  | { seq: number; ts: number; kind: "questionnaire_skipped"; id: string; events?: AgentEvent[] }
  | { seq: number; ts: number; kind: "permission_request"; req: PermissionRequest; events?: AgentEvent[] }
  | { seq: number; ts: number; kind: "permission_resolved"; id: string; decision: "allow" | "deny"; events?: AgentEvent[] }
  | { seq: number; ts: number; kind: "question_request"; req: QuestionRequest; events?: AgentEvent[] }
  | { seq: number; ts: number; kind: "question_resolved"; id: string; answered: boolean; answers?: string[][]; events?: AgentEvent[] }
  | { seq: number; ts: number; kind: "plan_request"; req: PlanRequest; events?: AgentEvent[] }
  | {
      seq: number;
      ts: number;
      kind: "plan_resolved";
      id: string;
      decision: "approve" | "revise" | "cancel";
      events?: AgentEvent[];
    }
  | {
      seq: number;
      ts: number;
      kind: "status";
      status: "completed" | "crashed" | "interrupted";
      error?: string;
      events?: AgentEvent[];
    }
  | {
      seq: number;
      ts: number;
      kind: "command_operation";
      operationId: string;
      state: "started" | "completed" | "failed";
      detail: string;
      blocksInput: boolean;
      events?: AgentEvent[];
    }
  | {
      seq: number;
      ts: number;
      kind: "notice";
      notice: "resumed" | "no_context" | "auth_expired" | "distill_model" | "permission_lowered" | "terminal_started" | "terminal_ended" | "workspace_setup" | "workspace_setup_failed";
      detail?: string;
      events?: AgentEvent[];
    }
  | { seq: number; ts: number; kind: "ctx"; totalTokens: number; maxTokens: number; events?: AgentEvent[] };

/**
 * 이전 페이지 응답.
 * oldestSeq는 덧붙이기 전, 서버가 읽은 페이지의 첫 순번이다.
 * 읽은 페이지가 비면 요청의 before다.
 */
export type EventsPageResponse = {
  events: AetherEvent[];
  hasOlder: boolean;
  oldestSeq: number;
};

/** 숨긴 구간의 사건. 앞에서부터 한도까지만 싣고 넘치면 truncated다. */
export type HiddenEventsResponse = { events: EventsPageResponse["events"]; truncated: boolean };

/** 서버 정보(읽기 전용). 비밀값은 싣지 않는다. */
/** 설정 > 서버 정보의 「폰에서 쓰기」 상태. unsupported면 화면에 보이지 않는다. */
export type RemoteAccessResponse = {
  state: "unsupported" | "noTailscale" | "offline" | "off" | "consent" | "on" | "conflict";
  /** 직접 실행할 때 쓰는 명령. */
  command: string;
  url?: string;
  consentUrl?: string;
  error?: string;
};

export type ServerInfoResponse = {
  version: string;
  dataDir: string;
  port: number;
  authMode: "off" | "tailscale" | "password";
  projectRoot: string;
  /** 사용 조건 주소. 배포 주소 없이 만든 빌드는 빈 문자열이다. */
  termsUrl: string;
  /** 작업 폴더 허용 루트. 설정했을 때만 있다(없으면 제한 없음). */
  allowedRoots?: string[];
};

/** 지금 설정에서 계산한 외부 연결 현황(GET /api/system/network-policy). 주소·토픽·토큰 값은 싣지 않는다. */
export type NetworkPolicyResponse = {
  telemetry: false;
  updateCheck: { enabled: boolean; host?: string };
  webPush: { enabled: boolean };
  externalNotify: { webhook: boolean; ntfy: boolean; includeBody: boolean };
  /** unknown이면 상태를 확인하지 못한 것이다(이때 tailscale은 false). */
  remoteAccess: { tailscale: boolean; unknown?: true };
  /** 등록된 AI 서비스의 표시 이름. */
  providers: string[];
  /** 이 서버가 중계하는 다른 Aether 서버. 토큰·비밀번호는 싣지 않는다. */
  remoteServers?: { count: number; hosts: string[] };
};

/** 등록한 원격 Aether 서버의 상태. auth_required는 저장한 로그인이 더는 통하지 않아 다시 로그인해야 하는 상태다. */
export type RemoteServerStatus = "online" | "offline" | "auth_required" | "unknown";
/** 원격 서버 한 줄. 토큰은 절대 싣지 않고 저장돼 있는지만 알린다. */
export type RemoteServerView = {
  id: string;
  name: string;
  url: string;
  authMode?: "off" | "tailscale" | "password";
  version?: string;
  status: RemoteServerStatus;
  /** 사람의 확인을 기다리는 세션 수. */
  waitingCount: number;
  runningCount: number;
  lastCheckedAt?: number;
  error?: string;
  hasToken: boolean;
};
/** GET /api/remotes. selfName은 지금 화면을 준 주 서버의 이름. */
export type RemoteServersResponse = { selfName: string; servers: RemoteServerView[] };
/** POST /api/remotes. password는 원격 로그인에 한 번만 쓰고 저장하지 않는다. */
export type CreateRemoteServerRequest = { name?: string; url: string; password?: string };
/** PATCH /api/remotes/:id. */
export type UpdateRemoteServerRequest = { name?: string; url?: string; password?: string };

/** 새 버전 확인 결과(GET /api/system/update). enabled=false면 나머지는 비어 있다. */
export type UpdateStatusResponse = {
  enabled: boolean;
  current: string;
  latest?: string;
  available: boolean;
  /** 내려받기 페이지 주소(설정의 updateUrl). 원격 응답의 값을 쓰지 않는다. */
  pageUrl?: string;
  notes?: string;
  checkedAt?: string;
  /** 앱 안에서 바로 설치할 수 있는 설치본인가. false면 다운로드 페이지로 안내한다. */
  canInstall: boolean;
  install: UpdateInstallState;
  /** 지난 업데이트가 실패해 이전 버전으로 되돌렸으면 실패한 버전. */
  rolledBackVersion?: string;
  /** 지금 작업 중인 세션 수(응답을 기다리는 세션 포함). 관리 앱이 세는 값과 같다. */
  runningSessions: number;
};

/** 앱 안 업데이트가 실패한 이유. network=받기 실패, signature=서명 또는 내용이 맞지 않음, verify=파일 크기나 지문이 다름, disk=저장 실패, backup=DB 백업 실패, handoff=설치 시작 실패. */
export type UpdateInstallFailure = "network" | "signature" | "verify" | "disk" | "backup" | "handoff";
export type UpdateInstallState =
  | { phase: "idle" }
  | { phase: "checking" }
  /** 작업이 끝나면 업데이트하기로 예약하고 기다리는 중. */
  | { phase: "waiting_idle"; version: string }
  | { phase: "downloading"; version: string; received: number; total: number }
  | { phase: "installing"; version: string }
  | { phase: "failed"; version?: string; reason: UpdateInstallFailure };

export type ServerLogLevel = "log" | "warn" | "error";
export type ServerLogEntry = { t: string; level: ServerLogLevel; msg: string };
export type ServerLogResponse = { entries: ServerLogEntry[] };

/** DB 백업 한 건. id는 백업 폴더 안의 파일 이름이며 복원 예약의 열쇠로만 쓴다. */
export type BackupItem = { id: string; kind: "manual" | "beforeRestore"; createdAt: string; sizeBytes: number };
/** DB 파일 크기(바이트). freelistBytes는 지운 행이 남긴 빈 공간, totalBytes는 전체 페이지 크기다. */
export type DbStats = { dbBytes: number; walBytes: number; freelistBytes: number; totalBytes: number };
/** DB 정리 결과. before·after는 메인 DB 파일 크기다. */
export type DbVacuumResponse = { beforeBytes: number; afterBytes: number; stats: DbStats };
/** 복원이 실패한 이유. missing=백업 파일 없음, corrupt=손상됐거나 Aether DB가 아님, inUse=다른 프로그램이 DB를 열고 있음, io=파일 읽기·쓰기 실패. */
export type RestoreFailCode = "missing" | "corrupt" | "inUse" | "io";
/** 지난 복원 시도의 결과. 서버가 시작될 때 한 번 적용하고 남긴다. */
export type RestoreResult = { ok: boolean; id: string; at: string; code?: RestoreFailCode; detail?: string; safetyId?: string };
export type RestoreStatus = { pending: { id: string; requestedAt: string } | null; last: RestoreResult | null };
export type BackupListResponse = RestoreStatus & { items: BackupItem[]; running: boolean; keep: number };

/**
 * 로그인·패스키 로그인·비밀번호 변경·다른 기기 로그아웃·토큰 갱신(POST /api/auth/refresh)의 성공 응답.
 * 웹은 HttpOnly 쿠키만 쓰므로 token이 없다. 요청 머리글 `X-Aether-Token-Response: 1`을 보낸 비브라우저 클라이언트에만
 * Bearer용 액세스 토큰(token, 15분)과 리프레시 토큰(refreshToken, 30일, 쓸 때마다 새것으로 바뀐다)을 준다.
 */
export type ChangePasswordResponse = { ok: true; token?: string; refreshToken?: string };
/** Bearer 토큰을 응답으로 받으려는 비브라우저 클라이언트가 보내는 머리글. */
export const TOKEN_RESPONSE_HEADER = "X-Aether-Token-Response";
/** 쿠키를 못 쓰는 비브라우저 클라이언트가 POST /api/auth/refresh·logout에 리프레시 토큰을 싣는 머리글. 쿠키가 있으면 쿠키만 본다. */
export const REFRESH_TOKEN_HEADER = "X-Aether-Refresh-Token";

/**
 * 패스키(WebAuthn) API. 모두 password 모드 전용이고, 비밀번호 로그인·재확인은 항상 함께 남는다.
 * 실패 code: passkey_unsupported_origin(400, IP 주소 등 패스키를 쓸 수 없는 주소), passkey_failed(401, 검증 실패·만료·재사용된 challenge),
 * passkey_limit(409, 등록 상한 20개), passkey_not_found(404).
 */
export type PasskeyStatusResponse = { available: boolean; supportedOrigin: boolean };
/** 등록된 패스키 한 줄. 시각은 ms. 공개키는 담지 않는다. */
export type PasskeyItem = { id: string; name: string; rpId: string; createdAt: number; lastUsedAt?: number };
export type PasskeyListResponse = { passkeys: PasskeyItem[] };
/** WebAuthn 옵션·응답의 JSON 모양(바이너리는 base64url 문자열). 표준 PublicKeyCredential*OptionsJSON과 같다. */
export type PasskeyDescriptorJSON = { id: string; type: "public-key"; transports?: string[] };
export type PasskeyCreationOptionsJSON = {
  challenge: string;
  rp: { id?: string; name: string };
  user: { id: string; name: string; displayName: string };
  pubKeyCredParams: { type: "public-key"; alg: number }[];
  timeout?: number;
  excludeCredentials?: PasskeyDescriptorJSON[];
  authenticatorSelection?: { authenticatorAttachment?: string; residentKey?: string; requireResidentKey?: boolean; userVerification?: string };
  attestation?: string;
  extensions?: Record<string, unknown>;
};
export type PasskeyRequestOptionsJSON = {
  challenge: string;
  rpId?: string;
  allowCredentials?: PasskeyDescriptorJSON[];
  userVerification?: string;
  timeout?: number;
  extensions?: Record<string, unknown>;
};
/** POST /api/auth/passkeys/register/options 요청 { name? } 의 응답. */
export type PasskeyRegisterOptionsResponse = { challengeId: string; options: PasskeyCreationOptionsJSON };
/** POST /api/auth/passkey/login/options, POST /api/auth/reauth/passkey/options 의 응답. */
export type PasskeyAuthOptionsResponse = { challengeId: string; options: PasskeyRequestOptionsJSON };
export type PasskeyRegistrationCredentialJSON = {
  id: string;
  rawId: string;
  type: "public-key";
  response: { clientDataJSON: string; attestationObject: string; transports?: string[] };
  clientExtensionResults: Record<string, unknown>;
  authenticatorAttachment?: string;
};
export type PasskeyAssertionCredentialJSON = {
  id: string;
  rawId: string;
  type: "public-key";
  response: { clientDataJSON: string; authenticatorData: string; signature: string; userHandle?: string };
  clientExtensionResults: Record<string, unknown>;
  authenticatorAttachment?: string;
};
/** POST /api/auth/passkeys/register/verify 요청. 응답은 PasskeyRegisterResponse. */
export type PasskeyRegisterVerifyRequest = { challengeId: string; credential: PasskeyRegistrationCredentialJSON };
export type PasskeyRegisterResponse = { ok: true; passkey: PasskeyItem };
/** POST /api/auth/passkey/login/verify(응답 ChangePasswordResponse)와 POST /api/auth/reauth/passkey/verify(응답 ReauthResponse) 요청. */
export type PasskeyAuthVerifyRequest = { challengeId: string; credential: PasskeyAssertionCredentialJSON };

/** 고위험 작업 전 비밀번호 재확인 상태(GET /api/auth/reauth). required=false면 이 모드는 재확인이 없다. */
export type ReauthStatusResponse = { required: boolean; verified: boolean; expiresAt?: number };
/** 재확인 성공(POST /api/auth/reauth). expiresAt(ms)까지 고위험 작업이 열린다. */
export type ReauthResponse = { ok: true; expiresAt: number };

/** 잠금화면 알림 미리보기 숨기기(GET·PUT /api/push/privacy). */
export type PushPrivacySetting = { hidePreview: boolean };

/** 외부 알림 출구 설정. 응답에는 비밀값 대신 저장 여부(hasSecret)만 담는다. */
export type NotifyChannelName = "webhook" | "ntfy";
export type NotifyChannelsView = {
  webhook: { enabled: boolean; url: string; secretHeaderName: string; hasSecret: boolean; includeBody: boolean };
  ntfy: { enabled: boolean; serverUrl: string; topic: string; hasSecret: boolean; includeBody: boolean };
};
/** 저장 요청. 비밀값 칸이 없으면 저장된 값을 유지하고, 빈 문자열이면 지운다. */
export type NotifyChannelsInput = {
  webhook: { enabled: boolean; url: string; secretHeaderName: string; secretHeaderValue?: string; includeBody: boolean };
  ntfy: { enabled: boolean; serverUrl: string; topic: string; token?: string; includeBody: boolean };
};
export type NotifyChannelTestResponse = { ok: boolean; reason?: string };

/** 로그인한 기기 한 줄. 시각은 ms. 접속 주소는 위조될 수 있어 담지 않는다. */
export type AuthDevice = { id: string; issuedAt: number; lastSeenAt?: number; userAgent?: string; current: boolean };
export type AuthDevicesResponse = { devices: AuthDevice[] };

/** 배경 작업(검색 결과 요약·세션 제목 요약)에 쓸 AI 서비스와 모델 설정. null은 현재 세션과 같음 / 자동 선택. */
export type BackgroundModelSetting = {
  provider: string | null;
  model: string | null;
};

/** 선택한 AI 서비스에서 배경 작업에 고를 수 있는 모델 목록. */
export type BackgroundModelChoicesResponse = {
  models: ModelInfo[];
};
