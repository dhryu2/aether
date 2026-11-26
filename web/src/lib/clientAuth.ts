/** 클라이언트 JWT 메모리 칸. 디스크·localStorage에 쓰지 않는다. */

let clientToken: string | undefined

export function getClientToken(): string | undefined {
  return clientToken
}

export function setClientToken(token: string | undefined): void {
  clientToken = token || undefined
}

// 첫 설정 서버의 일회용 값. Aether가 여는 주소(?setup=값)로만 오고, 탭을 새로 고쳐도 남도록 세션 저장소에 둔다.
const SETUP_KEY = 'aether.setupToken'
type SetupStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>
let setupToken: string | undefined

/** 질의에서 setup 값을 꺼내 저장소와 메모리에 두고, 그 값을 뺀 질의를 돌려준다(없으면 null). 값이 없으면 저장소에 남은 값을 되살린다. */
export function rememberSetupToken(search: string, storage?: SetupStorage): string | null {
  const q = new URLSearchParams(search)
  const fromUrl = q.get('setup')
  if (fromUrl) {
    setupToken = fromUrl
    try { storage?.setItem(SETUP_KEY, fromUrl) } catch { /* 저장소가 막혀 있으면 이 페이지에서만 쓴다 */ }
    q.delete('setup')
    const rest = q.toString()
    return rest ? `?${rest}` : ''
  }
  try { setupToken = storage?.getItem(SETUP_KEY) ?? setupToken } catch { /* 위와 같다 */ }
  return null
}

export function clearSetupToken(storage?: SetupStorage): void {
  setupToken = undefined
  try { storage?.removeItem(SETUP_KEY) } catch { /* 저장소가 막혀 있으면 메모리만 비운다 */ }
}

// 모듈을 불러올 때 한 번: 주소의 값을 저장소로 옮기고 주소에서 지운다(공유·기록에 남지 않게).
if (typeof window !== 'undefined') {
  const rest = rememberSetupToken(window.location.search, window.sessionStorage)
  if (rest !== null) window.history.replaceState(null, '', `${window.location.pathname}${rest}${window.location.hash}`)
}

/** 토큰이 있을 때만 Authorization Bearer, 설정 일회용 값이 있으면 X-Aether-Setup-Token. 질의 문자열에 token을 넣지 않는다. */
export function authHeaders(): Record<string, string> {
  return {
    ...(clientToken ? { Authorization: `Bearer ${clientToken}` } : {}),
    ...(setupToken ? { 'X-Aether-Setup-Token': setupToken } : {}),
  }
}
