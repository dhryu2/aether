// 오프스크린 대화 캐시(convos) LRU 상한 관리.
// 오래 열어 둔 탭에서 수십 개 세션을 오가며 메모리가 무한 증가하지 않도록
// 현재 화면에 보이거나 진행 중인 작업·미결 카드가 있는 세션만 보호하고 가장 오래된 캐시를 비운다.

export const MAX_CACHED_CONVOS = 12

/** 최근 접근 순서를 갱신한다(끝이 최신). */
export function touchOrder(order: string[], id: string): void {
  const idx = order.indexOf(id)
  if (idx >= 0) order.splice(idx, 1)
  order.push(id)
}

/** 삭제된 세션을 접근 순서 목록에서 뺀다. */
export function removeOrder(order: string[], id: string): void {
  const idx = order.indexOf(id)
  if (idx >= 0) order.splice(idx, 1)
}

/**
 * 상한(cap)을 넘긴 비보호 세션 id를 오래된 순서대로 골라 돌려준다.
 * 보호 대상(보이는 칸·전송 중·로딩 중·미결 카드)은 상한을 넘더라도 비우지 않는다.
 */
export function pickEvictableConvos(
  order: readonly string[],
  protectedIds: ReadonlySet<string>,
  cap = MAX_CACHED_CONVOS,
): string[] {
  let remaining = order.length
  if (remaining <= cap) return []
  const evict: string[] = []
  for (const id of order) {
    if (remaining <= cap) break
    if (protectedIds.has(id)) continue
    evict.push(id)
    remaining -= 1
  }
  return evict
}
