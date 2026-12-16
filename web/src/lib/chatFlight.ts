/**
 * 보낸 말이 입력창 알약에서 떨어져 나와 말풍선 자리로 날아가는 움직임.
 *
 * - 입력창(Composer)은 보내는 순간 알약의 좌표와 색을 비행표로 적어 둔다(armFlight).
 *   화면을 여러 칸으로 나눠도 칸마다 자기 입력창 좌표만 적는다.
 * - 새 말풍선이 처음 그려질 때(첫 페인트 전) 같은 세션·같은 글의 비행표를 가져가(landFlight) 최종 자리를 잰다.
 *   그리고 문서 맨 위의 고정 층(입력창보다 위)에 같은 모양의 상자를 만들어 알약에서 말풍선 자리까지 옮긴다.
 *   목록 밖에 있으므로 입력창에 가려지지 않고, 임시 말풍선이 서버 확정본으로 바뀌어도 끊기지 않는다.
 * - 나는 동안 진짜 말풍선은 자리만 차지하고 숨는다(flightHides). 도착하는 프레임에 고정 층 상자가 사라지고 진짜가 보인다.
 * 계산과 비행표는 DOM 없이 시험할 수 있다. DOM을 만지는 것은 landFlight 하나다.
 */

export type FlightRect = { left: number; top: number; width: number; height: number }

export type Flight = {
  id: number
  /** 이 입력창이 속한 세션 id들(방 id와 실행 id). 대화 칸은 둘 중 하나로 말풍선을 그린다. */
  ids: readonly string[]
  text: string
  origin: FlightRect
  originBg: string
  at: number
  /** 착지한 말풍선의 key. 정해지기 전에는 같은 글의 임시 말풍선을 숨긴다. */
  bind?: string
}

export const FLIGHT_MS = 400
const EASE = 'cubic-bezier(0.22, 1, 0.36, 1)'
const CLAIM_MS = 1000 // 이 안에 말풍선이 그려지지 않으면(전송 실패·다른 칸) 비행표를 버린다

let flights: readonly Flight[] = []
let nextId = 1
const listeners = new Set<() => void>()
const commit = (next: readonly Flight[]) => {
  flights = next
  for (const fn of listeners) fn()
}

export const subscribeFlights = (fn: () => void) => {
  listeners.add(fn)
  return () => void listeners.delete(fn)
}
export const getFlights = () => flights

export function armFlight(ids: readonly string[], text: string, origin: FlightRect, originBg: string, now = Date.now()): number {
  const id = nextId++
  commit([...flights, { id, ids, text, origin, originBg, at: now }])
  setTimeout(() => {
    if (flights.some((f) => f.id === id && !f.bind)) finishFlight(id)
  }, CLAIM_MS)
  return id
}

export function finishFlight(id: number): void {
  if (flights.some((f) => f.id === id)) commit(flights.filter((f) => f.id !== id))
}

/** 아직 착지하지 않은, 이 세션·이 글의 가장 오래된 비행표를 가져가 말풍선 key에 묶는다. */
export function claimFlight(sessionId: string, text: string, bind: string, now = Date.now()): Flight | null {
  const hit = flights.find((f) => !f.bind && f.ids.includes(sessionId) && f.text === text && now - f.at <= CLAIM_MS)
  if (!hit) return null
  const bound = { ...hit, bind }
  commit(flights.map((f) => (f.id === hit.id ? bound : f)))
  return bound
}

/**
 * 이 말풍선이 지금 날고 있어 숨겨야 하는가.
 * 착지 전에는 같은 글의 새 말풍선(임시 말풍선·대기 말풍선)만, 착지 뒤에는 묶인 key만 숨긴다.
 */
export function flightHides(list: readonly Flight[], sessionId: string, key: string, text: string, fresh: boolean): boolean {
  return list.some((f) => f.ids.includes(sessionId) && (f.bind ? f.bind === key : fresh && f.text === text))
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

const landings = new Map<() => void, readonly string[]>()
/** 대화 칸이 닫히거나 다른 세션으로 바뀌면 그 세션의 비행을 바로 끝낸다(남은 상자가 새 화면 위를 날지 않게). */
export function landFlightsOf(sessionId: string): void {
  for (const [land, ids] of [...landings]) if (ids.includes(sessionId)) land()
}

let layer: HTMLDivElement | null = null
/** 입력창(겹침 순서 10)보다 위, 세션 전환 막(15)과 창들보다 아래에 깔린 문서 전체 고정 층. */
function flightLayer(): HTMLDivElement {
  if (layer?.isConnected) return layer
  layer = document.createElement('div')
  layer.className = 'flight-layer'
  layer.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:12;overflow:hidden'
  document.body.appendChild(layer)
  return layer
}

/**
 * 막 그려진 말풍선 상자(`el`, `.bubble-user`)가 비행표를 가져가면 고정 층에서 알약→말풍선 비행을 시작한다.
 * 첫 페인트 전에 불러야 한다(ref 콜백). 크기를 늘리지 않고 실제 left·top·width·height를 옮겨 글자가 찌그러지지 않는다.
 */
export function landFlight(el: HTMLElement, sessionId: string, key: string, text: string): void {
  const flight = claimFlight(sessionId, text, key)
  if (!flight) return
  // 보내면 대화 칸이 바닥으로 따라 내려가므로(useStickyBottom) 아직 남은 스크롤만큼 위가 최종 자리다.
  const scroller = el.closest('.stream-scroll')
  const measure = (): FlightRect => {
    const r = el.getBoundingClientRect()
    const pending = scroller ? Math.max(0, scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop) : 0
    return { left: r.left, top: r.top - pending, width: r.width, height: r.height }
  }
  const cs = getComputedStyle(el)
  const o = flight.origin
  const pill = document.createElement('div')
  pill.textContent = el.textContent
  pill.style.cssText = 'position:fixed;margin:0;box-sizing:border-box;overflow:hidden;text-align:left;will-change:left,top,width,height'
  Object.assign(pill.style, {
    fontFamily: cs.fontFamily,
    fontSize: cs.fontSize,
    fontWeight: cs.fontWeight,
    lineHeight: cs.lineHeight,
    letterSpacing: cs.letterSpacing,
    padding: cs.padding,
    whiteSpace: cs.whiteSpace,
    wordBreak: cs.wordBreak,
    overflowWrap: cs.overflowWrap,
    color: cs.color,
    border: cs.border,
    opacity: cs.opacity,
  })
  flightLayer().appendChild(pill)
  const keys = (t: FlightRect): Keyframe[] => [
    { left: `${o.left}px`, top: `${o.top}px`, width: `${o.width}px`, height: `${o.height}px`, borderRadius: '26px', backgroundColor: flight.originBg },
    { backgroundColor: cs.backgroundColor, offset: 0.14 },
    { left: `${t.left}px`, top: `${t.top}px`, width: `${t.width}px`, height: `${t.height}px`, borderRadius: cs.borderRadius, backgroundColor: cs.backgroundColor },
  ]
  let target = measure()
  const anim = pill.animate(keys(target), { duration: FLIGHT_MS, easing: EASE, fill: 'forwards' })
  // 나는 동안 말풍선 자리가 바뀌면(아래에 응답 줄이 붙어 밀림, 위에서 읽다 보내 스크롤이 내려감) 도착점을 따라 옮긴다.
  //   도착점만 바꾸므로 지금 위치는 진행률만큼만 움직여 끊기지 않고, 착지 순간 진짜 말풍선과 정확히 겹친다.
  const follow = () => {
    if (done) return
    if (!el.isConnected) return land()
    const t = measure()
    if (Math.max(Math.abs(t.left - target.left), Math.abs(t.top - target.top), Math.abs(t.width - target.width), Math.abs(t.height - target.height)) > 0.5) {
      target = t
      ;(anim.effect as KeyframeEffect).setKeyframes(keys(t))
    }
    requestAnimationFrame(follow)
  }
  requestAnimationFrame(follow)
  let done = false
  const land = () => {
    if (done) return
    done = true
    landings.delete(land)
    pill.remove()
    finishFlight(flight.id)
  }
  landings.set(land, flight.ids)
  anim.finished.then(land, land)
  setTimeout(land, FLIGHT_MS + 80) // 탭이 숨겨져 애니메이션이 멈춰도 말풍선이 숨은 채 남지 않게
}
