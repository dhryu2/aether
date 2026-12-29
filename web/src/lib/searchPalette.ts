// 검색 팝업의 순수 계산. 빈 입력의 최근 세션, 최근 검색어, 결과 묶음, 위아래 키 이동.
import type { DeletedSessionRow, SearchHit } from './brain'
import type { WorkspaceRoom } from './types'

/** 빈 입력에서 보이는 최근 세션 수. */
export const RECENT_LIMIT = 8

/** 기기별 최근 검색어 최대 보관 수. */
export const RECENT_QUERY_LIMIT = 8

const RECENT_QUERIES_KEY = 'aether.recentSearchQueries.v1'

/** 보관하지 않은 세션을 사이드바와 같은 기준(마지막 입력, 없으면 마지막 활동)으로 최신순 정렬해 앞에서 limit개. 원본은 건드리지 않는다. */
export function recentRooms(rooms: readonly WorkspaceRoom[], limit = RECENT_LIMIT): WorkspaceRoom[] {
  const ts = (r: WorkspaceRoom) => r.lastInputAt ?? r.lastActivityAt ?? 0
  return rooms.filter((r) => !r.archivedAt).sort((a, b) => ts(b) - ts(a)).slice(0, limit)
}

/** 결과 한 건의 고유 키. 같은 id(예: 제목 일치 seq=0)라도 세션마다 구분된다. */
export const hitKey = (hit: Pick<SearchHit, 'sessionId' | 'id' | 'matchedTitle'>) =>
  `${hit.sessionId}:${hit.id}:${hit.matchedTitle && hit.id === 0 ? 't' : 'b'}`

/** 결과 행의 요소 id. 검색 입력칸이 aria-activedescendant로 현재 행을 가리킨다. */
export const hitOptionId = (hitId: number | string) => `search-opt-${String(hitId).replace(/[^a-zA-Z0-9_-]/g, '_')}`

/** 결과를 세션별로 묶고, 화면 표시 순서대로 평탄화한 목록을 함께 돌려준다. */
export function groupSearchHits(results: readonly SearchHit[]): {
  groups: [string, SearchHit[]][]
  flat: SearchHit[]
} {
  const map = new Map<string, SearchHit[]>()
  for (const hit of results) {
    const list = map.get(hit.sessionId)
    if (list) list.push(hit)
    else map.set(hit.sessionId, [hit])
  }
  const groups = [...map.entries()]
  const flat = groups.flatMap(([, hits]) => hits)
  return { groups, flat }
}

/** 페이지네이션으로 이어 받은 결과를 중복 없이 합친다. */
export function mergeSearchResults(prev: readonly SearchHit[], incoming: readonly SearchHit[]): SearchHit[] {
  const seen = new Set(prev.map(hitKey))
  const out = [...prev]
  for (const h of incoming) {
    const k = hitKey(h)
    if (seen.has(k)) continue
    seen.add(k)
    out.push(h)
  }
  return out
}

/** 위아래 키로 옮긴 다음 행. 끝에서 반대쪽 끝으로 돈다. 행이 없으면 -1. */
export function stepActive(current: number, delta: 1 | -1, count: number): number {
  if (count <= 0) return -1
  return (Math.max(0, current) + delta + count) % count
}

/** 세션을 열 수 없는 까닭. 목록에 없거나 기록이 손상됐으면 열지 않고 알린다. */
export function openBlockReason(room: WorkspaceRoom | undefined): 'missing' | 'corrupted' | null {
  if (!room) return 'missing'
  return room.status === 'corrupted' ? 'corrupted' : null
}

export type DeletedRowGroup = { kind: 'talk'; row: DeletedSessionRow } | { kind: 'tools'; key: number; rows: DeletedSessionRow[] }

/** 지운 세션의 줄에서 이어진 tool 줄을 한 묶음으로 만든다. 묶음 key는 첫 줄의 id다. */
export function groupDeletedRows(rows: readonly DeletedSessionRow[]): DeletedRowGroup[] {
  const out: DeletedRowGroup[] = []
  for (const row of rows) {
    const last = out[out.length - 1]
    if (row.role !== 'tool') out.push({ kind: 'talk', row })
    else if (last?.kind === 'tools') last.rows.push(row)
    else out.push({ kind: 'tools', key: row.id, rows: [row] })
  }
  return out
}

/** 최근 검색어 목록에 새 검색어를 맨 앞으로 추가(대소문자 무시 중복 제거, 상한 적용). */
export function addRecentQuery(list: readonly string[], query: string, limit = RECENT_QUERY_LIMIT): string[] {
  const trimmed = query.trim()
  if (trimmed.length < 2) return [...list]
  const key = trimmed.toLowerCase()
  return [trimmed, ...list.filter((q) => q.toLowerCase() !== key)].slice(0, limit)
}

/** 최근 검색어 목록에서 특정 항목 제거. */
export function dropRecentQuery(list: readonly string[], query: string): string[] {
  const key = query.trim().toLowerCase()
  return list.filter((q) => q.toLowerCase() !== key)
}

export function loadRecentQueries(): string[] {
  try {
    if (typeof localStorage === 'undefined') return []
    const raw = localStorage.getItem(RECENT_QUERIES_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed.filter((x): x is string => typeof x === 'string' && x.trim().length >= 2).slice(0, RECENT_QUERY_LIMIT)
  } catch {
    return []
  }
}

export function saveRecentQueries(list: readonly string[]): void {
  try {
    if (typeof localStorage === 'undefined') return
    localStorage.setItem(RECENT_QUERIES_KEY, JSON.stringify(list.slice(0, RECENT_QUERY_LIMIT)))
  } catch {
    /* localStorage 불가 — 이 탭 한정 */
  }
}

/** 세션 목록에서 프로젝트 폴더 경로의 고유 목록을 이름순으로 만든다. */
export function uniqueProjectFolders(rooms: readonly WorkspaceRoom[]): { path: string; name: string }[] {
  const seen = new Map<string, string>()
  for (const r of rooms) {
    const raw = (r.cwd ?? '').trim().replace(/[\\/]+$/, '')
    if (!raw || seen.has(raw)) continue
    const parts = raw.split(/[\\/]/).filter(Boolean)
    seen.set(raw, parts[parts.length - 1] ?? raw)
  }
  return [...seen.entries()]
    .map(([path, name]) => ({ path, name }))
    .sort((a, b) => a.name.localeCompare(b.name) || a.path.localeCompare(b.path))
}
