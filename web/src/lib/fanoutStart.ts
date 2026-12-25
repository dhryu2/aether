import { reportClientError } from './errorReporting'
// 같은 일을 여러 장으로 시작 — 화면이 있는 만들기·보내기 문을 순서대로 여러 번 부른다.
// 새 묶음 REST는 없다. 한 장이 실패해도 이미 만든 장은 지우지 않는다.

export type FanoutCreateInput = {
  provider: string
  cwd?: string
  model?: string
  isolateWorkspace?: boolean
  baseBranch?: string
  name?: string
}

export type FanoutCreated = { provider: string; id: string }
export type FanoutFailed = { provider: string; error: string; phase: 'create' | 'send' }

export type FanoutResult = {
  created: FanoutCreated[]
  failed: FanoutFailed[]
  firstId: string | null
}

function errText(e: unknown): string {
  return String((e as Error)?.message ?? e)
}

export type FanoutGroup = { at: number; prompt: string; sessionIds: string[] }

const FANOUT_GROUPS_KEY = 'aether.fanoutGroups'
const MAX_FANOUT_GROUPS = 10

export function loadFanoutGroups(): FanoutGroup[] {
  if (typeof localStorage === 'undefined') return []
  try {
    const raw = localStorage.getItem(FANOUT_GROUPS_KEY)
    const parsed = raw ? (JSON.parse(raw) as unknown) : []
    if (!Array.isArray(parsed)) return []
    return parsed.filter(
      (g): g is FanoutGroup =>
        !!g &&
        typeof g === 'object' &&
        typeof (g as FanoutGroup).at === 'number' &&
        Array.isArray((g as FanoutGroup).sessionIds) &&
        (g as FanoutGroup).sessionIds.length >= 2,
    )
  } catch {
    return []
  }
}

export function rememberFanoutGroup(prompt: string, sessionIds: readonly string[]): void {
  if (typeof localStorage === 'undefined' || sessionIds.length < 2) return
  try {
    const next: FanoutGroup[] = [{ at: Date.now(), prompt: prompt.slice(0, 120), sessionIds: [...sessionIds] }, ...loadFanoutGroups()].slice(0, MAX_FANOUT_GROUPS)
    localStorage.setItem(FANOUT_GROUPS_KEY, JSON.stringify(next))
  } catch {
    /* 저장 불가 환경 무시 */
  }
}

/**
 * 고른 서비스마다 세션 한 장을 만들고, 만들기에 성공한 장에만 같은 글을 보낸다.
 * 순서는 호출자가 준 providers 그대로다. 삭제는 없다.
 */
export async function startSameWorkFanout(opts: {
  providers: readonly string[]
  prompt: string
  base: Omit<FanoutCreateInput, 'provider'>
  create: (input: FanoutCreateInput) => Promise<{ id: string }>
  send?: (id: string, text: string) => Promise<void>
}): Promise<FanoutResult> {
  const created: FanoutCreated[] = []
  const failed: FanoutFailed[] = []
  const text = opts.prompt.trim()
  for (const provider of opts.providers) {
    if (!provider) continue
    let id: string
    try {
      const r = await opts.create({ ...opts.base, provider })
      id = r.id
    } catch (e) {
      reportClientError(e, { component: 'session', operation: 'web.fanout.create' })
      failed.push({ provider, error: errText(e), phase: 'create' })
      continue
    }
    if (!id) {
      failed.push({ provider, error: 'empty id', phase: 'create' })
      continue
    }
    created.push({ provider, id })
    if (!text || !opts.send) continue
    try {
      await opts.send(id, text)
    } catch (e) {
      failed.push({ provider, error: errText(e), phase: 'send' })
    }
  }
  if (created.length >= 2) rememberFanoutGroup(text, created.map((c) => c.id))
  return { created, failed, firstId: created[0]?.id ?? null }
}
