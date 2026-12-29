import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type CSSProperties } from 'react'
import { HomeHead } from './components/shell/HomeHead'
import { useEdgeBack, BACK_PARALLAX_PCT } from './components/shell/useEdgeBack'
import { MOBILE_TOP_TABS, useHomeTabSwipe } from './components/shell/useHomeTabSwipe'
import { actions, useStore, useStoreSelector, showLoadMask } from './lib/store'
import { paneLayout, visibleCapacity, visibleSessionIds } from './lib/splitPane'
import { useBodyScrollLock, useExitAnim } from './lib/hooks'
import { useT } from './lib/i18n'
import { MS, alpha } from './design/tokens'
import * as modalStack from './lib/modalStack'
import { tabTitle } from './lib/activityInbox'
import { Sidebar } from './components/Sidebar'
import { BrainDockedPanel, BrainMobileView } from './components/brain/BrainOverlay'
import { PaneErrorBoundary } from './components/ErrorBoundary'
import {
  AuthGate,
  ConversationPane,
  LoadMask,
  MobileDrawer,
  MobileTabBar,
  MobileWaitingView,
  NoActive,
  Overlays,
  useGlobalShortcuts,
} from './components/shell'

/** 확대/해제를 낭독기에 알린다. 처음 그릴 때는 말하지 않고 값이 바뀔 때만 말한다. */
function ZoomAnnouncer({ zoomed }: { zoomed: boolean }) {
  const t = useT()
  const [prev, setPrev] = useState(zoomed)
  const [note, setNote] = useState('')
  if (prev !== zoomed) {
    setPrev(zoomed)
    setNote(zoomed ? t('nav.split.zoomedNote') : t('nav.split.unzoomedNote'))
  }
  return <div className="sr-only" role="status" aria-live="polite">{note}</div>
}

/** 칸을 열고 옮긴 일을 낭독기에 알린다. 같은 글이 다시 와도 읽도록 seq가 홀수일 때 보이지 않는 글자를 덧붙인다. */
function PaneNoteAnnouncer() {
  const note = useStore().paneNote
  return (
    <div className="sr-only" role="status" aria-live="polite">
      {note ? note.text + (note.seq % 2 ? '​' : '') : ''}
    </div>
  )
}

/** 서버를 바꾼 것을 낭독기에 알리고 초점을 전환 버튼(없으면 본문)에 돌려준다. 화면을 새로 마운트해도 남도록 그 밖에 둔다. */
function ServerAnnouncer() {
  const t = useT()
  const id = useStoreSelector((s) => s.activeRemoteId)
  const name = useStoreSelector((s) => s.remotes.find((r) => r.id === s.activeRemoteId)?.name ?? s.selfName) || t('nav.servers.self')
  const [prev, setPrev] = useState(id)
  const [note, setNote] = useState('')
  if (prev !== id) {
    setPrev(id)
    setNote(t('nav.servers.switched', { name }))
  }
  useEffect(() => {
    if (!note) return
    const frame = requestAnimationFrame(() => {
      const button = [...document.querySelectorAll<HTMLElement>('[data-server-switch]')].find((el) => !el.closest('[inert]') && el.offsetParent)
      const target = button ?? document.querySelector<HTMLElement>('main')
      if (target?.tagName === 'MAIN') target.tabIndex = -1
      target?.focus({ preventScroll: true })
    })
    return () => cancelAnimationFrame(frame)
  }, [note])
  return <div className="sr-only" role="status" aria-live="polite">{note}</div>
}

/** 대화방 층의 마운트와 열림. 들어올 때는 화면 밖에 그린 뒤 두 프레임 지나 밀어 넣고, 나갈 때는 이동이 끝난 뒤 내린다. */
function useChatLayer(inChat: boolean) {
  const [mounted, setMounted] = useState(inChat)
  const [entered, setEntered] = useState(inChat)
  if (inChat && !mounted) setMounted(true)
  useEffect(() => {
    if (inChat) {
      const id = requestAnimationFrame(() => requestAnimationFrame(() => setEntered(true)))
      return () => cancelAnimationFrame(id)
    }
    const id = window.setTimeout(() => { setMounted(false); setEntered(false) }, MS.nav + 60)
    return () => clearTimeout(id)
  }, [inChat])
  return { mounted, shown: inChat && entered }
}

export default function App() {
  const s = useStore()
  const narrow = s.isNarrow
  const sheetCount = useSyncExternalStore(modalStack.subscribe, modalStack.phoneSheetCount)
  const paneObs = useRef<ResizeObserver | null>(null)
  useGlobalShortcuts(s)
  const remoteName = s.remotes.find((r) => r.id === s.activeRemoteId)?.name
  const title = (remoteName ? `[${remoteName}] ` : '') + tabTitle(s.rooms, s.presenceLive)
  useEffect(() => { if (document.title !== title) document.title = title }, [title])
  useEffect(() => {
    if (!s.booting) void actions.refreshFileConflicts()
  }, [s.booting])

  // 칸 수는 대화 영역(목록 기둥·도킹 패널을 뺀 폭·높이)으로 정한다.
  const attachPaneBox = useCallback((el: HTMLElement | null) => {
    paneObs.current?.disconnect()
    paneObs.current = null
    if (!el || typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver((entries) => {
      const box = entries[0]?.contentRect
      if (!box) return
      actions.setPaneBox(Math.round(box.width), Math.round(box.height))
    })
    ro.observe(el)
    paneObs.current = ro
  }, [])
  useEffect(() => () => paneObs.current?.disconnect(), [])

  const paneIds = s.activeId ? visibleSessionIds(s.activeId, s.sideIds, visibleCapacity(s.isWide, s.paneW, s.paneH)) : []
  const zoomedId = s.zoomedId && paneIds.length >= 2 && paneIds.includes(s.zoomedId) ? s.zoomedId : null
  const layout = paneLayout(zoomedId ? 1 : Math.max(paneIds.length, 1), s.paneW)
  const mask = useExitAnim(showLoadMask(s), MS.out)
  useBodyScrollLock(narrow && s.drawerOpen)

  // 모바일은 상위 화면(기다림·세션·검토)과 대화방 화면을 나눈다. 대화방에 들어가면 하단 탭 막대를 숨긴다.
  const inChat = narrow && s.mobileInChat
  const layer = useChatLayer(inChat)
  const topRef = useRef<HTMLDivElement>(null)
  const trackRef = useRef<HTMLDivElement>(null)
  const chatRef = useRef<HTMLDivElement>(null)
  const dimRef = useRef<HTMLDivElement>(null)
  useEdgeBack(narrow, chatRef, topRef, dimRef)
  useHomeTabSwipe(narrow, topRef, trackRef)
  // 대화방에서 나오면 입력창 포커스를 풀어 키보드가 전환과 함께 내려가게 한다.
  useEffect(() => {
    const el = document.activeElement
    if (!inChat && (el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement)) el.blur()
  }, [inChat])
  const tabIdx = Math.max(0, MOBILE_TOP_TABS.indexOf(s.mobileTopTab))

  const chatBody = (
      <div className="flex min-h-0 flex-1">
        {!narrow && <Sidebar />}
        <main
          ref={attachPaneBox}
          className="main-edge relative flex min-h-0 min-w-0 flex-1 flex-col"
          data-wide={s.isWide ? 'true' : 'false'}
          data-split={paneIds.length >= 2 ? '1' : '0'}
          style={{ '--bar-h': '0px' } as CSSProperties}
        >
          {paneIds.length > 0 ? (
            <div
              className="pane-grid"
              style={{ gridTemplateColumns: layout.columns, gridTemplateRows: layout.rows }}
            >
              {paneIds.map((id, i) => (
                <PaneErrorBoundary
                  key={id}
                  place={zoomedId ? layout.places[0] : layout.places[i]}
                  hidden={!!zoomedId && id !== zoomedId}
                  onClose={paneIds.length >= 2 ? () => actions.closePane(id) : undefined}
                >
                  <ConversationPane
                    sessionId={id}
                    index={i}
                    top={zoomedId ? true : (layout.places[i]?.top ?? false)}
                    place={zoomedId ? layout.places[0] : layout.places[i]}
                    zoomed={id === zoomedId}
                    hidden={!!zoomedId && id !== zoomedId}
                    showHead
                    onClose={paneIds.length >= 2 ? () => actions.closePane(id) : undefined}
                  />
                </PaneErrorBoundary>
              ))}
            </div>
          ) : (
            <NoActive />
          )}
          {mask.mounted && <LoadMask reconnecting={!s.booting} closing={mask.closing} />}
        </main>
        {!narrow && <BrainDockedPanel />}
      </div>
  )

  return (
    <AuthGate>
      {/* 서버를 바꾸면 목록·폼·터미널 같은 컴포넌트 안의 상태를 통째로 버린다. */}
      <div className="app-root" key={s.activeRemoteId ?? 'self'}>
        <div
          className="sheet-back relative z-10 flex h-full flex-col"
          inert={narrow && s.drawerOpen ? true : undefined}
          data-sheet-open={narrow && sheetCount >= 1 ? '' : undefined}
        >
          {narrow ? (
            <div className="relative min-h-0 flex-1 overflow-hidden">
              <div
                ref={topRef}
                className="nav-layer absolute inset-0 overflow-hidden"
                inert={inChat ? true : undefined}
                aria-hidden={inChat ? true : undefined}
                style={{ background: 'var(--c-bg)', transform: inChat ? `translateX(-${BACK_PARALLAX_PCT}%)` : 'none' }}
              >
                <div
                  ref={trackRef}
                  className="home-pager-track flex h-full w-full"
                  style={{ transform: `translate3d(${-tabIdx * 100}%, 0, 0)` }}
                >
                  <div
                    className="relative flex h-full w-full shrink-0 flex-col overflow-hidden"
                    inert={tabIdx !== 0 ? true : undefined}
                    aria-hidden={tabIdx !== 0 ? true : undefined}
                  >
                    <MobileWaitingView />
                  </div>
                  <div
                    className="relative flex h-full w-full shrink-0 flex-col overflow-hidden"
                    inert={tabIdx !== 1 ? true : undefined}
                    aria-hidden={tabIdx !== 1 ? true : undefined}
                  >
                    <Sidebar fullScreen />
                  </div>
                  <div
                    className="relative flex h-full w-full shrink-0 flex-col overflow-hidden"
                    inert={tabIdx !== 2 ? true : undefined}
                    aria-hidden={tabIdx !== 2 ? true : undefined}
                  >
                    <BrainMobileView />
                  </div>
                </div>
                {mask.mounted && <LoadMask reconnecting={!s.booting} closing={mask.closing} />}
                <HomeHead />
                <MobileTabBar />
                <div ref={dimRef} className="nav-dim" aria-hidden style={{ position: 'absolute', inset: 0, zIndex: 6, pointerEvents: 'none', background: alpha.ink(0.18), opacity: inChat ? 1 : 0 }} />
              </div>
              {layer.mounted && (
                <div
                  ref={chatRef}
                  className="nav-layer absolute inset-0 flex flex-col overflow-hidden"
                  inert={layer.shown ? undefined : true}
                  aria-hidden={layer.shown ? undefined : true}
                  style={{ background: 'var(--c-bg)', transform: layer.shown ? 'none' : 'translateX(100%)', boxShadow: `-8px 0 24px ${alpha.ink(0.12)}` }}
                >
                  {chatBody}
                </div>
              )}
            </div>
          ) : (
            chatBody
          )}
        </div>

        {narrow && <MobileDrawer open={s.drawerOpen} />}
        <ZoomAnnouncer zoomed={!!zoomedId} />
        <PaneNoteAnnouncer />
        <Overlays />
      </div>
      <ServerAnnouncer />
    </AuthGate>
  )
}
