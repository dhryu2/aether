// 액세스 쿠키(15분)가 만료되면 리프레시 쿠키로 새 쿠키를 받는다. 쿠키는 HttpOnly라 웹은 토큰을 보지 않는다.
//   동시에 여러 곳이 불러도 POST /api/auth/refresh는 한 번만 나간다.

export type RefreshResult = 'ok' | 'denied' | 'error'

const REFRESH_TIMEOUT_MS = 15_000

const FRESH_MS = 5 * 60_000 // 이 안에 갱신·로그인이 성공했으면 스트림 재연결 때 갱신을 건너뛴다(액세스는 15분)

let inflight: Promise<RefreshResult> | null = null
let lastOkAt = 0
let notPasswordMode = false // refresh가 404면 비밀번호 모드가 아니다 — 이 페이지에서는 더 부르지 않는다
// 갱신이 한 번 끝날 때마다 올라간다. 같은 갱신에 매달린 여러 요청이 "인증 만료" 알림을 한 번만 내게 한다.
let cycle = 0
let notifiedCycle = -1

async function doRefresh(): Promise<RefreshResult> {
  const ctrl = new AbortController()
  const to = setTimeout(() => ctrl.abort(), REFRESH_TIMEOUT_MS)
  try {
    const res = await fetch('/api/auth/refresh', { method: 'POST', credentials: 'same-origin', signal: ctrl.signal })
    if (res.ok) {
      markSessionFresh()
      return 'ok'
    }
    if (res.status === 404) notPasswordMode = true
    // 401 리프레시 없음·만료·폐기, 404 비밀번호 모드가 아님
    return res.status === 401 || res.status === 403 || res.status === 404 ? 'denied' : 'error'
  } catch {
    return 'error' // 서버가 잠시 꺼졌거나 네트워크가 끊긴 경우. 만료로 단정하지 않는다.
  } finally {
    clearTimeout(to)
  }
}

/** 로그인에 성공했음을 알린다(막 받은 쿠키라 곧바로 재연결해도 갱신이 필요 없다). */
export function markSessionFresh(): void {
  lastOkAt = Date.now()
}

export function refreshSessionOnce(): Promise<RefreshResult> {
  if (notPasswordMode) return Promise.resolve('denied')
  if (!inflight) {
    cycle++
    inflight = doRefresh().finally(() => { inflight = null })
  }
  return inflight
}

const expiredHandlers = new Set<() => void>()

/** 인증이 만료됐다는 알림을 받는다(AuthGate가 로그인 화면으로 되돌린다). */
export function onAuthExpired(handler: () => void): () => void {
  expiredHandlers.add(handler)
  return () => { expiredHandlers.delete(handler) }
}

/** REST 요청용: 갱신하고, 거절되면 같은 갱신을 기다린 요청 전체를 대표해 알림을 한 번만 낸다. */
export async function refreshOrExpire(): Promise<RefreshResult> {
  const p = refreshSessionOnce()
  const c = cycle
  const r = await p
  if (r === 'denied' && notifiedCycle !== c) {
    notifiedCycle = c
    expiredHandlers.forEach((h) => h())
  }
  return r
}

/**
 * 스트림 재연결용: delay 뒤에 갱신을 기다렸다가 fn을 부른다(최근 5분 안에 갱신·로그인이 성공했으면 갱신 없이 바로). 갱신 결과가 거절이어도 알림 없이 그대로 재연결한다.
 * 반환값은 취소 함수다.
 */
export function reconnectAfterRefresh(delayMs: number, fn: () => void): () => void {
  let live = true
  const t = setTimeout(() => {
    if (Date.now() - lastOkAt < FRESH_MS) fn()
    else void refreshSessionOnce().then(() => { if (live) fn() })
  }, delayMs)
  return () => { live = false; clearTimeout(t) }
}
