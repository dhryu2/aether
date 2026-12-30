import { isExpectedClientError, reportClientError, markErrorReported } from './errorReporting'
// REST 호출. 응답 모양은 shared/http.ts · shared/brain.ts. 모든 경로 /api.
import type {
  AetherEvent,
  UserImage,
  UserDoc,
  TextAttachment,
  QueuedMessage,
  QueueState,
  ModelInfo,
  PermissionPolicy,
  PermissionRequest,
  ProvidersResponse,
  AccountUsageResponse,
  ProviderAvailabilityResponse,
  ProviderCredentialsResponse,
  CredentialMode,
  CredentialState,
  RememberedModelsResponse,
  QuestionnaireAnswerValue,
  WorkspaceListResponse,
  SlashCommandInfo,
  CommandExecutionResult,
  UsageResponse,
  FsListing,
  FsPlaces,
  BackgroundModelSetting,
  BackgroundModelChoicesResponse,
} from './types'
import type { CompactedSession, DeletedSessionRow, SearchHit } from './brain'
import type { FileConflictsResponse, FileTraceResponse, ProjectRecapResponse, ReviewRequestBody, ReviewRequestResponse, SessionDecisionsResponse, TurnFileDiffResponse, TurnReceiptResponse } from '@shared/brain'
import type { ProjectCommandsResponse, ProjectCommandsSaveBody, ProjectChangesResponse, ProjectFileDiffResponse, ProjectGitActionResponse, ProjectListResponse, ProjectNotesResponse, ProjectNotesSaveBody, ProjectTreeResponse, ProjectBranchesResponse, ProjectCheckoutBody, ProjectPushBody, ProjectPushResponse, ProjectPrResponse, ProjectPrCreateBody, ProjectPrCreateResponse, ProjectCiLogResponse, WorktreeSetup, WorktreeSetupResponse } from '@shared/project'
import type { WorkspaceFileResponse, WorkspaceFilesResponse, PermissionMode, PermissionModesResponse, AutoResumePlan, AutoResumeSettings, HandoffInfo, HandoffRequestBody, BackupItem, BackupListResponse, DbStats, DbVacuumResponse, AuthDevicesResponse, ChangePasswordResponse, EventsPageResponse, HiddenEventsResponse, HiddenRangeSummary, ServerInfoResponse, NetworkPolicyResponse, ServerLogLevel, RemoteAccessResponse, ServerLogResponse, UpdateStatusResponse, TerminalStopResponse, ServerTerminalStatusResponse, ServerTerminalStartResponse, ReauthResponse, ReauthStatusResponse, PushPrivacySetting, NotifyChannelName, NotifyChannelsView, NotifyChannelsInput, NotifyChannelTestResponse, PasskeyStatusResponse, PasskeyListResponse, PasskeyAuthOptionsResponse, PasskeyAuthVerifyRequest, PasskeyRegisterOptionsResponse, PasskeyRegisterVerifyRequest, PasskeyRegisterResponse, RewindPreviewResponse, CustomAcpAgent, CustomAcpAgentsResponse, CreateCustomAcpAgentRequest } from '@shared/http'
import type { CreateRemoteServerRequest, RemoteServersResponse, RemoteServerView, UpdateRemoteServerRequest } from '@shared/http'
import type { ErrorGroupDetailResponse, ErrorGroupListResponse, ErrorLogPeriod, ErrorLogSource } from '@shared/errors'
import { authHeaders } from './clientAuth'
import { requestReauth } from './reauth'
import { getActiveRemoteId, isHubPath, resolveApiUrl, setActiveRemoteId } from './remoteTarget'
import { markSessionFresh, refreshOrExpire } from './sessionRefresh'

export const REQUEST_TIMEOUT_DEFAULT_MS = 30_000
export const REQUEST_TIMEOUT_MAX_MS = 300_000

/**
 * fetch 대기 상한. 작은 JSON은 30초(FE-05: pendingSend 영구 고착 차단).
 * 이미지 첨부는 base64 JSON이 수 MB라, 30초면 업로드 도중에 클라이언트가 끊는다.
 * 본문 길이를 10바이트/ms(≈10KB/s)로 환산해 늘리고 5분에서 자른다.
 */
export function requestTimeoutMs(body: unknown, overrideMs?: number): number {
  if (typeof overrideMs === 'number' && Number.isFinite(overrideMs) && overrideMs > 0) return overrideMs
  const n = typeof body === 'string' ? body.length : 0
  return Math.min(REQUEST_TIMEOUT_MAX_MS, Math.max(REQUEST_TIMEOUT_DEFAULT_MS, REQUEST_TIMEOUT_DEFAULT_MS + Math.ceil(n / 10)))
}

export class RequestTimeoutError extends Error {
  override name = 'RequestTimeoutError'
  readonly errorOrigin = 'external_environment'
  constructor() {
    super('request timeout')
  }
}

function isAbortError(e: unknown): boolean {
  return typeof e === 'object' && e !== null && (e as { name?: unknown }).name === 'AbortError'
}

/** REST와 직접 여는 스트림이 같은 네트워크 판정을 쓴다. 오류 문구 규칙은 이 경계에만 둔다. */
export function classifyTransportError(e: unknown): unknown {
  const error = e
  const network = (e instanceof DOMException && e.name === 'NetworkError') ||
    (e instanceof TypeError && /failed to fetch|fetch failed|load failed|networkerror|network request failed/i.test(e.message))
  if (error && typeof error === 'object' && network) {
    markErrorReported(error)
    return Object.assign(error, { errorOrigin: 'external_environment' })
  }
  return error
}

/** 직접 fetch하는 화면도 서버의 기록 완료·정상 거절 표시를 그대로 재사용한다. */
export function reportApiResponseError(err: Error, res: Response) {
  const origin = res.headers.get('X-Aether-Error-Origin')
  if (res.headers.get('X-Aether-Error-Recorded') === '1' || res.status < 500 || origin === 'external_environment' || origin === 'user_action') markErrorReported(err)
  else reportClientError(err, { component: 'api', operation: 'api.response', request_id: res.headers.get('X-Request-Id') ?? undefined })
}

const decodeFailures = new Set<string>()

// hub: 보고 있는 서버와 상관없이 주 서버로 보낸다(고정 경로가 아닌데 주 서버 것이어야 하는 요청).
type ReqInit = Omit<RequestInit, 'signal'> & { timeoutMs?: number; hub?: boolean }

/** 요청 대상(서버)은 여기서 한 번만 정한다. 갱신·재확인 뒤의 재시도도 같은 곳으로 간다. */
function routed<T>(url: string, hub: boolean | undefined, run: (target: string) => Promise<T>): Promise<T> {
  if (hub || isHubPath(url)) return run(url)
  const remote = getActiveRemoteId()
  // 서버를 바꾼 뒤 도착한 옛 서버의 응답은 영원히 끝내지 않는다. 옛 await 체인이 새 서버에 이어서 요청하는 일도 함께 막는다.
  const unlessSwitched = <V>(done: () => V) => (getActiveRemoteId() === remote ? done() : new Promise<never>(() => {}))
  return run(resolveApiUrl(url, remote)).then((v) => unlessSwitched(() => v), (e) => unlessSwitched(() => { throw e }))
}

// 로그인·갱신 요청 자체의 401은 "인증 만료"가 아니므로 갱신을 시도하지 않는다.
const NO_REFRESH_PREFIXES = ['/api/auth/login', '/api/auth/refresh', '/api/auth/passkey/login/']

/** 401이면 쿠키를 한 번 갱신하고 원래 요청을 딱 한 번만 다시 보낸다. 다시 보낸 결과는 그대로 돌려준다. */
async function reqRefreshing<T>(url: string, init?: ReqInit): Promise<T> {
  try {
    return await reqOnce<T>(url, init)
  } catch (e) {
    if ((e as { status?: number })?.status !== 401 || NO_REFRESH_PREFIXES.some((p) => url.startsWith(p))) throw e
    if (typeof ReadableStream !== 'undefined' && init?.body instanceof ReadableStream) throw e // 스트림 본문은 다시 보낼 수 없다
    if ((await refreshOrExpire()) !== 'ok') throw e
    return reqOnce<T>(url, init)
  }
}

/**
 * 재확인 창 전용 요청. 재확인 창이 떠 있는 동안 액세스가 만료되면 인증 관문이 코드 없는 401을 준다 — 그때만 갱신하고 한 번 다시 보낸다.
 * 코드가 있는 401(틀린 비밀번호·패스키 실패)은 "틀림"이므로 갱신도 재전송도 하지 않는다(시도 횟수가 두 배가 되지 않게). 재확인 창은 다시 띄우지 않는다.
 */
function reqReauth<T>(url: string, init?: ReqInit): Promise<T> {
  return routed(url, init?.hub, (target) => reqReauthAt<T>(target, init))
}

async function reqReauthAt<T>(url: string, init?: ReqInit): Promise<T> {
  try {
    return await reqOnce<T>(url, init)
  } catch (e) {
    const err = e as { status?: number; code?: string }
    if (err?.status !== 401 || err.code || (await refreshOrExpire()) !== 'ok') throw e
    return reqOnce<T>(url, init)
  }
}

/** 고위험 API가 재확인을 요구하면 창을 한 번 띄우고, 통과하면 원래 요청을 딱 한 번만 다시 보낸다. */
function req<T>(url: string, init?: ReqInit): Promise<T> {
  return routed(url, init?.hub, (target) => reqGuarded<T>(target, init))
}

async function reqGuarded<T>(url: string, init?: ReqInit): Promise<T> {
  try {
    return await reqRefreshing<T>(url, init)
  } catch (e) {
    const err = e as { status?: number; code?: string }
    if (err?.status !== 403 || err.code !== 'reauth_required') throw e
    if (!(await requestReauth())) throw e
    return reqRefreshing<T>(url, init)
  }
}

async function reqOnce<T>(url: string, init?: ReqInit): Promise<T> {
  // 타임아웃 — 네트워크 무응답 시 fetch가 영원히 await되어 send()의 pendingSend가 영구 고착되는 것 차단(FE-05).
  const ctrl = new AbortController()
  const timeoutMs = requestTimeoutMs(init?.body, init?.timeoutMs)
  const to = setTimeout(() => ctrl.abort(), timeoutMs)
  let res: Response
  try {
    const { timeoutMs: _timeoutMs, hub: _hub, headers: initHeaders, ...rest } = init ?? {}
    void _timeoutMs
    void _hub
    const headers: Record<string, string> = {
      ...authHeaders(),
      ...(rest.body ? { 'Content-Type': 'application/json' } : {}),
    }
    if (initHeaders) {
      const h = new Headers(initHeaders)
      h.forEach((v, k) => {
        headers[k] = v
      })
    }
    res = await fetch(url, {
      credentials: 'same-origin',
      ...rest,
      headers,
      signal: ctrl.signal,
    })
  } catch (e) {
    const error = isAbortError(e) ? new RequestTimeoutError() : classifyTransportError(e)
    reportClientError(error, { component: 'api', operation: 'api.transport' })
    throw error
  } finally {
    clearTimeout(to)
  }
  if (!res.ok) {
    let body: { error?: string; expected?: number; code?: string } | null
    try {
      body = (await res.json()) as { error?: string; expected?: number; code?: string }
    } catch {
      // JSON이 아닌 실패 응답은 HTTP 상태 번호와 상태 문구를 그대로 표시한다.
      body = null
    }
    const detail = body?.error ?? ''
    const err = new Error(detail || `${res.status} ${res.statusText}`) as Error & { status?: number; expected?: number; code?: string }
    err.status = res.status
    const retryAfter = Number(res.headers.get('Retry-After'))
    if (Number.isFinite(retryAfter) && retryAfter > 0) (err as Error & { retryAfter?: number }).retryAfter = retryAfter // 429일 때 다시 시도할 수 있는 초
    const code = body?.code ?? res.headers.get('X-Aether-Code') // HEAD는 본문이 없어 헤더로 온다
    if (typeof code === 'string') err.code = code // 서버가 거절 사유를 코드로 줄 때(터미널 전환 등)
    if (typeof body?.expected === 'number') err.expected = body.expected // 입력 순번이 어긋났을 때 서버가 기대하는 순번
    reportApiResponseError(err, res)
    throw err
  }
  const resource = `${init?.method ?? 'GET'} ${url.split('?')[0]}`
  try {
    const body = res.status === 204 || init?.method === 'HEAD' ? (undefined as T) : ((await res.json()) as T)
    decodeFailures.delete(resource)
    return body
  } catch (e) {
    const error = classifyTransportError(e)
    if (!decodeFailures.has(resource)) {
      reportClientError(error, { component: 'api', operation: 'web.response.decode', request_id: res.headers.get('X-Request-Id') ?? undefined })
      // 같은 응답 경로의 손상이 이어지면 첫 건만 기록하고 성공 때 해제한다.
      if (!isExpectedClientError(error)) {
        if (decodeFailures.size >= 1000) decodeFailures.delete(decodeFailures.values().next().value!)
        decodeFailures.add(resource)
      }
    } else if (error && typeof error === 'object') markErrorReported(error)
    throw error
  }
}

export const api = {
  health: () => req<{ ok: boolean; version?: string; auth?: 'off' | 'tailscale' | 'password'; setup?: boolean }>('/api/health'),
  // 첫 설정 서버 전용. 평소 서버에는 없다(404).
  setupDefaults: () => req<{ port: number; dataDir: string; projectRoot: string; termsUrl: string }>('/api/setup/defaults'),
  setupPickFolder: () => req<{ path: string | null }>('/api/setup/pick-folder', { method: 'POST' }),
  setupComplete: (body: { terms: boolean; password: string; port: number; dataDir: string; projectRoot: string }) =>
    req<{ ok: true; port: number }>('/api/setup/complete', { method: 'POST', body: JSON.stringify(body) }),
  // 로그아웃하면 다음 로그인은 주 서버에서 시작한다.
  logout: () => req<unknown>('/api/auth/logout', { method: 'POST' }).then((r) => { setActiveRemoteId(null); return r }),
  // 원격 서버 관리. 늘 주 서버가 답한다. 등록·수정은 원격에 로그인하느라 오래 걸릴 수 있다.
  getRemotes: () => req<RemoteServersResponse>('/api/remotes'),
  addRemote: (body: CreateRemoteServerRequest) =>
    req<RemoteServerView>('/api/remotes', { method: 'POST', timeoutMs: 45_000, body: JSON.stringify(body) }),
  updateRemote: (id: string, body: UpdateRemoteServerRequest) =>
    req<RemoteServerView>(`/api/remotes/${encodeURIComponent(id)}`, { method: 'PATCH', timeoutMs: 45_000, body: JSON.stringify(body) }),
  deleteRemote: (id: string) => req<{ ok: true }>(`/api/remotes/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  checkRemote: (id: string) => req<RemoteServerView>(`/api/remotes/${encodeURIComponent(id)}/check`, { method: 'POST' }),
  login: (password: string) =>
    req<{ ok: true }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ password }),
    }).then((r) => { markSessionFresh(); return r }),
  // 브라우저의 푸시 구독은 하나뿐이라 늘 주 서버에 맺는다. 원격 키로 다시 구독하면 주 서버 알림이 끊긴다.
  pushVapid: () => req<{ vapidPublic?: string }>('/api/push/vapid', { hub: true }),
  pushPrivacy: () => req<PushPrivacySetting>('/api/push/privacy'),
  setPushPrivacy: (hidePreview: boolean) =>
    req<PushPrivacySetting>('/api/push/privacy', { method: 'PUT', body: JSON.stringify({ hidePreview }) }),
  notifyChannels: () => req<NotifyChannelsView>('/api/notify-channels'),
  putNotifyChannels: (body: NotifyChannelsInput) =>
    req<NotifyChannelsView>('/api/notify-channels', { method: 'PUT', body: JSON.stringify(body) }),
  testNotifyChannel: (channel: NotifyChannelName) =>
    req<NotifyChannelTestResponse>('/api/notify-channels/test', { method: 'POST', body: JSON.stringify({ channel }) }),
  // 재확인 창 전용 — 재확인 요청 자체는 창을 다시 띄우지 않도록 reqReauth를 쓴다.
  reauth: (password: string) => reqReauth<ReauthResponse>('/api/auth/reauth', { method: 'POST', body: JSON.stringify({ password }) }),
  reauthStatus: () => req<ReauthStatusResponse>('/api/auth/reauth'),

  // 오류 기록 조회(설정 > 점검). 목록은 지문별 묶음, 상세는 묶음 하나의 최근 행.
  errorGroups: (q: { since: ErrorLogPeriod; source: ErrorLogSource; cursor?: string }) =>
    req<ErrorGroupListResponse>('/api/errors?' + new URLSearchParams({ since: q.since, source: q.source, ...(q.cursor ? { cursor: q.cursor } : {}) })),
  errorGroup: (fingerprint: string, q: { since: ErrorLogPeriod; source: ErrorLogSource }) =>
    req<ErrorGroupDetailResponse>(`/api/errors/${encodeURIComponent(fingerprint)}?` + new URLSearchParams(q)),

  // UI 언어 통지 — 서버가 LLM 프롬프트·푸시 알림을 이 언어로 생성하도록 동기화. 단일사용자라 서버 전역 로케일.
  // 자동 재개(한도가 풀리면 이어 가기). 옛 서버에는 없어 404가 올 수 있다 — 호출하는 쪽이 견딘다.
  getAutoResumeSettings: () => req<AutoResumeSettings>('/api/auto-resume'),
  putAutoResumeSettings: (patch: { enabled?: boolean; text?: string }) =>
    req<AutoResumeSettings>('/api/auto-resume', { method: 'PUT', body: JSON.stringify(patch) }),
  // 검색 결과 요약 스위치. 검색이 꺼진 서버에는 라우트가 없어 404가 온다 — 호출하는 쪽이 견딘다.
  getSearchSummary: () => req<{ enabled: boolean }>('/api/search/summary-setting'),
  putSearchSummary: (enabled: boolean) =>
    req<{ enabled: boolean }>('/api/search/summary-setting', { method: 'PUT', body: JSON.stringify({ enabled }) }),
  // 세션 제목 자동 요약 스위치.
  getTitleSummary: () => req<{ enabled: boolean }>('/api/title-summary'),
  putTitleSummary: (enabled: boolean) =>
    req<{ enabled: boolean }>('/api/title-summary', { method: 'PUT', body: JSON.stringify({ enabled }) }),
  // 배경 요약(검색 결과 요약·세션 제목 요약) 서비스·모델 선택. 옛 서버에는 없어 404가 올 수 있다 — 호출하는 쪽이 견딘다.
  getBackgroundModel: () => req<BackgroundModelSetting>('/api/background-model'),
  putBackgroundModel: (body: BackgroundModelSetting) =>
    req<BackgroundModelSetting>('/api/background-model', { method: 'PUT', body: JSON.stringify(body) }),
  backgroundModelChoices: (provider: string) =>
    req<BackgroundModelChoicesResponse>('/api/background-model/models?' + new URLSearchParams({ provider })),
  // 쉬는 세션 잠재우기 대기 시간(분, 0은 끔). 서버가 허용한 값만 받는다.
  getIdleSleep: () => req<{ minutes: number; choices: number[] }>('/api/idle-sleep'),
  putIdleSleep: (minutes: number) =>
    req<{ minutes: number; choices: number[] }>('/api/idle-sleep', { method: 'PUT', body: JSON.stringify({ minutes }) }),
  scheduleAutoResume: (id: string, body: { at: number; text: string }) =>
    req<{ autoResume: AutoResumePlan }>(`/api/sessions/${id}/auto-resume`, { method: 'POST', body: JSON.stringify(body) }),
  editAutoResume: (id: string, patch: { at?: number; text?: string }) =>
    req<{ autoResume: AutoResumePlan }>(`/api/sessions/${id}/auto-resume`, { method: 'PUT', body: JSON.stringify(patch) }),
  cancelAutoResume: (id: string) => req<{ ok: true }>(`/api/sessions/${id}/auto-resume`, { method: 'DELETE' }),

  // 다음 작업으로 넘기기. 옛 서버에는 없어 404가 올 수 있다 — 호출하는 쪽이 견딘다.
  startHandoff: (id: string, body: HandoffRequestBody) =>
    req<{ state: 'writing' | 'waiting_limit' | 'done' }>(`/api/sessions/${id}/handoff`, { method: 'POST', body: JSON.stringify(body) }),
  getHandoff: (id: string) => req<HandoffInfo>(`/api/sessions/${id}/handoff`),
  clearHandoff: (id: string) => req<{ ok: true }>(`/api/sessions/${id}/handoff`, { method: 'DELETE' }),

  // 화면 언어의 정본은 주 서버다. 원격을 봤다고 화면 언어가 바뀌면 안 된다.
  getLocale: () => req<{ locale: 'ko' | 'en' }>('/api/locale', { hub: true }),
  setLocale: (locale: 'ko' | 'en', hub?: boolean) => req<{ ok: true }>('/api/locale', { method: 'POST', body: JSON.stringify({ locale }), hub }),

  systemInfo: () => req<ServerInfoResponse>('/api/system/info'),
  networkPolicy: () => req<NetworkPolicyResponse>('/api/system/network-policy'),
  /** 내려받기 전에 재확인만 받는다. 파일은 브라우저가 링크로 직접 받는다. */
  checkExportAll: () => req<void>('/api/system/export-all', { method: 'HEAD' }),
  systemUpdate: () => req<UpdateStatusResponse>('/api/system/update'),
  remoteAccess: () => req<RemoteAccessResponse>('/api/system/remote-access'),
  enableRemoteAccess: () => req<RemoteAccessResponse>('/api/system/remote-access', { method: 'POST' }),
  disableRemoteAccess: () => req<RemoteAccessResponse>('/api/system/remote-access', { method: 'DELETE' }),
  // 앱 안 원클릭 업데이트. 설치는 202로 시작만 알리고, 진행은 상태 조회로 본다.
  checkUpdateNow: () => req<UpdateStatusResponse>('/api/system/update/check', { method: 'POST' }),
  // 화면이 보여 준 버전을 함께 보낸다. 서버가 서명된 최신 값과 같을 때만 설치한다.
  // whenIdle이면 작업 중인 세션이 없어진 뒤에 설치한다.
  installUpdate: (version: string, whenIdle?: boolean) => req<unknown>('/api/system/update/install', { method: 'POST', body: JSON.stringify({ version, whenIdle }) }),
  cancelUpdate: () => req<unknown>('/api/system/update/cancel', { method: 'POST' }),
  serverLogs: (q: { lines: number; level: ServerLogLevel }) =>
    req<ServerLogResponse>('/api/system/logs?' + new URLSearchParams({ lines: String(q.lines), level: q.level })),
  // DB 백업·복원(설정 > 백업). 복원은 예약만 하고 실제 교체는 다음 서버 시작 때 일어난다.
  backups: () => req<BackupListResponse>('/api/system/backups'),
  createBackup: () => req<{ item: BackupItem }>('/api/system/backups', { method: 'POST' }),
  scheduleRestore: (id: string) =>
    req<BackupListResponse>('/api/system/backups/restore', { method: 'POST', body: JSON.stringify({ id }) }),
  cancelRestore: () => req<BackupListResponse>('/api/system/backups/restore', { method: 'DELETE' }),
  dbStats: () => req<DbStats>('/api/system/db-stats'),
  // 큰 DB는 정리가 30초를 넘길 수 있어 대기 상한을 늘린다.
  vacuumDb: () => req<DbVacuumResponse>('/api/system/db-vacuum', { method: 'POST', timeoutMs: REQUEST_TIMEOUT_MAX_MS }),
  changePassword: (current: string, next: string) =>
    req<ChangePasswordResponse>('/api/auth/password', { method: 'POST', body: JSON.stringify({ current, next }) }),
  authDevices: () => req<AuthDevicesResponse>('/api/auth/devices'),
  signOutDevice: (id: string) => req<{ ok: true }>(`/api/auth/devices/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  signOutOtherDevices: () => req<{ ok: true }>('/api/auth/devices/sign-out-others', { method: 'POST' }),

  // 패스키. 로그인 쪽은 401을 "틀림"으로 읽어야 하므로 reqOnce(갱신·재확인 창 없음), 재확인 쪽은 reqReauth(코드 없는 401만 갱신)를 쓴다.
  passkeyStatus: () => reqOnce<PasskeyStatusResponse>('/api/auth/passkey/status'),
  passkeyLoginOptions: () => reqOnce<PasskeyAuthOptionsResponse>('/api/auth/passkey/login/options', { method: 'POST' }),
  passkeyLoginVerify: (body: PasskeyAuthVerifyRequest) =>
    reqOnce<ChangePasswordResponse>('/api/auth/passkey/login/verify', { method: 'POST', body: JSON.stringify(body) }).then((r) => { markSessionFresh(); return r }),
  reauthPasskeyOptions: () => reqReauth<PasskeyAuthOptionsResponse>('/api/auth/reauth/passkey/options', { method: 'POST' }),
  reauthPasskeyVerify: (body: PasskeyAuthVerifyRequest) =>
    reqReauth<ReauthResponse>('/api/auth/reauth/passkey/verify', { method: 'POST', body: JSON.stringify(body) }),
  passkeys: () => req<PasskeyListResponse>('/api/auth/passkeys'),
  passkeyRegisterOptions: (name?: string) =>
    req<PasskeyRegisterOptionsResponse>('/api/auth/passkeys/register/options', { method: 'POST', body: JSON.stringify(name ? { name } : {}) }),
  passkeyRegisterVerify: (body: PasskeyRegisterVerifyRequest) =>
    req<PasskeyRegisterResponse>('/api/auth/passkeys/register/verify', { method: 'POST', body: JSON.stringify(body) }),
  deletePasskey: (id: string) => req<{ ok: true }>(`/api/auth/passkeys/${encodeURIComponent(id)}`, { method: 'DELETE' }),

  // 백엔드 프로세스 재시작(process.exit(1) → launchd 재기동). 응답 직후 서버가 죽으므로 200을 받는 것 = 요청 접수 성공.
  restartServer: () => req<{ ok: true }>('/api/system/restart', { method: 'POST' }),

  subscribePush: (subscription: unknown) =>
    req<{ ok: true }>('/api/push/subscribe', { method: 'POST', hub: true, body: JSON.stringify({ subscription }) }),
  unsubscribePush: (endpoint: string) =>
    req<{ ok: true }>('/api/push/unsubscribe', { method: 'POST', hub: true, body: JSON.stringify({ endpoint }) }),

  // provider 모델·effort 카탈로그(D12) — 모델 이름·effort 목록을 프론트에 박아두지 않기 위한 출처.
  //   라이브 세션이 있으면 그 세션의 /models가 더 정확하므로 그쪽이 우선이고, 이건 세션 없을 때의 정본이다.
  listProviders: () => req<ProvidersResponse>('/api/providers'),
  // 지금 고를 수 있는 서비스인지(프로그램 설치, 로그인, 모델 서버). fresh=true이면 서버의 로그인 상태 캐시를 비우고 다시 묻는다.
  providerAvailability: (fresh?: boolean) => req<ProviderAvailabilityResponse>(fresh ? '/api/providers/availability?fresh=1' : '/api/providers/availability'),
  // 사용자가 등록한 외부 ACP 에이전트. 등록과 삭제는 바로 적용되므로 부른 쪽이 서비스 목록을 다시 받는다.
  customAcpAgents: () => req<CustomAcpAgentsResponse>('/api/providers/custom-acp'),
  addCustomAcpAgent: (agent: CreateCustomAcpAgentRequest) =>
    req<CustomAcpAgent>('/api/providers/custom-acp', { method: 'POST', body: JSON.stringify(agent) }),
  deleteCustomAcpAgent: (id: string) =>
    req<{ ok: true }>(`/api/providers/custom-acp/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  // AI 서비스의 인증 방식(구독/API 키). 방식을 고르는 서비스만 응답에 있다. 바꾸면 열린 세션도 하던 응답을 마친 뒤 새 방식으로 다시 뜬다.
  providerCredentials: () => req<ProviderCredentialsResponse>('/api/provider-credentials'),
  putCredentialMode: (provider: string, mode: CredentialMode) =>
    req<CredentialState>(`/api/provider-credentials/${encodeURIComponent(provider)}/mode`, { method: 'PUT', body: JSON.stringify({ mode }) }),
  putCredentialKey: (provider: string, key: string) =>
    req<CredentialState>(`/api/provider-credentials/${encodeURIComponent(provider)}/api-key`, { method: 'PUT', body: JSON.stringify({ key }) }),
  deleteCredentialKey: (provider: string) =>
    req<CredentialState>(`/api/provider-credentials/${encodeURIComponent(provider)}/api-key`, { method: 'DELETE' }),
  // 서비스마다 프로그램을 띄워 읽을 수 있어 일반 요청보다 오래 기다린다.
  accountUsage: (fresh: boolean, provider?: string) => {
    const query = new URLSearchParams({ ...(fresh ? { fresh: '1' } : {}), ...(provider ? { provider } : {}) }).toString()
    return req<AccountUsageResponse>(`/api/providers/usage${query ? `?${query}` : ''}`, { timeoutMs: 60_000 })
  },
  // 세션이 뜰 때 저장해 둔 모델 목록. 서버가 provider 프로그램을 띄우지 않는다.
  rememberedModels: () => req<RememberedModelsResponse>('/api/providers/remembered-models'),

  listSessions: () => req<WorkspaceListResponse>('/api/sessions'),

  createSession: (body: { cwd?: string; provider: string; model?: string; resume?: string; permissionMode?: PermissionMode; isolateWorkspace?: boolean; baseBranch?: string; name?: string }) =>
    req<{ id: string; cwd: string; model: string }>('/api/sessions', {
      method: 'POST',
      // 복사본은 준비 명령이 끝나야 답이 온다.
      ...(body.isolateWorkspace ? { timeoutMs: 180_000 } : {}),
      body: JSON.stringify(body),
    }),

  // 서버가 저장한 첨부 이미지의 주소. 같은 출처 요청이라 쿠키가 실린다.
  attachmentUrl: (sessionId: string, ref: string) => resolveApiUrl(`/api/sessions/${encodeURIComponent(sessionId)}/attachments/${encodeURIComponent(ref)}`),

  sendMessage: (
    id: string,
    text: string,
    images?: UserImage[],
    documents?: UserDoc[],
    clientMessageId?: string,
    brief?: boolean,
    // 브리프 질문지 카드의 답. 있으면 서버가 열린 질문지를 닫고, 글은 서버가 답에서 만든다.
    questionnaire?: { id: string; answers: Record<string, QuestionnaireAnswerValue> },
    texts?: TextAttachment[],
  ) =>
    req<{ ok: true; duplicate?: boolean }>(`/api/sessions/${id}/message`, {
      method: 'POST',
      timeoutMs: 120_000,
      body: JSON.stringify({
        text,
        ...(images?.length ? { images } : {}),
        ...(documents?.length ? { documents } : {}),
        ...(texts?.length ? { texts } : {}),
        ...(clientMessageId ? { clientMessageId } : {}),
        // 불리언 true만 보낸다. 문자열 "true"는 서버가 일반 전송으로 본다.
        ...(brief === true ? { brief: true } : {}),
        ...(questionnaire ? { questionnaire } : {}),
      }),
    }),

  // 브리프 질문지 건너뛰기 — AI에게 아무것도 보내지 않고 열린 질문지만 닫는다.
  skipQuestionnaire: (id: string, questionnaireId: string) =>
    req<{ ok: true }>(`/api/sessions/${id}/questionnaire/${encodeURIComponent(questionnaireId)}/skip`, { method: 'POST' }),

  // 잠든 세션 깨우기 — 모델에게 아무것도 묻지 않고 프로세스만 띄운다(토큰 0, 대화 기록 없음).
  //   깨어나야 모델 목록·슬래시 명령·승인 정책을 물을 수 있다. 이미 깨어 있으면 서버가 그냥 성공으로 답한다.
  //   spawn이 30초를 넘길 수 있어 타임아웃만 늘린다.
  wakeSession: (id: string) =>
    req<{ ok: true; alreadyAwake: boolean }>(`/api/sessions/${id}/wake`, { method: 'POST', timeoutMs: 120_000 }),

  // 터미널 뷰 — 세션을 터미널 화면으로 넘기고 되돌린다. 기록을 옮기느라 끝나기까지 오래 걸릴 수 있다.
  startTerminal: (id: string, clientId: string, cols: number, rows: number) =>
    req<{ ok: true; already?: true }>(`/api/sessions/${id}/terminal`, { method: 'POST', body: JSON.stringify({ clientId, cols, rows }), timeoutMs: 90_000 }),

  stopTerminal: (id: string) =>
    req<TerminalStopResponse>(`/api/sessions/${id}/terminal`, { method: 'DELETE', timeoutMs: 90_000 }),

  // 서버 터미널 — 서버 컴퓨터의 단일 OS 기본 셸.
  serverTerminalStatus: () => req<ServerTerminalStatusResponse>('/api/server-terminal/status'),
  startServerTerminal: (clientId: string, cols: number, rows: number) =>
    req<ServerTerminalStartResponse>('/api/server-terminal', { method: 'POST', body: JSON.stringify({ clientId, cols, rows }), timeoutMs: 30_000 }),
  stopServerTerminal: () => req<{ ok: true }>('/api/server-terminal', { method: 'DELETE', timeoutMs: 30_000 }),

  // 공통 터미널 입출력 경로 — 세션 터미널 뷰(`/api/sessions/:id/terminal`)와 서버 터미널(`/api/server-terminal`)이 함께 쓴다.
  terminalInputAt: async (basePath: string, clientId: string, seq: number, data: string, claim: boolean): Promise<{ ok: true } | { gap: number }> => {
    try {
      await req<void>(`${basePath}/input`, { method: 'POST', body: JSON.stringify({ clientId, seq, data, claim }) })
      return { ok: true }
    } catch (e) {
      const { status, expected } = e as { status?: number; expected?: number }
      if (status === 409 && typeof expected === 'number') return { gap: expected }
      throw e
    }
  },

  terminalResizeAt: (basePath: string, clientId: string, cols: number, rows: number) =>
    req<void>(`${basePath}/resize`, { method: 'POST', body: JSON.stringify({ clientId, cols, rows }) }),

  terminalAckAt: (basePath: string, clientId: string, chars: number) =>
    req<void>(`${basePath}/ack`, { method: 'POST', body: JSON.stringify({ clientId, chars }) }),

  terminalStreamDeniedAt: async (basePath: string, clientId: string): Promise<boolean> => {
    const ctrl = new AbortController()
    try {
      const res = await fetch(resolveApiUrl(`${basePath}/stream?clientId=${encodeURIComponent(clientId)}`), { headers: authHeaders(), credentials: 'same-origin', signal: ctrl.signal })
      if (res.status !== 403) return false
      return ((await res.json()) as { code?: string }).code === 'not_participant'
    } catch {
      return false
    } finally {
      ctrl.abort() // 열렸다면 바로 닫는다
    }
  },

  terminalStreamUrlAt: (basePath: string, clientId: string) => resolveApiUrl(`${basePath}/stream?clientId=${encodeURIComponent(clientId)}`),

  // 입력 순번이 어긋나면(409) 서버가 기대하는 순번을 { gap }으로 돌려준다. 그 밖의 실패는 던진다.
  terminalInput: (id: string, clientId: string, seq: number, data: string, claim: boolean) =>
    api.terminalInputAt(`/api/sessions/${id}/terminal`, clientId, seq, data, claim),

  terminalResize: (id: string, clientId: string, cols: number, rows: number) =>
    api.terminalResizeAt(`/api/sessions/${id}/terminal`, clientId, cols, rows),

  terminalAck: (id: string, clientId: string, chars: number) =>
    api.terminalAckAt(`/api/sessions/${id}/terminal`, clientId, chars),

  // 출력 스트림이 참여자 아님(403 not_participant)으로 거절됐는지 확인한다. EventSource는 상태 코드를 못 읽어 따로 묻는다.
  terminalStreamDenied: (id: string, clientId: string) =>
    api.terminalStreamDeniedAt(`/api/sessions/${id}/terminal`, clientId),

  terminalStreamUrl: (id: string, clientId: string) =>
    api.terminalStreamUrlAt(`/api/sessions/${id}/terminal`, clientId),

  interrupt: (id: string) => req<{ ok: true; alreadyStopped?: boolean }>(`/api/sessions/${id}/interrupt`, { method: 'POST' }),

  // 대기 메시지. 서버가 들고 있다가 턴이 끝나면 차례로 보낸다. 바뀐 목록은 대화 스트림으로도 온다.
  enqueueMessage: (id: string, body: { text: string; images?: UserImage[]; documents?: UserDoc[]; texts?: TextAttachment[]; brief?: boolean; clientMessageId: string }) =>
    req<{ qid: string; queue: QueueState }>(`/api/sessions/${id}/queue`, { method: 'POST', timeoutMs: 120_000, body: JSON.stringify(body) }),
  // 뺀 메시지를 첨부까지 돌려준다.
  removeQueued: (id: string, qid: string) =>
    req<{ item: QueuedMessage; queue: QueueState }>(`/api/sessions/${id}/queue/${encodeURIComponent(qid)}`, { method: 'DELETE' }),
  // 맨 앞 하나를 지금 보낸다. 잠든 세션은 서버가 깨운다. 일하는 중이면 409다.
  flushQueue: (id: string) => req<{ ok: true; queue: QueueState }>(`/api/sessions/${id}/queue/flush`, { method: 'POST', timeoutMs: 120_000 }),

  // 백그라운드 작업 하나를 멈춘다. 메인 턴 중단(interrupt)과 달리 그 작업만 끝낸다.
  stopBackgroundTask: (id: string, taskId: string) =>
    req<{ ok: true }>(`/api/sessions/${id}/background-tasks/${encodeURIComponent(taskId)}/stop`, { method: 'POST' }),

  rewindPreview: (id: string, seq: number) =>
    // 옛 서버 응답에는 unbacked 같은 칸이 없을 수 있다.
    req<Omit<RewindPreviewResponse, 'unbacked' | 'planKey'> & { unbacked?: string[]; planKey?: string }>(`/api/sessions/${id}/rewind-preview?seq=${seq}`),

  rewind: (id: string, seq: number, restoreFiles = false, planKey?: string) =>
    req<{ restored: string[]; skipped: { path: string; reason: string }[]; after: number; until: number; idleSeq?: number; hiddenRanges?: HiddenRangeSummary[]; sharedCwd?: true }>(
      `/api/sessions/${id}/rewind`,
      // 파일이 많으면 하나씩 되돌리느라 오래 걸린다. 먼저 끊으면 서버는 되돌렸는데 화면은 실패로 보인다.
      { method: 'POST', timeoutMs: restoreFiles ? REQUEST_TIMEOUT_MAX_MS : undefined, body: JSON.stringify({ seq, restoreFiles, planKey }) },
    ),

  // 삭제는 항상 완전 삭제다. 검색 글자까지 지운다.
  deleteSession: (id: string) =>
    req<{ ok: true; existed: boolean }>(`/api/sessions/${id}?purge=1`, { method: 'DELETE', timeoutMs: 60_000 }), // 복사본의 정리 명령(30초까지)을 기다린다

  renameSession: (id: string, name: string) =>
    req<{ ok: true; name: string }>(`/api/sessions/${id}/name`, { method: 'POST', body: JSON.stringify({ name }) }),

  archiveSession: (id: string, archived: boolean) =>
    req<{ ok: true; archivedAt?: number }>(`/api/sessions/${id}/archive`, { method: 'POST', body: JSON.stringify({ archived }) }),

  setModel: (id: string, model: string) =>
    req<{ ok: true; model: string }>(`/api/sessions/${id}/model`, { method: 'POST', body: JSON.stringify({ model }) }),

  setEffort: (id: string, effort: string) =>
    req<{ ok: true; effort: string }>(`/api/sessions/${id}/effort`, { method: 'POST', body: JSON.stringify({ effort }) }),

  setPermissionMode: (id: string, permissionMode: PermissionMode) =>
    req<{ ok: true; permissionMode: PermissionMode; deferred?: boolean }>(`/api/sessions/${id}/permissions`, { method: 'POST', body: JSON.stringify({ permissionMode }) }),

  getPermissionModes: (id: string) => req<PermissionModesResponse>(`/api/sessions/${id}/permission-modes`),

  getModels: (id: string) => req<{ models: ModelInfo[] }>(`/api/sessions/${id}/models`),

  getUsage: (id: string) => req<UsageResponse>(`/api/sessions/${id}/usage`),

  // 이전 이벤트 페이지(무한스크롤) — before 미만 구간. limit=꼬리 페이징, from=특정 seq까지 채우기(검색 점프).
  getEvents: (id: string, p: { before: number; limit?: number; from?: number }) =>
    req<EventsPageResponse>(
      `/api/sessions/${id}/events?before=${p.before}${p.limit != null ? `&limit=${p.limit}` : ''}${p.from != null ? `&from=${p.from}` : ''}`,
    ),
  // 되돌려서 숨긴 구간의 대화(읽기 전용).
  getHiddenEvents: (id: string, after: number, until: number) =>
    req<HiddenEventsResponse>(`/api/sessions/${id}/hidden-events?after=${after}&until=${until}`),
  getCommands: (id: string) => req<{ commands: SlashCommandInfo[] }>(`/api/sessions/${id}/commands`),
  executeCommand: (id: string, command: string, args: string) =>
    req<CommandExecutionResult>(`/api/sessions/${id}/commands`, {
      method: 'POST',
      timeoutMs: 120_000,
      body: JSON.stringify({ command, arguments: args }),
    }),
  getStats: () => req<{ dataBytes: number; sessions: number }>(`/api/sessions/stats`),

  resolvePermission: (id: string, permissionId: string, decision: 'allow' | 'deny') =>
    req<{ ok: true }>(`/api/sessions/${id}/permission`, {
      method: 'POST',
      body: JSON.stringify({ permissionId, decision }),
    }),
  getPendingPermissions: (id: string) => req<{ pending: PermissionRequest[] }>(`/api/sessions/${id}/permissions`),

  // answers[i] = i번째 질문에서 고른 **선택지 이름**들, custom[i] = 그 질문에 직접 적은 문장(없으면 null).
  //   서버가 answers를 제시된 선택지와 대조하므로 자유 입력을 여기 섞어 보내면 400이 된다(8d-3 ⑥ⓒ).
  resolvePlan: (id: string, planId: string, decision: 'approve' | 'revise' | 'cancel', message?: string) =>
    req<{ ok: true }>(`/api/sessions/${id}/plan`, {
      method: 'POST',
      body: JSON.stringify({ planId, decision, ...(message ? { message } : {}) }),
    }),

  applyWorkspace: (id: string) => req<{ ok: true }>(`/api/sessions/${id}/workspace/apply`, { method: 'POST' }),
  discardWorkspace: (id: string, force = false) =>
    req<{ ok: true }>(`/api/sessions/${id}/workspace/discard`, {
      method: 'POST',
      timeoutMs: 60_000, // 정리 명령(30초까지)을 기다린다
      body: JSON.stringify(force ? { force: true } : {}),
    }),

  resolveQuestion: (id: string, questionId: string, answers: string[][], custom: (string | null)[]) =>
    req<{ ok: true }>(`/api/sessions/${id}/question`, {
      method: 'POST',
      body: JSON.stringify({ questionId, answers, custom }),
    }),

  // 이 세션에 실제 적용 중인 승인 정책 요약(8d-3 ⑥ⓕ) — 상단 배지의 출처. live 세션만 응답.
  getPermissionPolicy: (id: string) => req<PermissionPolicy>(`/api/sessions/${id}/permission-policy`),

  fsPlaces: () => req<FsPlaces>('/api/fs/places'),
  fsList: (path: string, showHidden = false) =>
    req<FsListing>(`/api/fs/list?path=${encodeURIComponent(path)}&showHidden=${showHidden ? 1 : 0}`),

  // ── 작업 폴더 파일(읽기 전용) ──
  workspaceFiles: (id: string) => req<WorkspaceFilesResponse>(`/api/files/${encodeURIComponent(id)}`),
  workspaceFile: (id: string, path: string) => req<WorkspaceFileResponse>(`/api/files/${encodeURIComponent(id)}/content?path=${encodeURIComponent(path)}`),
  folderWorkspaceFiles: (folderPath: string) =>
    req<WorkspaceFilesResponse>(`/api/files/folder?path=${encodeURIComponent(folderPath)}`),
  folderWorkspaceFile: (folderPath: string, file: string) =>
    req<WorkspaceFileResponse>(`/api/files/folder/content?path=${encodeURIComponent(folderPath)}&file=${encodeURIComponent(file)}`),

  // ── 프로젝트 패널: 파일 트리(폴더 하나의 바로 아래 항목) ──
  projectFileTree: (id: string, dir = '') => req<ProjectTreeResponse>(`/api/files/${encodeURIComponent(id)}/tree?dir=${encodeURIComponent(dir)}`),
  folderProjectFileTree: (folderPath: string, dir = '') =>
    req<ProjectTreeResponse>(`/api/files/folder/tree?path=${encodeURIComponent(folderPath)}&dir=${encodeURIComponent(dir)}`),

  // ── 프로젝트 목록 및 고정 폴더 ──
  projectList: () => req<ProjectListResponse>('/api/project/list'),
  pinProject: (folderPath: string) =>
    req<{ ok: true; path: string; projects: ProjectListResponse['projects'] }>('/api/project/list', {
      method: 'POST',
      body: JSON.stringify({ path: folderPath }),
    }),
  unpinProject: (folderPath: string) =>
    req<{ ok: true; removed: boolean; projects: ProjectListResponse['projects'] }>(`/api/project/list?path=${encodeURIComponent(folderPath)}`, {
      method: 'DELETE',
    }),

  // ── 프로젝트 패널: 변경 사항(세션 기준) ──
  projectChanges: (id: string) => req<ProjectChangesResponse>(`/api/project/${encodeURIComponent(id)}/changes`),
  projectDiff: (id: string, path: string, staged: boolean) =>
    req<ProjectFileDiffResponse>(`/api/project/${encodeURIComponent(id)}/diff?path=${encodeURIComponent(path)}&staged=${staged ? 1 : 0}`),
  projectNotes: (id: string) => req<ProjectNotesResponse>(`/api/project/${encodeURIComponent(id)}/notes`),
  projectCommands: (id: string) => req<ProjectCommandsResponse>(`/api/project/${encodeURIComponent(id)}/commands`),
  saveProjectCommands: (id: string, body: ProjectCommandsSaveBody) =>
    req<ProjectCommandsResponse>(`/api/project/${encodeURIComponent(id)}/commands`, { method: 'PUT', body: JSON.stringify(body) }),
  // 시작만 하고 바로 돌아온다. 출력과 결과는 commands/stream(SSE)으로 받는다.
  runProjectCommand: (id: string, command: string) =>
    req<{ command: string; startedAt: number }>(`/api/project/${encodeURIComponent(id)}/commands/run`, { method: 'POST', body: JSON.stringify({ command, stream: true }) }),
  cancelProjectCommand: (id: string) =>
    req<{ ok: true; cancelled: boolean }>(`/api/project/${encodeURIComponent(id)}/commands/run`, { method: 'DELETE' }),
  saveProjectNotes: (id: string, body: ProjectNotesSaveBody) =>
    req<ProjectNotesResponse>(`/api/project/${encodeURIComponent(id)}/notes`, { method: 'PUT', body: JSON.stringify(body) }),
  projectStage: (id: string, body: { paths?: string[]; all?: boolean }) =>
    req<ProjectGitActionResponse>(`/api/project/${encodeURIComponent(id)}/git/stage`, { method: 'POST', body: JSON.stringify(body) }),
  projectUnstage: (id: string, body: { paths?: string[]; all?: boolean }) =>
    req<ProjectGitActionResponse>(`/api/project/${encodeURIComponent(id)}/git/unstage`, { method: 'POST', body: JSON.stringify(body) }),
  projectDiscard: (id: string, body: { path: string; untracked?: boolean }) =>
    req<ProjectGitActionResponse>(`/api/project/${encodeURIComponent(id)}/git/discard`, { method: 'POST', body: JSON.stringify(body) }),
  projectCommit: (id: string, message: string) =>
    req<ProjectGitActionResponse>(`/api/project/${encodeURIComponent(id)}/git/commit`, { method: 'POST', body: JSON.stringify({ message }) }),

  // ── 프로젝트 패널: 폴더 기준(세션이 없어도 동작) ──
  folderProjectChanges: (folderPath: string, sessionId?: string) => {
    const q = new URLSearchParams({ path: folderPath, ...(sessionId ? { sessionId } : {}) })
    return req<ProjectChangesResponse>(`/api/project/folder/changes?${q.toString()}`)
  },
  folderProjectDiff: (folderPath: string, file: string, staged: boolean, sessionId?: string) => {
    const q = new URLSearchParams({ path: folderPath, file, staged: staged ? '1' : '0', ...(sessionId ? { sessionId } : {}) })
    return req<ProjectFileDiffResponse>(`/api/project/folder/diff?${q.toString()}`)
  },
  folderProjectNotes: (folderPath: string) =>
    req<ProjectNotesResponse>(`/api/project/folder/notes?path=${encodeURIComponent(folderPath)}`),
  saveFolderProjectNotes: (folderPath: string, body: ProjectNotesSaveBody) =>
    req<ProjectNotesResponse>('/api/project/folder/notes', { method: 'PUT', body: JSON.stringify({ path: folderPath, ...body }) }),
  folderProjectCommands: (folderPath: string, sessionId?: string) => {
    const q = new URLSearchParams({ path: folderPath, ...(sessionId ? { sessionId } : {}) })
    return req<ProjectCommandsResponse>(`/api/project/folder/commands?${q.toString()}`)
  },
  saveFolderProjectCommands: (folderPath: string, body: ProjectCommandsSaveBody, sessionId?: string) =>
    req<ProjectCommandsResponse>('/api/project/folder/commands', {
      method: 'PUT',
      body: JSON.stringify({ path: folderPath, ...body, ...(sessionId ? { sessionId } : {}) }),
    }),
  runFolderProjectCommand: (folderPath: string, command: string, sessionId?: string) =>
    req<{ command: string; startedAt: number }>('/api/project/folder/commands/run', {
      method: 'POST',
      body: JSON.stringify({ path: folderPath, command, stream: true, ...(sessionId ? { sessionId } : {}) }),
    }),
  cancelFolderProjectCommand: (folderPath: string, sessionId?: string) => {
    const q = new URLSearchParams({ path: folderPath, ...(sessionId ? { sessionId } : {}) })
    return req<{ ok: true; cancelled: boolean }>(`/api/project/folder/commands/run?${q.toString()}`, { method: 'DELETE' })
  },
  projectBranches: (id: string) => req<ProjectBranchesResponse>(`/api/project/${encodeURIComponent(id)}/git/branches`),
  folderProjectBranches: (folderPath: string) =>
    req<ProjectBranchesResponse>(`/api/project/folder/git/branches?path=${encodeURIComponent(folderPath)}`),
  projectCheckout: (id: string, body: ProjectCheckoutBody) =>
    req<{ ok: true }>(`/api/project/${encodeURIComponent(id)}/git/checkout`, { method: 'POST', body: JSON.stringify(body) }),
  folderProjectCheckout: (folderPath: string, body: ProjectCheckoutBody) =>
    req<{ ok: true }>('/api/project/folder/git/checkout', { method: 'POST', body: JSON.stringify({ path: folderPath, ...body }) }),
  projectPush: (id: string, body: ProjectPushBody) =>
    req<ProjectPushResponse>(`/api/project/${encodeURIComponent(id)}/git/push`, { method: 'POST', timeoutMs: 120_000, body: JSON.stringify(body) }),
  folderProjectPush: (folderPath: string, body: ProjectPushBody) =>
    req<ProjectPushResponse>('/api/project/folder/git/push', { method: 'POST', timeoutMs: 120_000, body: JSON.stringify({ path: folderPath, ...body }) }),
  projectPr: (id: string) => req<ProjectPrResponse>(`/api/project/${encodeURIComponent(id)}/git/pr`, { timeoutMs: 60_000 }),
  folderProjectPr: (folderPath: string) =>
    req<ProjectPrResponse>(`/api/project/folder/git/pr?path=${encodeURIComponent(folderPath)}`, { timeoutMs: 60_000 }),
  createProjectPr: (id: string, body: ProjectPrCreateBody) =>
    req<ProjectPrCreateResponse>(`/api/project/${encodeURIComponent(id)}/git/pr`, { method: 'POST', timeoutMs: 60_000, body: JSON.stringify(body) }),
  createFolderProjectPr: (folderPath: string, body: ProjectPrCreateBody) =>
    req<ProjectPrCreateResponse>('/api/project/folder/git/pr', { method: 'POST', timeoutMs: 60_000, body: JSON.stringify({ path: folderPath, ...body }) }),
  projectCiFailedLog: (id: string) =>
    req<ProjectCiLogResponse>(`/api/project/${encodeURIComponent(id)}/git/ci-failed-log`, { method: 'POST', timeoutMs: 60_000, body: '{}' }),
  folderProjectCiFailedLog: (folderPath: string) =>
    req<ProjectCiLogResponse>('/api/project/folder/git/ci-failed-log', { method: 'POST', timeoutMs: 60_000, body: JSON.stringify({ path: folderPath }) }),
  projectWorktreeSetup: (id: string) => req<WorktreeSetupResponse>(`/api/project/${encodeURIComponent(id)}/worktree-setup`),
  folderWorktreeSetup: (folderPath: string) =>
    req<WorktreeSetupResponse>(`/api/project/folder/worktree-setup?path=${encodeURIComponent(folderPath)}`),
  saveProjectWorktreeSetup: (id: string, body: WorktreeSetup) =>
    req<WorktreeSetupResponse>(`/api/project/${encodeURIComponent(id)}/worktree-setup`, { method: 'PUT', body: JSON.stringify(body) }),
  saveFolderWorktreeSetup: (folderPath: string, body: WorktreeSetup) =>
    req<WorktreeSetupResponse>('/api/project/folder/worktree-setup', { method: 'PUT', body: JSON.stringify({ path: folderPath, ...body }) }),
  folderProjectStage: (folderPath: string, body: { paths?: string[]; all?: boolean }) =>
    req<ProjectGitActionResponse>('/api/project/folder/git/stage', { method: 'POST', body: JSON.stringify({ path: folderPath, ...body }) }),
  folderProjectUnstage: (folderPath: string, body: { paths?: string[]; all?: boolean }) =>
    req<ProjectGitActionResponse>('/api/project/folder/git/unstage', { method: 'POST', body: JSON.stringify({ path: folderPath, ...body }) }),
  folderProjectDiscard: (folderPath: string, body: { file: string; untracked?: boolean }) =>
    req<ProjectGitActionResponse>('/api/project/folder/git/discard', { method: 'POST', body: JSON.stringify({ path: folderPath, ...body }) }),
  folderProjectCommit: (folderPath: string, message: string) =>
    req<ProjectGitActionResponse>('/api/project/folder/git/commit', { method: 'POST', body: JSON.stringify({ path: folderPath, message }) }),

  // ── 작업 검토 ──
  /** 다른 AI에게 검토 맡기기. 같은 폴더에 새 세션이 열리고 검토 요청 글이 그 입력창 초안으로 들어간다. */
  requestReview: (id: string, provider: string) =>
    req<ReviewRequestResponse>(`/api/review/${encodeURIComponent(id)}/request`, { method: 'POST', body: JSON.stringify({ provider } satisfies ReviewRequestBody) }),
  reviewConflicts: () => req<FileConflictsResponse>('/api/review/conflicts'),
  /** 새 세션 빈 화면용: 같은 프로젝트 폴더의 최근 세션 요약. 옛 서버는 404를 준다. */
  reviewRecap: (project: string) => req<ProjectRecapResponse>(`/api/review/recap?project=${encodeURIComponent(project)}`),
  /** 이 파일(세션 작업 폴더 기준 경로)을 고친 같은 프로젝트의 세션들. 첫 조회가 8초까지 걸릴 수 있다. */
  reviewTrace: (id: string, path: string) =>
    req<FileTraceResponse>(`/api/review/trace?session=${encodeURIComponent(id)}&path=${encodeURIComponent(path)}`),

  /** 턴 영수증. seq는 턴을 연 사용자 말의 순번이다. leftovers면 지운 이름이 남은 곳까지 찾는다(느릴 수 있다). */
  turnReceipt: (id: string, seq: number, opts: { leftovers?: boolean } = {}) =>
    req<TurnReceiptResponse>(`/api/review/${encodeURIComponent(id)}/turn?seq=${seq}${opts.leftovers ? '&leftovers=1' : ''}`),
  turnFileDiff: (id: string, seq: number, path: string) =>
    req<TurnFileDiffResponse>(`/api/review/${encodeURIComponent(id)}/turn/diff?seq=${seq}&path=${encodeURIComponent(path)}`),
  /** 이 세션에서 사람이 직접 고른 답(최신이 위). */
  sessionDecisions: (id: string) => req<SessionDecisionsResponse>(`/api/sessions/${encodeURIComponent(id)}/decisions`),

  // ── Agent Brain(7e) ──
  /** 원본은 정리되고 검색 글자만 남은 세션 목록. 「보관됨」 안에서 읽기 전용으로 보인다. */
  compactedSessions: () => req<{ sessions: CompactedSession[] }>('/api/search/compacted-sessions'),
  /** 세션의 대화 글 한 쪽(검색 색인, 읽기 전용). after는 그 id 뒤, before는 그 id 앞의 줄이다. */
  deletedSessionPage: (id: string, opts: { after?: number; before?: number; limit?: number } = {}) => {
    const p = new URLSearchParams()
    if (opts.before !== undefined) p.set('before', String(opts.before))
    else p.set('after', String(opts.after ?? 0))
    if (opts.limit !== undefined) p.set('limit', String(opts.limit))
    return req<{ rows: DeletedSessionRow[] }>(`/api/search/session/${encodeURIComponent(id)}?${p.toString()}`)
  },
  search: (
    q: string,
    opts?: {
      sort?: 'relevance' | 'recent' | 'oldest'
      sessionId?: string
      chatOnly?: boolean
      role?: 'all' | 'user' | 'assistant' | 'tool'
      projectCwd?: string
      status?: 'all' | 'active' | 'archived' | 'deleted'
      fromTs?: number
      toTs?: number
      limit?: number
      offset?: number
    },
  ) => {
    const sortMap = { relevance: '', recent: 'newest', oldest: 'oldest' } as const
    const p = new URLSearchParams({ q })
    if (opts?.sort && sortMap[opts.sort]) p.set('sort', sortMap[opts.sort])
    if (opts?.sessionId) p.set('sessionId', opts.sessionId)
    if (opts?.role && opts.role !== 'all') p.set('role', opts.role)
    if (opts?.chatOnly && opts?.role !== 'tool') p.set('chatOnly', '1')
    if (opts?.projectCwd) p.set('projectCwd', opts.projectCwd)
    if (opts?.status && opts.status !== 'all') p.set('status', opts.status)
    if (typeof opts?.fromTs === 'number' && Number.isFinite(opts.fromTs)) p.set('fromTs', String(opts.fromTs))
    if (typeof opts?.toTs === 'number' && Number.isFinite(opts.toTs)) p.set('toTs', String(opts.toTs))
    if (typeof opts?.limit === 'number' && Number.isFinite(opts.limit)) p.set('limit', String(opts.limit))
    if (typeof opts?.offset === 'number' && Number.isFinite(opts.offset) && opts.offset > 0) p.set('offset', String(opts.offset))
    return req<{ results: SearchHit[]; hasMore?: boolean; nextOffset?: number }>(`/api/search?${p.toString()}`)
  },
}

export type { AetherEvent }
