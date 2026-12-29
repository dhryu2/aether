// 연결이 끊겼을 때 원인을 추측하지 않고, 브라우저가 실제로 관측한 것만 구분한다.
import { authHeaders } from './clientAuth'
import { refreshSessionOnce, type RefreshResult } from './sessionRefresh'
import { getActiveRemoteId, resolveApiUrl } from './remoteTarget'

// remote_*는 원격 서버를 볼 때 주 서버는 살아 있고 그 너머가 막힌 경우다.
export type ConnDiagnosisKind = 'offline' | 'auth_expired' | 'server_error' | 'server_unreachable' | 'remote_auth_required' | 'remote_unreachable'
export type ConnObservation = { online: boolean; httpStatus?: number; lastErrorKind?: 'network' | 'timeout'; remoteCode?: string }
export type ConnDiagnosis = { kind: ConnDiagnosisKind; httpStatus?: number; online: boolean }

export function diagnoseConnection({ online, httpStatus, lastErrorKind, remoteCode }: ConnObservation): ConnDiagnosisKind | null {
  if (!online) return 'offline'
  if (remoteCode === 'remote_auth_required' || remoteCode === 'remote_unreachable') return remoteCode
  if (httpStatus === 401 || httpStatus === 403) return 'auth_expired'
  if (httpStatus !== undefined && httpStatus >= 500) return 'server_error'
  return lastErrorKind ? 'server_unreachable' : null
}

/** 화면에 보일 "확인된 상태" 한 줄. */
export function connDetail(t: (key: string, params?: Record<string, string | number>) => string, d: ConnDiagnosis): string {
  if (!d.online) return t('nav.conn.detail.offline')
  return d.httpStatus ? t('nav.conn.detail.status', { code: d.httpStatus }) : t('nav.conn.detail.noResponse')
}

const PROBE_TIMEOUT_MS = 5_000

export type ProbeDeps = { online: () => boolean; refresh: () => Promise<RefreshResult>; timeoutMs: number }
const defaultDeps: ProbeDeps = { online: () => navigator.onLine, refresh: refreshSessionOnce, timeoutMs: PROBE_TIMEOUT_MS }

function observed(o: ConnObservation): ConnDiagnosis | null {
  const kind = diagnoseConnection(o)
  if (!kind) return null
  return { kind, online: o.online, ...(o.online && o.httpStatus ? { httpStatus: o.httpStatus } : {}) }
}

/** 인증 관문 뒤의 가벼운 GET 하나로 응답 코드를 본다(EventSource는 코드를 알려 주지 않는다). 로그인 화면 전환·오류 기록은 하지 않는다. */
export async function probeConnection(deps: ProbeDeps = defaultDeps): Promise<ConnDiagnosis | null> {
  if (!deps.online()) return observed({ online: false })
  const ctrl = new AbortController()
  const to = setTimeout(() => ctrl.abort(), deps.timeoutMs)
  const remote = getActiveRemoteId()
  try {
    const res = await fetch(resolveApiUrl('/api/system/info', remote), { credentials: 'same-origin', cache: 'no-store', headers: authHeaders(), signal: ctrl.signal })
    let remoteCode: string | undefined
    if (remote && res.status === 502) remoteCode = ((await res.json().catch(() => null)) as { code?: string } | null)?.code
    else void res.body?.cancel().catch(() => {})
    if (res.status === 401) {
      // 액세스 쿠키는 주기적으로 만료된다. 갱신까지 거절돼야 로그인 만료다.
      const r = await deps.refresh()
      if (r === 'ok') return null
      if (r === 'error') return observed({ online: deps.online(), lastErrorKind: 'network' })
    }
    return observed({ online: deps.online(), httpStatus: res.status, ...(remoteCode ? { remoteCode } : {}) })
  } catch {
    // 원격이 답하지 않아도 여기로 온다. 주 서버가 바로 답하면 막힌 곳은 원격이다.
    if (remote && ctrl.signal.aborted) {
      const hub = await fetch('/api/health', { cache: 'no-store', signal: AbortSignal.timeout(deps.timeoutMs) }).catch(() => null)
      if (hub?.ok) return observed({ online: deps.online(), remoteCode: 'remote_unreachable' })
    }
    return observed({ online: deps.online(), lastErrorKind: ctrl.signal.aborted ? 'timeout' : 'network' })
  } finally {
    clearTimeout(to)
  }
}

/** 확인은 동시에 하나만. cancel 뒤에 도착한 결과는 버린다. 새 결과가 오기 전에는 report를 부르지 않아 이전 판정이 남는다. */
export function createConnDiagnoser(report: (d: ConnDiagnosis | null) => void, deps: ProbeDeps = defaultDeps) {
  let generation = 0
  let busy = false
  const cancel = () => {
    generation++
    busy = false
  }
  return {
    cancel,
    check() {
      if (!deps.online()) {
        cancel()
        report(observed({ online: false }))
        return
      }
      if (busy) return
      busy = true
      const mine = ++generation
      void probeConnection(deps).then((d) => {
        if (mine !== generation) return
        busy = false
        report(d)
      })
    },
  }
}
