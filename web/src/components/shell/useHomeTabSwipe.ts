// 모바일 홈 3개 탭(대기 · 세션 · 검토) 사이의 실시간 좌우 스와이프 전환.
//   AuthGate가 뒤늦게 자식을 마운트해도 누락되지 않도록 window에 리스너를 걸고 터치 시점에 ref를 확인한다.
//   드래그 중에는 페이저 트랙(transform)과 하단 유리 탭바의 선택 알약(--home-tab-pos)을 손가락에 1:1로 맞춰
//   리렌더 없이 60fps로 움직인다. 검토 상세 화면이나 대화방·모달이 열려 있으면 동작하지 않는다.
import { useEffect, type RefObject } from 'react'
import { actions, getState, type MobileTopTab } from '../../lib/store'
import {
  EDGE_PX,
  LOCK_PX,
  canScrollHorizontally,
  isEditableTarget,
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

    let g: null | {
      host: HTMLElement
      target: EventTarget | null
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
      const host = hostRef.current
      const track = trackRef.current
      if (!host || !track) return
      if (!(e.target instanceof Node) || !host.contains(e.target)) return
      const s = getState()
      if (e.touches.length !== 1 || !s.isNarrow || s.mobileInChat || s.drawerOpen) return
      if (document.querySelector('[aria-modal="true"]')) return
      // 검토 상세 화면이 열려 있으면 그쪽 뒤로가기 스와이프에 양보한다.
      if (host.querySelector('[data-review-detail-open="1"]')) return
      const t = e.touches[0]
      // 일반 Safari 탭에서는 양끝 24px가 브라우저 앞/뒤 제스처 영역이라 피한다.
      if (!standalone() && (t.clientX <= EDGE_PX || t.clientX >= window.innerWidth - EDGE_PX)) return
      if (isEditableTarget(e.target)) return
      const tabIdx = Math.max(0, MOBILE_TOP_TABS.indexOf(s.mobileTopTab))
      const w = host.getBoundingClientRect().width
      if (w <= 0) return
      g = { host, target: e.target, x0: t.clientX, y0: t.clientY, w, tabIdx, dragging: false, dx: 0, lastX: t.clientX, lastT: e.timeStamp, v: 0 }
    }

    const onMove = (e: TouchEvent) => {
      if (!g) return
      const t = e.touches[0]
      const dx = t.clientX - g.x0
      const dy = t.clientY - g.y0
      if (!g.dragging) {
        if (Math.hypot(dx, dy) < LOCK_PX) return
        if (Math.abs(dy) >= Math.abs(dx)) { g = null; return }
        if (canScrollHorizontally(g.target, g.host, dx)) { g = null; return }
        g.dragging = true
        g.host.dataset.pagerDragging = '1'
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
      g.host.style.setProperty('--home-tab-pos', String(tabPos))
    }

    const onEnd = (e: TouchEvent) => {
      if (!g?.dragging) { g = null; return }
      const { host, tabIdx: curIdx, dx, w, v: rawV, lastT } = g
      const v = releaseVelocity(rawV, e.timeStamp - lastT)
      const nextIdx = nextTabIndex(curIdx, MOBILE_TOP_TABS.length, dx, w, v)
      g = null
      delete host.dataset.pagerDragging
      host.style.removeProperty('--home-tab-pos')
      const track = trackRef.current
      if (track) track.style.transform = `translate3d(${-nextIdx * 100}%, 0, 0)`
      if (nextIdx !== curIdx) {
        actions.setMobileTopTab(MOBILE_TOP_TABS[nextIdx]!)
      }
    }

    window.addEventListener('touchstart', onStart, { passive: true })
    window.addEventListener('touchmove', onMove, { passive: false })
    window.addEventListener('touchend', onEnd)
    window.addEventListener('touchcancel', onEnd)
    return () => {
      const host = hostRef.current
      if (host) {
        delete host.dataset.pagerDragging
        host.style.removeProperty('--home-tab-pos')
      }
      window.removeEventListener('touchstart', onStart)
      window.removeEventListener('touchmove', onMove)
      window.removeEventListener('touchend', onEnd)
      window.removeEventListener('touchcancel', onEnd)
    }
  }, [enabled, hostRef, trackRef])
}
