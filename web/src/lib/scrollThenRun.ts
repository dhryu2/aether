import { prefersReducedMotion } from './chatFlight'

/**
 * 대화 목록을 바닥까지 부드럽게 내린 뒤 run을 부른다(전송 전 말풍선 비행이 스크롤과 겹치지 않게).
 *  - 이미 바닥(bottomPx 이내)·목록 없음·움직임 줄이기·scrollTo 미지원이면 대기 없이 바로 run하고 null을 돌려준다.
 *  - 내려가는 중이면 취소 함수를 돌려준다. 도착하거나 maxMs가 지나면(scrollend 미지원·아주 긴 스크롤 대비) 바닥에 고정하고 run한다.
 */
export function scrollThenRun(el: HTMLElement | null, run: () => void, bottomPx: number, maxMs = 700): (() => void) | null {
  const dist = () => (el ? el.scrollHeight - el.scrollTop - el.clientHeight : 0)
  if (!el || dist() <= bottomPx || prefersReducedMotion() || typeof el.scrollTo !== 'function') {
    if (el) el.scrollTop = el.scrollHeight
    run()
    return null
  }
  const start = Date.now()
  let timer: ReturnType<typeof setTimeout> | undefined
  const tick = () => {
    if (dist() > bottomPx && Date.now() - start < maxMs) {
      timer = setTimeout(tick, 16)
      return
    }
    el.scrollTop = el.scrollHeight // 안전 타임아웃으로 끝났어도 바닥에 맞춘다
    run()
  }
  el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' })
  timer = setTimeout(tick, 16)
  return () => clearTimeout(timer)
}
