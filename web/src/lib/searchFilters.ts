/**
 * 검색 필터 URL. HTTP·React 없음.
 */
import type { SearchRoleFilter, SearchStatusFilter } from './brain'

export type SearchFilterOpts = {
  q: string
  sort?: 'relevance' | 'recent' | 'oldest'
  chatOnly?: boolean
  role?: SearchRoleFilter
  projectCwd?: string
  status?: SearchStatusFilter
  sessionId?: string
  fromTs?: number
  toTs?: number
  limit?: number
  offset?: number
  includeTitle?: boolean
}

/** 값이 있는 칸만 담은 질의 객체. 빈 문자열은 칸 없음. */
export function buildSearchQuery(opts: SearchFilterOpts): Record<string, string> {
  const out: Record<string, string> = { q: opts.q }
  if (opts.sort === 'recent') out.sort = 'newest'
  else if (opts.sort === 'oldest') out.sort = 'oldest'
  if (opts.role && opts.role !== 'all') out.role = opts.role
  if (opts.chatOnly && opts.role !== 'tool') out.chatOnly = '1'
  if (opts.projectCwd?.trim()) out.projectCwd = opts.projectCwd.trim()
  if (opts.status && opts.status !== 'all') out.status = opts.status
  if (opts.sessionId) out.sessionId = opts.sessionId
  if (typeof opts.fromTs === 'number' && Number.isFinite(opts.fromTs)) out.fromTs = String(opts.fromTs)
  if (typeof opts.toTs === 'number' && Number.isFinite(opts.toTs)) out.toTs = String(opts.toTs)
  if (typeof opts.limit === 'number' && Number.isFinite(opts.limit) && opts.limit > 0) out.limit = String(Math.trunc(opts.limit))
  if (typeof opts.offset === 'number' && Number.isFinite(opts.offset) && opts.offset > 0) out.offset = String(Math.trunc(opts.offset))
  if (opts.includeTitle === false) out.includeTitle = '0'
  return out
}

/** `/api/search?...` 경로. 빈 필터 키는 넣지 않는다. */
export function searchRequestUrl(opts: SearchFilterOpts): string {
  const q = buildSearchQuery(opts)
  const p = new URLSearchParams()
  for (const [k, v] of Object.entries(q)) {
    if (v !== '') p.set(k, v)
  }
  return `/api/search?${p.toString()}`
}
