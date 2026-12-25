// 다른 Aether 서버 주소 북마크. 지금 브라우저의 이 주소(localStorage)에만 저장한다. React를 모른다.

export type ServerBookmark = { id: string; name: string; url: string }
export type BookmarkError = 'invalid_url' | 'duplicate' | 'limit' | 'storage'

const KEY = 'aether.serverBookmarks'
export const BOOKMARK_LIMIT = 20
const NAME_MAX = 60

/** http·https 주소만 받는다. 계정 정보가 있으면 거절하고, 질의·해시·끝 슬래시는 버린다. */
export function normalizeServerUrl(raw: string): string | null {
  let u: URL
  try { u = new URL(raw.trim()) } catch { return null }
  if ((u.protocol !== 'http:' && u.protocol !== 'https:') || u.username || u.password) return null
  return u.origin + u.pathname.replace(/\/+$/, '')
}

export const isCurrentServer = (url: string, origin: string): boolean => new URL(url).origin === origin

const nameOf = (name: string, url: string) => name.trim().slice(0, NAME_MAX) || new URL(url).host

/** 저장된 글을 읽는다. 저장할 때와 같은 검사를 다시 하고, 걸리는 줄은 버린다. */
function parse(text: string | null): ServerBookmark[] {
  let raw: unknown
  try { raw = JSON.parse(text ?? '[]') } catch { return [] }
  if (!Array.isArray(raw)) return []
  const out: ServerBookmark[] = []
  for (const item of raw as Partial<ServerBookmark>[]) {
    if (!item || typeof item.id !== 'string' || typeof item.name !== 'string' || typeof item.url !== 'string') continue
    const url = normalizeServerUrl(item.url)
    if (!url || out.some((b) => b.url === url || b.id === item.id)) continue
    out.push({ id: item.id, name: nameOf(item.name, url), url })
    if (out.length === BOOKMARK_LIMIT) break
  }
  return out
}

// 같은 글이면 같은 배열을 돌려준다(useSyncExternalStore가 요구한다).
let cache: { text: string | null; list: ServerBookmark[] } = { text: null, list: [] }
const listeners = new Set<() => void>()

export function readBookmarks(): ServerBookmark[] {
  let text: string | null = null
  try { text = localStorage.getItem(KEY) } catch { /* 저장소가 막혀 있으면 빈 목록 */ }
  if (text !== cache.text) cache = { text, list: parse(text) }
  return cache.list
}

export function subscribeBookmarks(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

function write(list: ServerBookmark[]): BookmarkError | null {
  try { localStorage.setItem(KEY, JSON.stringify(list)) } catch { return 'storage' }
  listeners.forEach((l) => l())
  return null
}

/** id가 있으면 고치고 없으면 더한다. 실패 이유를 돌려주고, 성공이면 null이다. */
export function saveBookmark(input: { id?: string; name: string; url: string }): BookmarkError | null {
  const url = normalizeServerUrl(input.url)
  if (!url) return 'invalid_url'
  const list = readBookmarks()
  if (list.some((b) => b.url === url && b.id !== input.id)) return 'duplicate'
  const name = nameOf(input.name, url)
  if (list.some((b) => b.id === input.id)) return write(list.map((b) => (b.id === input.id ? { id: b.id, name, url } : b)))
  if (list.length >= BOOKMARK_LIMIT) return 'limit'
  // randomUUID는 http 주소에서 없어서 쓰지 않는다.
  return write([...list, { id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`, name, url }])
}

export function removeBookmark(id: string): BookmarkError | null {
  return write(readBookmarks().filter((b) => b.id !== id))
}
