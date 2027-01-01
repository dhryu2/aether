import type { ConvoItem } from '../lib/store'
import { ctxPctFromTokens } from '../lib/format'
import { lastUsageOf } from '../lib/agentEvents'
import type { AetherEvent } from '../lib/types'

/**
 * 컨텍스트 사용률 상태.
 * - `known: false`: 아직 사용량을 한 번도 받지 않은 새 세션.
 * - `known: true, pct: null`: 압축·초기화 직후 재측정 대기 상태(`maxTokens: 0`).
 * - `known: true, pct: number`: 측정된 사용률(%).
 */
export function ctxStateOf(items: ConvoItem[] | undefined): { pct: number | null; known: boolean } {
  const wire = items?.filter((e): e is AetherEvent => e.kind !== 'local_user' && e.kind !== 'local_notice')
  const usage = lastUsageOf(wire)
  if (!usage) return { pct: null, known: false }
  return { pct: ctxPctFromTokens(usage.totalTokens, usage.maxTokens), known: true }
}

export function ctxOf(items: ConvoItem[] | undefined): number | null {
  return ctxStateOf(items).pct
}
