// 모바일 서랍 — 뒤를 옅게 덮는 막과, 왼쪽에서 밀려 나오는 목록 기둥(재설계 A: 화면 가장자리에서 8px 띄운 유리 판).
//   좁은 화면(isNarrow)에서만 App이 렌더한다. 닫혀 있어도 DOM에는 남겨 두고 위치와 투명도만 바꾼다 —
//   그래야 열고 닫을 때 미끄러지는 애니메이션이 붙는다.
//   손가락으로도 여닫는다: 닫혀 있으면 왼쪽 끝에서 오른쪽으로 밀어 열고, 열려 있으면 왼쪽으로 밀어 닫는다.
import { useEffect, useRef } from 'react'
import { actions, getState } from '../../lib/store'
import { useEscape, useScrimClose } from '../../lib/hooks'
import { Sidebar } from '../Sidebar'
import { Z, alpha } from '../../design/tokens'

// 닫히면 판 폭에 왼쪽 여백까지 더 밀어 그림자 끝도 화면 밖으로 나가게 한다.
const restTransform = (open: boolean) => (open ? 'translateX(0)' : 'translateX(calc(-100% - 24px))')
const EDGE_PX = 24 // 열기 제스처가 시작될 수 있는 왼쪽 끝 폭
const LOCK_PX = 10 // 이만큼 움직인 뒤에 가로인지 세로인지 정한다
const FLING_PX_PER_MS = 0.4 // 이보다 빠르게 튕기면 절반을 못 넘어도 그 방향으로 정한다

// Safari 탭에서는 왼쪽 끝 스와이프가 브라우저 '뒤로 가기'라 열기 제스처를 홈 화면 앱에서만 켠다.
const standalone = () =>
  window.matchMedia('(display-mode: standalone)').matches ||
  (navigator as Navigator & { standalone?: boolean }).standalone === true

export function MobileDrawer({ open }: { open: boolean }) {
  const scrim = useScrimClose(() => actions.toggleDrawer(false))
  useEscape(open, () => actions.toggleDrawer(false))
  const panelRef = useRef<HTMLDivElement>(null)
  const scrimRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    let g: null | { x0: number; y0: number; startOpen: boolean; travel: number; dragging: boolean; x: number; lastX: number; lastT: number; v: number } = null

    // 판 위치(0 = 다 열림, -travel = 다 닫힘)를 손가락에 맞춰 직접 쓴다. 전환은 잠시 끈다.
    const paint = (x: number) => {
      g!.x = x
      const panel = panelRef.current!, sc = scrimRef.current!
      panel.style.transition = sc.style.transition = 'none'
      panel.style.transform = `translateX(${x}px)`
      sc.style.opacity = String(1 + x / g!.travel)
    }

    const onStart = (e: TouchEvent) => {
      g = null
      if (e.touches.length !== 1 || document.querySelector('[aria-modal="true"]')) return
      const t = e.touches[0]
      const startOpen = getState().drawerOpen
      if (!startOpen && (t.clientX > EDGE_PX || !standalone())) return
      const travel = panelRef.current!.getBoundingClientRect().width + 32
      g = { x0: t.clientX, y0: t.clientY, startOpen, travel, dragging: false, x: 0, lastX: t.clientX, lastT: e.timeStamp, v: 0 }
    }

    const onMove = (e: TouchEvent) => {
      if (!g) return
      const t = e.touches[0]
      const dx = t.clientX - g.x0, dy = t.clientY - g.y0
      if (!g.dragging) {
        if (Math.hypot(dx, dy) < LOCK_PX) return
        // 세로로 먼저 움직였거나 열 때 왼쪽으로, 닫을 때 오른쪽으로 밀면 평소 동작(스크롤)에 맡긴다.
        if (Math.abs(dy) > Math.abs(dx) || (g.startOpen ? dx > 0 : dx < 0)) { g = null; return }
        g.dragging = true
      }
      e.preventDefault() // 서랍을 끄는 동안 뒤쪽이 스크롤되지 않게 한다
      const dt = e.timeStamp - g.lastT
      if (dt > 0) g.v = (t.clientX - g.lastX) / dt
      g.lastX = t.clientX
      g.lastT = e.timeStamp
      const base = g.startOpen ? 0 : -g.travel
      paint(Math.min(0, Math.max(-g.travel, base + dx)))
    }

    const onEnd = (e: TouchEvent) => {
      if (!g?.dragging) { g = null; return }
      const panel = panelRef.current!, sc = scrimRef.current!
      // 멈춘 채 손을 떼면 마지막 속도는 낡은 값이라 튕김으로 보지 않는다.
      const v = e.timeStamp - g.lastT > 100 ? 0 : g.v
      const next = Math.abs(v) > FLING_PX_PER_MS ? v > 0 : g.x > -g.travel / 2
      g = null
      // React가 다시 그리지 않아도(열림 값이 그대로여도) 제자리로 돌아가게 쉬는 위치를 직접 되돌려 놓는다.
      panel.style.transition = sc.style.transition = ''
      panel.style.transform = restTransform(next)
      sc.style.opacity = next ? '1' : '0'
      actions.toggleDrawer(next)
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
  }, [])

  return (
    <>
      {/* 열고 닫는 시간은 index.css(.drawer-scrim·.drawer-panel)에 있다. 인라인으로 적으면 '움직임 줄이기'가 끄지 못한다. */}
      <div
        {...scrim}
        ref={scrimRef}
        aria-hidden
        className="drawer-scrim"
        style={{
          position: 'fixed',
          inset: 0,
          zIndex: Z.root.drawerScrim,
          background: alpha.ink(0.22),
          opacity: open ? 1 : 0,
          pointerEvents: open ? 'auto' : 'none',
        }}
      />
      <div
        ref={panelRef}
        className="drawer-panel"
        data-drawer-open={open ? '1' : '0'}
        aria-hidden={!open}
        inert={!open ? true : undefined}
        style={{
          position: 'fixed',
          // 상태 표시줄·홈 막대 자리는 비운다(유리 판이 화면 끝에 붙지 않고 뜬다).
          left: 'max(8px, env(safe-area-inset-left))',
          top: 'calc(env(safe-area-inset-top) + 8px)',
          bottom: 'max(8px, env(safe-area-inset-bottom))',
          zIndex: Z.root.drawer,
          transform: restTransform(open),
        }}
      >
        <Sidebar />
      </div>
    </>
  )
}
