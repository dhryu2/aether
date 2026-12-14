// 모바일 홈 3개 탭(기다림 · 세션 · 검토) 사이의 실시간 좌우 스와이프 전환.
//   드래그 중에는 페이저 트랙(transform)과 하단 유리 탭바의 선택 알약(--home-tab-pos)을 손가락에 1:1로 맞춰
//   리렌더 없이 60fps로 움직인다. 검토 상세 화면이나 대화방·모달이 열려 있으면 동작하지 않는다.
import { useEffect, type RefObject } from 'react'
import { actions, getState, type MobileTopTab } from '../../lib/store'
import {
  EDGE_PX,
  LOCK_PX,
  hasHorizontalScrollAncestor,
  nextTabIndex,
  pagerOffset,
  releaseVelocity,
  standalone,
} from '../../lib/edgeSwipe'

export const MOBILE_TOP_TABS: readonly MobileTopTab[] = ['waiting', 'sessions', 'review']

export function useHomeTabSwipe(
  enabled: boolean,
  hostRef: RefObject<HTMLElement | null>,
  trackRef: RefObject<HTMLElement | null>,
) {
  useEffect(() => {
    if (!enabled) return
    const host = hostRef.current
    if (!host) return

    let g: null | {
      x0: number
      y0: number
      w: number
      tabIdx: number
      dragging: boolean
      dx: number
      lastX: number
      lastT: number
      v: number
    } = null

    const onStart = (e: TouchEvent) => {
      g = null
      const s = getState()
      if (e.touches.length !== 1 || !s.isNarrow || s.mobileInChat || s.drawerOpen) return
      if (document.querySelector('[aria-modal="true"]')) return
      // 검토 상세 화면이 열려 있으면 그쪽 뒤로가기 스와이프에 양보한다.
      if (host.querySelector('[data-review-detail-open="1"]')) return
      const t = e.touches[0]
      // 일반 Safari 탭에서는 양끝 24px가 브라우저 앞/뒤 제스처 영역이라 피한다.
      if (!standalone() && (t.clientX <= EDGE_PX || t.clientX >= window.innerWidth - EDGE_PX)) return
      if (hasHorizontalScrollAncestor(e.target, host)) return
      const tabIdx = Math.max(0, MOBILE_TOP_TABS.indexOf(s.mobileTopTab))
      const w = host.getBoundingClientRect().width
      if (w <= 0) return
      g = { x0: t.clientX, y0: t.clientY, w, tabIdx, dragging: false, dx: 0, lastX: t.clientX, lastT: e.timeStamp, v: 0 }
    }

    const onMove = (e: TouchEvent) => {
      if (!g) return
      const t = e.touches[0]
      const dx = t.clientX - g.x0
      const dy = t.clientY - g.y0
      if (!g.dragging) {
        if (Math.hypot(dx, dy) < LOCK_PX) return
        if (Math.abs(dy) >= Math.abs(dx)) { g = null; return }
        g.dragging = true
        host.dataset.pagerDragging = '1'
      }
      e.preventDefault()
      const dt = e.timeStamp - g.lastT
      if (dt > 0) g.v = (t.clientX - g.lastX) / dt
      g.lastX = t.clientX
      g.lastT = e.timeStamp
      g.dx = dx
      const { px, tabPos } = pagerOffset(g.tabIdx, MOBILE_TOP_TABS.length, dx, g.w)
      const track = trackRef.current
      if (track) track.style.transform = `translate3d(${px}px, 0, 0)`
      host.style.setProperty('--home-tab-pos', String(tabPos))
    }

    const onEnd = (e: TouchEvent) => {
      if (!g?.dragging) { g = null; return }
      const v = releaseVelocity(g.v, e.timeStamp - g.lastT)
      const nextIdx = nextTabIndex(g.tabIdx, MOBILE_TOP_TABS.length, g.dx, g.w, v)
      const curIdx = g.tabIdx
      g = null
      delete host.dataset.pagerDragging
      host.style.removeProperty('--home-tab-pos')
      const track = trackRef.current
      if (track) track.style.transform = `translate3d(${-nextIdx * 100}%, 0, 0)`
      if (nextIdx !== curIdx) {
        actions.setMobileTopTab(MOBILE_TOP_TABS[nextIdx]!)
      }
    }

    host.addEventListener('touchstart', onStart, { passive: true })
    host.addEventListener('touchmove', onMove, { passive: false })
    host.addEventListener('touchend', onEnd)
    host.addEventListener('touchcancel', onEnd)
    return () => {
      delete host.dataset.pagerDragging
      host.style.removeProperty('--home-tab-pos')
      host.removeEventListener('touchstart', onStart)
      host.removeEventListener('touchmove', onMove)
      host.removeEventListener('touchend', onEnd)
      host.removeEventListener('touchcancel', onEnd)
    }
  }, [enabled, hostRef, trackRef])
}
