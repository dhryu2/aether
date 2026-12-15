// 버튼 ↔ 창 줌 모핑. 브라우저 View Transitions로 눌린 버튼이 창으로 자라고, 닫을 때 버튼으로 되돌아간다.
// 지원하지 않거나 움직임 줄이기이거나 데스크톱이면 그냥 열고 닫는다(기존 시트·창 애니메이션이 맡는다).
import { flushSync } from 'react-dom'

const NAME = 'zoom-morph'

export type ZoomRect = { left: number; top: number; width: number; height: number }

/** 사각형이 크기를 가지고 뷰포트와 조금이라도 겹치는가. */
export function rectInViewport(rect: ZoomRect | null, viewport: { width: number; height: number }): boolean {
  if (!rect || !(rect.width > 0) || !(rect.height > 0)) return false
  return rect.left < viewport.width && rect.left + rect.width > 0 && rect.top < viewport.height && rect.top + rect.height > 0
}

/** 줌 모핑을 쓰지 못하는 이유. 쓸 수 있으면 null. */
export function zoomFallbackReason(i: {
  narrow: boolean
  supported: boolean
  reducedMotion: boolean
  rect: ZoomRect | null
  busy: boolean
  viewport: { width: number; height: number }
}): string | null {
  if (!i.narrow) return 'desktop'
  if (!i.supported) return 'unsupported'
  if (i.reducedMotion) return 'reduced-motion'
  if (i.busy) return 'busy'
  if (!i.rect) return 'no-trigger'
  if (!rectInViewport(i.rect, i.viewport)) return 'offscreen'
  return null
}

/** 전환 이름만 비운다. data-zoom-opening은 건드리지 않는다 — 지우면 들어오는 애니메이션이 뒤늦게 재생된다. */
export function releaseZoomNames(els: ReadonlyArray<{ style: { viewTransitionName: string } } | null | undefined>) {
  for (const el of els) if (el) el.style.viewTransitionName = ''
}

let busy = false

function env() {
  return {
    narrow: window.matchMedia('(max-width: 759px)').matches,
    supported: typeof document.startViewTransition === 'function',
    reducedMotion: window.matchMedia('(prefers-reduced-motion: reduce)').matches,
    viewport: { width: window.innerWidth, height: window.innerHeight },
  }
}

function rectOf(el: Element | null | undefined): ZoomRect | null {
  if (!el) return null
  const r = el.getBoundingClientRect()
  return { left: r.left, top: r.top, width: r.width, height: r.height }
}

/** 버튼에서 창으로. open이 창을 그리면 그 창에 같은 이름을 붙여 버튼과 이어 준다. */
export function openWithZoom(trigger: HTMLElement | null, windowName: string, open: () => void) {
  if (zoomFallbackReason({ ...env(), rect: rectOf(trigger), busy }) || !trigger) return open()
  busy = true
  trigger.style.viewTransitionName = NAME
  let win: HTMLElement | null = null
  const done = () => { releaseZoomNames([trigger, win]); busy = false }
  try {
    document.startViewTransition(() => {
      trigger.style.viewTransitionName = ''
      flushSync(open)
      // 처음 받는 창은 아직 없을 수 있다 — 그때는 이름을 붙이지 않고 기존 올라오는 움직임에 맡긴다.
      // 닫히는 중인 잔상 복사본(.modal-ghost)도 같은 속성을 가지므로 뺀다.
      win = [...document.querySelectorAll<HTMLElement>(`[data-window="${windowName}"]`)].find((el) => !el.closest('.modal-ghost')) ?? null
      if (win) {
        win.style.viewTransitionName = NAME
        win.dataset.zoomOpening = '1'
      }
    }).finished.then(done, done)
  } catch {
    done()
    open()
  }
}

/** 창에서 버튼으로. 돌아갈 버튼이 지금 화면에 보이지 않으면 그냥 닫는다. */
export function closeWithZoom(
  windowEl: HTMLElement | null,
  triggerSelector: string,
  close: () => void,
  skipGhost?: { current: boolean },
) {
  const trigger = document.querySelector<HTMLElement>(triggerSelector)
  const rect = trigger?.isConnected ? rectOf(trigger) : null
  // 다른 화면에 덮여 inert이거나 숨겨진 버튼으로는 돌아가지 않는다.
  const hidden = !trigger || !!trigger.closest('[inert],[aria-hidden="true"]') || getComputedStyle(trigger).display === 'none' || getComputedStyle(trigger).visibility === 'hidden'
  if (!windowEl || hidden || zoomFallbackReason({ ...env(), rect, busy })) return close()
  busy = true
  windowEl.style.viewTransitionName = NAME
  const done = () => { releaseZoomNames([windowEl, trigger]); busy = false }
  try {
    document.startViewTransition(() => {
      windowEl.style.viewTransitionName = ''
      if (skipGhost) skipGhost.current = true // 모핑이 닫힘 연출이므로 잔상은 건너뛴다
      flushSync(close)
      trigger!.style.viewTransitionName = NAME
    }).finished.then(done, done)
  } catch {
    done()
    close()
  }
}
