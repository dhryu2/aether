// 모바일 목록 화면의 당겨서 새로고침(Pull-to-Refresh) 제스처 훅.
//   로딩·빈 화면·목록 전환으로 ref 대상 DOM이 바뀌어도 놓치지 않도록 window에 리스너를 걸고 터치 시점에 ref를 확인한다.
import { useEffect, useRef, useState, type RefObject } from 'react'
import { LOCK_PX, PULL_THRESHOLD, pullDistance, shouldTriggerPull } from '../../lib/edgeSwipe'

const MIN_SPIN_MS = 320

export type PullState = {
  distance: number
  pulling: boolean
  refreshing: boolean
}

export function usePullToRefresh(
  scrollRef: RefObject<HTMLElement | null>,
  onRefresh: () => Promise<unknown> | void,
  enabled: boolean,
): PullState {
  const [state, setState] = useState<PullState>({ distance: 0, pulling: false, refreshing: false })
  const refreshRef = useRef(onRefresh)
  const busyRef = useRef(false)
  useEffect(() => { refreshRef.current = onRefresh }, [onRefresh])

  useEffect(() => {
    if (!enabled) return

    let g: null | { el: HTMLElement; x0: number; y0: number; active: boolean; dist: number } = null

    const onStart = (e: TouchEvent) => {
      g = null
      const el = scrollRef.current
      if (!el || !(e.target instanceof Node) || !el.contains(e.target)) return
      if (busyRef.current || e.touches.length !== 1 || el.scrollTop > 1) return
      if (document.querySelector('[aria-modal="true"]')) return
      const t = e.touches[0]
      g = { el, x0: t.clientX, y0: t.clientY, active: false, dist: 0 }
    }

    const onMove = (e: TouchEvent) => {
      if (!g) return
      const t = e.touches[0]
      const dx = t.clientX - g.x0
      const dy = t.clientY - g.y0
      if (!g.active) {
        if (Math.hypot(dx, dy) < LOCK_PX) return
        // 가로로 움직이거나 위로 스크롤하면 곧바로 포기해 홈 탭 스와이프·일반 스크롤을 방해하지 않는다.
        if (dy <= 0 || Math.abs(dx) >= Math.abs(dy) || g.el.scrollTop > 1) { g = null; return }
        g.active = true
      }
      if (dy <= 0) {
        g.dist = 0
        setState({ distance: 0, pulling: true, refreshing: false })
        return
      }
      e.preventDefault()
      const dist = pullDistance(dy)
      g.dist = dist
      setState({ distance: dist, pulling: true, refreshing: false })
    }

    const onEnd = () => {
      if (!g?.active) { g = null; return }
      const trigger = shouldTriggerPull(g.dist)
      g = null
      if (!trigger) {
        setState({ distance: 0, pulling: false, refreshing: false })
        return
      }
      busyRef.current = true
      setState({ distance: PULL_THRESHOLD, pulling: false, refreshing: true })
      const started = Date.now()
      void Promise.resolve()
        .then(() => refreshRef.current())
        .catch(() => { /* 화면별 오류 처리에 맡긴다 */ })
        .finally(() => {
          const wait = Math.max(0, MIN_SPIN_MS - (Date.now() - started))
          window.setTimeout(() => {
            busyRef.current = false
            setState({ distance: 0, pulling: false, refreshing: false })
          }, wait)
        })
    }

    window.addEventListener('touchstart', onStart, { passive: true })
    window.addEventListener('touchmove', onMove, { passive: false })
    window.addEventListener('touchend', onEnd)
    window.addEventListener('touchcancel', onEnd)
    return () => {
      window.removeEventListener('touchstart', onStart)
      window.removeEventListener('touchmove', onMove)
      window.removeEventListener('touchend', onEnd)
      window.removeEventListener('touchcancel', onEnd)
    }
  }, [enabled, scrollRef])

  return state
}
