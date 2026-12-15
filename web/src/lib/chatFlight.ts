/**
 * 채팅 말풍선이 "입력창에서 날아오르는" 움직임에 필요한 좌표 계산.
 *
 * - 입력창(Composer)은 전송하는 순간 자기 글 칸의 위치를 세션별로 적어 둔다(recordFlightOrigin).
 *   화면을 여러 칸으로 나눠도 칸마다 자기 입력창 좌표만 쓰도록 문서 전체에서 textarea를 찾지 않는다.
 * - 새로 붙은 내 말풍선은 처음 그려질 때 그 좌표를 한 번만 꺼내(consumeFlightOrigin) 출발점으로 삼는다.
 * - 이미 있던 말들이 새 말에 밀려 올라가는 거리(computePushUpDeltas)도 여기서 계산한다.
 * 계산 함수는 DOM 없이 시험할 수 있다. DOM을 만지는 것은 launchFlight 하나다.
 */

export type FlightRect = { left: number; top: number; right: number; bottom: number; width: number; height: number }

const origins = new Map<string, { rect: FlightRect; at: number }>()

export function recordFlightOrigin(sessionId: string, rect: FlightRect | null, now = Date.now()): void {
  if (rect) origins.set(sessionId, { rect, at: now })
  else origins.delete(sessionId)
}

/** 한 번 꺼내면 지운다. 오래된 좌표(다른 기기에서 보낸 말, 자동 전송)는 출발점으로 쓰지 않는다. */
export function consumeFlightOrigin(sessionId: string, maxAgeMs = 1500, now = Date.now()): FlightRect | null {
  const hit = origins.get(sessionId)
  if (!hit) return null
  origins.delete(sessionId)
  return now - hit.at <= maxAgeMs ? hit.rect : null
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v))

/** 말풍선의 최종 자리에서 입력창 쪽 출발점까지의 이동량. 출발점을 모르면 아래에서 곧게 올라온다. */
export function computeFlightDelta(origin: FlightRect | null, target: FlightRect): { dx: number; dy: number } {
  if (!origin) return { dx: 0, dy: 96 }
  const rawDx = origin.left + Math.min(origin.width * 0.68, origin.width - 24) - (target.left + target.width * 0.5)
  // 대화가 짧거나 스크롤 위치가 어긋나도 입력창 밖으로 솟아오르는 것이 보이게 최소 76px은 올라온다.
  const rawDy = Math.max(76, Math.min(260, origin.top - target.top + 18))
  return { dx: Math.round(clamp(rawDx, -180, 180)), dy: Math.round(rawDy) }
}

/** 남아 있는 말이 위로 밀린 거리. 8px 미만(글자 몇 개가 자란 정도)은 무시하고 180px에서 자른다. */
export function computePushUpDeltas<K>(
  prevTops: ReadonlyMap<K, number>,
  nextTops: ReadonlyMap<K, number>,
  excludeKeys: ReadonlySet<K>,
): Map<K, number> {
  const out = new Map<K, number>()
  for (const [key, next] of nextTops) {
    if (excludeKeys.has(key)) continue
    const prev = prevTops.get(key)
    if (prev === undefined) continue
    const d = prev - next
    if (d >= 8) out.set(key, Math.min(d, 180))
  }
  return out
}

export function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

/**
 * 막 붙은 내 말풍선(`el`)에 출발점까지의 이동량을 CSS 변수로 심는다. 첫 페인트 전에 불러야 한다(ref 콜백).
 * `box`는 실제로 보이는 말풍선 상자다(바깥 줄이 대화 열 전체 폭일 때 그 안의 풍선).
 */
export function launchFlight(el: HTMLElement, sessionId: string, box: Element = el): void {
  const origin = consumeFlightOrigin(sessionId)
  if (prefersReducedMotion()) return
  // 등장 애니메이션의 첫 장면(축소·이동)이 이미 걸려 있어 그대로 재면 좌표가 틀린다. 잠깐 끄고 잰다.
  el.style.animation = 'none'
  const r = box.getBoundingClientRect()
  el.style.animation = ''
  // 전송하면 대화 칸이 바닥으로 따라 내려가므로(useStickyBottom) 아직 남은 스크롤만큼 위가 최종 자리다.
  const scroller = el.closest('.stream-scroll')
  const pending = scroller ? Math.max(0, scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop) : 0
  const target = { left: r.left, right: r.right, width: r.width, height: r.height, top: r.top - pending, bottom: r.bottom - pending }
  const { dx, dy } = computeFlightDelta(origin, target)
  el.style.setProperty('--flight-dx', `${dx}px`)
  el.style.setProperty('--flight-dy', `${dy}px`)
}
