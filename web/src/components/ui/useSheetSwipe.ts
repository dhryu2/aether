// 폰 바텀 시트를 아래로 끌어 닫는 제스처(헤더나 맨 위로 스크롤된 본문에서 시작).
//   드래그 값은 state에 넣지 않고 DOM style을 직접 쓴다(useEdgeBack과 같은 방식).
//   카드·스크림·뒤 화면(또는 바로 아래 시트)의 깊이를 손가락에 1:1로 맞추고, 놓으면 전환으로 마무리한다.
import { useEffect, useRef, type MutableRefObject, type RefObject } from 'react'
import { alpha } from '../../design/tokens'
import { LOCK_PX, canSheetDragFrom, isEditableTarget, releaseVelocity, sheetDismissProgress, sheetDragOffset, shouldDismissSheet } from '../../lib/edgeSwipe'
import * as modalStack from '../../lib/modalStack'

export const SCRIM_ALPHA = 0.34
const EASE = 'var(--dur-nav) var(--ease-spring)'

export function useSheetSwipe(
  enabled: boolean,
  id: string,
  boxRef: RefObject<HTMLDivElement | null>,
  scrimRef: RefObject<HTMLDivElement | null>,
  skipGhost: MutableRefObject<boolean>,
  onDismiss: () => void,
) {
  const dismissRef = useRef(onDismiss)
  useEffect(() => { dismissRef.current = onDismiss })

  useEffect(() => {
    const box = boxRef.current
    const scrim = scrimRef.current
    if (!enabled || !box || !scrim) return
    const root = document.querySelector<HTMLElement>('.sheet-back')
    const scrimBg = scrim.style.background
    const reduce = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches
    let g: null | { x0: number; y0: number; h: number; bar: boolean; dragging: boolean; dy: number; lastY: number; lastT: number; v: number; below: HTMLElement | null } = null
    let timers: number[] = []
    // 놓은 뒤 마무리 중인 상태. 복귀 중이면 새 끌기가 취소하고, 닫기가 확정됐으면 새 끌기를 무시한다.
    let pending: null | { dismiss: boolean; cancel: () => void } = null
    // 부모 막의 정리(스택에서 빠짐)가 이 훅의 정리보다 먼저 돌아 sheetCardBelow가 null이 되므로 직접 기억해 둔다.
    let lastBelow: HTMLElement | null = null

    // 시트가 남기고 가는 인라인 값을 걷어낸다. 깊이 변수는 CSS 기본값(1)으로 돌아간다.
    const clearDepth = (below: HTMLElement | null) => {
      root?.removeAttribute('data-sheet-dragging')
      root?.style.removeProperty('--sheet-depth')
      below?.style.removeProperty('--depth-p')
      if (below) below.style.transition = ''
    }
    const reset = (below: HTMLElement | null) => {
      box.style.transform = ''
      box.style.transition = ''
      scrim.style.background = scrimBg
      scrim.style.transition = ''
      scrim.style.pointerEvents = ''
      box.style.pointerEvents = ''
      clearDepth(below)
    }
    // 아래에 시트가 있으면 그 시트만, 없으면 배경 앱의 깊이를 진행률 p만큼 복원한다(0 = 그대로, 1 = 다 복원).
    const paintDepth = (below: HTMLElement | null, p: number) => {
      if (below) below.style.setProperty('--depth-p', String(1 - p))
      else root?.style.setProperty('--sheet-depth', String(1 - p))
    }

    const onStart = (e: TouchEvent) => {
      // 끄는 도중 둘째 손가락이 닿으면 끌던 자리에 굳지 않게 원래 모습으로 돌린다.
      if (g?.dragging) reset(g.below)
      g = null
      if (pending?.dismiss) return
      if (e.touches.length !== 1 || !modalStack.isTop(id) || isEditableTarget(e.target)) return
      pending?.cancel()
      pending = null
      const bar = e.target instanceof Element && !!e.target.closest('[data-sheet-handle]')
      if (!bar && !canSheetDragFrom(e.target, box)) return
      const t = e.touches[0]
      g = { x0: t.clientX, y0: t.clientY, h: box.getBoundingClientRect().height, bar, dragging: false, dy: 0, lastY: t.clientY, lastT: e.timeStamp, v: 0, below: modalStack.sheetCardBelow(id) }
      lastBelow = g.below
    }

    const onMove = (e: TouchEvent) => {
      if (!g) return
      const t = e.touches[0]
      const dx = t.clientX - g.x0, dy = t.clientY - g.y0
      if (!g.dragging) {
        if (Math.hypot(dx, dy) < LOCK_PX) return
        // 가로 이동이거나, 본문에서 시작해 위로 미는 터치는 스크롤에 맡긴다. 헤더는 위로 밀어도 고무줄로 따라간다.
        if (Math.abs(dx) > Math.abs(dy) || (!g.bar && dy <= 0)) { g = null; return }
        g.dragging = true
        box.style.transition = 'none'
        scrim.style.transition = 'none'
        root?.setAttribute('data-sheet-dragging', '')
        if (g.below) g.below.style.transition = 'none'
      }
      if (e.cancelable) e.preventDefault()
      const dt = e.timeStamp - g.lastT
      if (dt > 0) g.v = (t.clientY - g.lastY) / dt
      g.lastY = t.clientY
      g.lastT = e.timeStamp
      g.dy = dy
      const p = sheetDismissProgress(dy, g.h)
      box.style.transform = `translate3d(0, ${sheetDragOffset(dy)}px, 0)`
      scrim.style.background = alpha.ink(SCRIM_ALPHA * (1 - p))
      paintDepth(g.below, p)
    }

    const onEnd = (e: TouchEvent) => {
      if (!g?.dragging) { g = null; return }
      const { below, h, dy } = g
      const dismiss = shouldDismissSheet(dy, releaseVelocity(g.v, e.timeStamp - g.lastT), h)
      g = null
      // 제자리로 놓으면 transform이 변하지 않아 transitionend가 오지 않는다. 기다리지 않고 바로 걷는다.
      if (!dismiss && Math.abs(dy) < 0.5) { pending = null; reset(below); return }
      const animate = !reduce()
      // 내려가는 동안 막 탭·Esc가 닫힘 잔상을 또 만들거나 하위 화면을 되돌리지 않게 바로 잠근다.
      if (dismiss) {
        skipGhost.current = true
        scrim.style.pointerEvents = 'none'
        box.style.pointerEvents = 'none'
      }
      // 전환을 되살리고 도착값을 쓴다. 뒤 화면은 CSS 전환(--dur-nav)이 이어받게 드래그 표식만 걷는다.
      root?.removeAttribute('data-sheet-dragging')
      if (below) below.style.transition = ''
      box.style.transition = animate ? `transform ${EASE}` : 'none'
      scrim.style.transition = animate ? `background ${EASE}` : 'none'
      box.style.transform = dismiss ? 'translate3d(0, calc(100% + 40px), 0)' : 'translate3d(0, 0, 0)'
      scrim.style.background = alpha.ink(dismiss ? 0 : SCRIM_ALPHA)
      paintDepth(below, dismiss ? 1 : 0)

      let done = false
      let timer = 0
      const onTransitionEnd = (ev: TransitionEvent) => {
        if (ev.target === box && ev.propertyName === 'transform') finish()
      }
      const finish = () => {
        if (done) return
        done = true
        clearTimeout(timer)
        box.removeEventListener('transitionend', onTransitionEnd)
        if (!dismiss) { pending = null; reset(below); return }
        skipGhost.current = true
        dismissRef.current()
        // 닫힘 콜백 뒤에도 시트가 남아 있으면(닫기가 막힌 경우) 원래 모습으로 돌려놓는다.
        timers.push(window.setTimeout(() => {
          if (!box.isConnected) return
          skipGhost.current = false
          pending = null
          reset(below)
        }, 600))
      }
      pending = { dismiss, cancel: () => { done = true; clearTimeout(timer); box.removeEventListener('transitionend', onTransitionEnd) } }
      if (!animate) { finish(); return }
      box.addEventListener('transitionend', onTransitionEnd)
      timer = window.setTimeout(finish, 460)
    }

    box.addEventListener('touchstart', onStart, { passive: true })
    box.addEventListener('touchmove', onMove, { passive: false })
    box.addEventListener('touchend', onEnd)
    box.addEventListener('touchcancel', onEnd)
    return () => {
      box.removeEventListener('touchstart', onStart)
      box.removeEventListener('touchmove', onMove)
      box.removeEventListener('touchend', onEnd)
      box.removeEventListener('touchcancel', onEnd)
      timers.forEach(clearTimeout)
      timers = []
      // 이 시트가 사라지는 커밋에서 data-sheet-open과 data-depth도 함께 빠지므로 남은 인라인 값만 걷는다.
      clearDepth(lastBelow ?? modalStack.sheetCardBelow(id))
    }
  }, [enabled, id, boxRef, scrimRef, skipGhost])
}
