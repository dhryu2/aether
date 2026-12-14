// 모바일 목록 화면의 당겨서 새로고침(Pull-to-Refresh) 제스처 훅.
//   스크롤이 맨 위(scrollTop <= 0)일 때 아래로 당기면 고무줄 저항 거리를 갱신하고,
//   임계 거리(PULL_THRESHOLD)를 넘어 놓으면 새로고침을 실행한다. 가로 스와이프와는 방향 잠금으로 충돌을 막는다.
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
    const el = scrollRef.current
    if (!el) return

    let g: null | { x0: number; y0: number; active: boolean; dist: number } = null

    const onStart = (e: TouchEvent) => {
      g = null
      if (busyRef.current || e.touches.length !== 1 || el.scrollTop > 1) return
      if (document.querySelector('[aria-modal="true"]')) return
      const t = e.touches[0]
      g = { x0: t.clientX, y0: t.clientY, active: false, dist: 0 }
    }

    const onMove = (e: TouchEvent) => {
      if (!g) return
      const t = e.touches[0]
      const dx = t.clientX - g.x0
      const dy = t.clientY - g.y0
      if (!g.active) {
        if (Math.hypot(dx, dy) < LOCK_PX) return
        // 가로로 움직이거나 위로 스크롤하면 곧바로 포기해 홈 탭 스와이프·일반 스크롤을 방해하지 않는다.
        if (dy <= 0 || Math.abs(dx) >= Math.abs(dy) || el.scrollTop > 1) { g = null; return }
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

    el.addEventListener('touchstart', onStart, { passive: true })
    el.addEventListener('touchmove', onMove, { passive: false })
    el.addEventListener('touchend', onEnd)
    el.addEventListener('touchcancel', onEnd)
    return () => {
      el.removeEventListener('touchstart', onStart)
      el.removeEventListener('touchmove', onMove)
      el.removeEventListener('touchend', onEnd)
      el.removeEventListener('touchcancel', onEnd)
    }
  }, [enabled, scrollRef])

  return state
}
