// 지금 화면이 보고 있는 서버. null이면 주 서버이고, 원격이면 /api/ 요청을 주 서버의 중계 경로로 바꾼다. React를 모른다.

const KEY = 'aether.activeRemoteId'

function read(): string | null {
  try { return sessionStorage.getItem(KEY) || null } catch { return null }
}

let active: string | null = read()
const listeners = new Set<() => void>()

export const getActiveRemoteId = (): string | null => active

export function setActiveRemoteId(id: string | null): void {
  if (id === active) return
  active = id
  try {
    if (id) sessionStorage.setItem(KEY, id)
    else sessionStorage.removeItem(KEY)
  } catch { /* 저장소를 못 쓰면 이 페이지에서만 기억한다 */ }
  listeners.forEach((l) => l())
}

export function subscribeActiveRemote(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

// 로그인 세션, 첫 설정, 원격 관리, 생존 확인은 화면을 준 서버의 일이다. 재확인(/api/auth/reauth)은 원격으로 간다.
const HUB_PATH = /^\/api\/(?:(?:remotes|health|auth\/(?:login|refresh|logout))(?:$|[/?])|auth\/passkey\/|setup\/)/

export const isHubPath = (url: string): boolean => HUB_PATH.test(url)

/** remoteId를 안 주면 지금 보는 서버, null이면 주 서버다. 이미 바꾼 주소는 그대로 둔다. */
export function resolveApiUrl(url: string, remoteId: string | null = active): string {
  if (!remoteId || !url.startsWith('/api/') || isHubPath(url)) return url
  return `/api/remotes/${encodeURIComponent(remoteId)}/proxy${url}`
}

/**
 * fn이 바로(첫 await 전에) 보내는 요청만 remoteId 서버로 보낸다.
 * 서버를 바꾸며 사라지는 화면이 남은 변경을 원래 서버에 저장할 때 쓴다.
 */
export function withRemote(remoteId: string | null, fn: () => void): void {
  const now = active
  active = remoteId
  try { fn() } finally { active = now }
}
