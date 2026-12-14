// 대화방에서 왼쪽 끝을 오른쪽으로 끌면 목록으로 돌아간다(홈 화면 앱 전용).
//   대화방 층과 뒤 상위 층을 손가락에 1:1로 맞춰 DOM transform을 직접 쓰고, 놓으면 App이 그리는 쉬는 위치로 정리한다.
import { useEffect, type RefObject } from 'react'
import { actions, getState } from '../../lib/store'
import { EDGE_PX, LOCK_PX, releaseVelocity, shouldComplete, standalone, swipeProgress } from '../../lib/edgeSwipe'

export const BACK_PARALLAX_PCT = 24 // 뒤 화면이 대화방이 열려 있을 때 왼쪽으로 밀려 있는 정도(%)

export function useEdgeBack(
  enabled: boolean,
  chat: RefObject<HTMLElement | null>,
  top: RefObject<HTMLElement | null>,
  dim: RefObject<HTMLElement | null>,
) {
  useEffect(() => {
    if (!enabled) return
    let g: null | { x0: number; y0: number; w: number; dragging: boolean; dx: number; lastX: number; lastT: number; v: number } = null

    const paint = (dx: number) => {
      const p = swipeProgress(dx, g!.w)
      for (const el of [chat.current, top.current, dim.current]) if (el) el.style.transition = 'none'
      if (chat.current) chat.current.style.transform = `translateX(${p * g!.w}px)`
      if (top.current) top.current.style.transform = `translateX(${-BACK_PARALLAX_PCT * (1 - p)}%)`
      if (dim.current) dim.current.style.opacity = String(1 - p)
    }

    const onStart = (e: TouchEvent) => {
      g = null
      const s = getState()
      if (e.touches.length !== 1 || !s.isNarrow || !s.mobileInChat || s.drawerOpen) return
      if (document.querySelector('[aria-modal="true"]')) return
      const t = e.touches[0]
      if (t.clientX > EDGE_PX || !standalone() || !chat.current) return
      g = { x0: t.clientX, y0: t.clientY, w: chat.current.getBoundingClientRect().width, dragging: false, dx: 0, lastX: t.clientX, lastT: e.timeStamp, v: 0 }
    }

    const onMove = (e: TouchEvent) => {
      if (!g) return
      const t = e.touches[0]
      const dx = t.clientX - g.x0, dy = t.clientY - g.y0
      if (!g.dragging) {
        if (Math.hypot(dx, dy) < LOCK_PX) return
        if (Math.abs(dy) > Math.abs(dx) || dx < 0) { g = null; return } // 세로 스크롤이나 반대 방향은 평소 동작에 맡긴다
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
      const next = shouldComplete(swipeProgress(g.dx, g.w), releaseVelocity(g.v, e.timeStamp - g.lastT))
      g = null
      // 전환을 되살리고 App이 그릴 쉬는 위치를 직접 써서, React가 같은 값이라 다시 안 그려도 제자리로 간다.
      for (const el of [chat.current, top.current, dim.current]) if (el) el.style.transition = ''
      if (chat.current) chat.current.style.transform = next ? 'translateX(100%)' : 'none'
      if (top.current) top.current.style.transform = next ? 'none' : `translateX(-${BACK_PARALLAX_PCT}%)`
      if (dim.current) dim.current.style.opacity = next ? '0' : '1'
      if (next) actions.backToMobileTop()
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
  }, [enabled, chat, top, dim])
}
