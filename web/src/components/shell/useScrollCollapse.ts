// 스크롤 양을 0~1(--scroll-p)로 바꿔 유리 머리글이 서서히 나타나게 한다. 리렌더 없이 스타일 변수만 갱신한다.
import { useEffect, type RefObject } from 'react'

/** scrollTop이 threshold에 이르면 1. 숫자가 아니거나 음수(당겨서 새로고침의 고무줄 구간)는 0. */
export function scrollCollapseProgress(scrollTop: number, threshold: number): number {
  if (!(scrollTop > 0) || !(threshold > 0)) return 0
  return Math.min(1, scrollTop / threshold)
}

export function useScrollCollapse(scrollerEl: HTMLElement | null, targetRef: RefObject<HTMLElement | null>, threshold = 48) {
  useEffect(() => {
    const target = targetRef.current
    if (!target) return
    const apply = () => target.style.setProperty('--scroll-p', String(scrollCollapseProgress(scrollerEl?.scrollTop ?? 0, threshold)))
    apply() // 연결되는 순간 현재 위치로 맞춘다. 요소가 없으면 0.
    if (!scrollerEl) return
    let raf = 0
    const onScroll = () => {
      if (raf) return
      raf = requestAnimationFrame(() => { raf = 0; apply() })
    }
    scrollerEl.addEventListener('scroll', onScroll, { passive: true })
    return () => {
      scrollerEl.removeEventListener('scroll', onScroll)
      if (raf) cancelAnimationFrame(raf)
    }
  }, [scrollerEl, targetRef, threshold])
}
