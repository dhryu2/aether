// 모바일 검토 상세 화면에서 오른쪽으로 스와이프해 목록으로 돌아가는 2층 전환 제스처.
//   가로 스크롤(diff·코드 줄)이나 입력칸 안에서는 가로채지 않고, 일반 Safari 탭의 왼쪽 끝 24px는 브라우저 뒤로가기에 양보한다.
import { useEffect, useRef, type RefObject } from 'react'
import {
  EDGE_PX,
  LOCK_PX,
  canScrollHorizontally,
  isEditableTarget,
  releaseVelocity,
  shouldComplete,
  standalone,
  swipeProgress,
} from '../../lib/edgeSwipe'
import { BACK_PARALLAX_PCT } from '../shell/useEdgeBack'

export function useReviewDetailBack(
  enabled: boolean,
  detailRef: RefObject<HTMLElement | null>,
  listRef: RefObject<HTMLElement | null>,
  dimRef: RefObject<HTMLElement | null>,
  onBack: () => void,
) {
  const onBackRef = useRef(onBack)
  useEffect(() => { onBackRef.current = onBack }, [onBack])

  useEffect(() => {
    if (!enabled) return

    let g: null | {
      detail: HTMLElement
      target: EventTarget | null
      x0: number
      y0: number
      w: number
      dragging: boolean
      dx: number
      lastX: number
      lastT: number
      v: number
    } = null

    const paint = (dx: number) => {
      const p = swipeProgress(dx, g!.w)
      for (const el of [detailRef.current, listRef.current, dimRef.current]) if (el) el.style.transition = 'none'
      if (detailRef.current) detailRef.current.style.transform = `translateX(${p * g!.w}px)`
      if (listRef.current) listRef.current.style.transform = `translateX(${-BACK_PARALLAX_PCT * (1 - p)}%)`
      if (dimRef.current) dimRef.current.style.opacity = String(1 - p)
    }

    const onStart = (e: TouchEvent) => {
      g = null
      const detail = detailRef.current
      if (!detail || !(e.target instanceof Node) || !detail.contains(e.target)) return
      if (e.touches.length !== 1 || document.querySelector('[aria-modal="true"]')) return
      const t = e.touches[0]
      if (!standalone() && t.clientX <= EDGE_PX) return
      if (isEditableTarget(e.target)) return
      const w = detail.getBoundingClientRect().width
      if (w <= 0) return
      g = { detail, target: e.target, x0: t.clientX, y0: t.clientY, w, dragging: false, dx: 0, lastX: t.clientX, lastT: e.timeStamp, v: 0 }
    }

    const onMove = (e: TouchEvent) => {
      if (!g) return
      const t = e.touches[0]
      const dx = t.clientX - g.x0
      const dy = t.clientY - g.y0
      if (!g.dragging) {
        if (Math.hypot(dx, dy) < LOCK_PX) return
        if (Math.abs(dy) >= Math.abs(dx) || dx < 0) { g = null; return }
        if (canScrollHorizontally(g.target, g.detail, dx)) { g = null; return }
        g.dragging = true
      }
      e.preventDefault()
      const dt = e.timeStamp - g.lastT
      if (dt > 0) g.v = (t.clientX - g.lastX) / dt
      g.lastX = t.clientX
      g.lastT = e.timeStamp
      g.dx = dx
      paint(dx)
    }

    const onEnd = (e: TouchEvent) => {
      if (!g?.dragging) { g = null; return }
      const back = shouldComplete(swipeProgress(g.dx, g.w), releaseVelocity(g.v, e.timeStamp - g.lastT), 0.35)
      g = null
      for (const el of [detailRef.current, listRef.current, dimRef.current]) if (el) el.style.transition = ''
      if (detailRef.current) detailRef.current.style.transform = back ? 'translateX(100%)' : 'none'
      if (listRef.current) listRef.current.style.transform = back ? 'none' : `translateX(-${BACK_PARALLAX_PCT}%)`
      if (dimRef.current) dimRef.current.style.opacity = back ? '0' : '1'
      if (back) onBackRef.current()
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
  }, [enabled, detailRef, listRef, dimRef])
}
