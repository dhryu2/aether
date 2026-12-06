import { useCallback, useEffect, useRef, useState, type CSSProperties } from 'react'
import { actions, useStore, showLoadMask } from './lib/store'
import { paneLayout, visibleCapacity, visibleSessionIds } from './lib/splitPane'
import { useBodyScrollLock, useExitAnim } from './lib/hooks'
import { useT } from './lib/i18n'
import { MS } from './design/tokens'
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

export default function App() {
  const s = useStore()
  const narrow = s.isNarrow
  const paneObs = useRef<ResizeObserver | null>(null)
  useGlobalShortcuts(s)
  const title = tabTitle(s.rooms, s.presenceLive)
  useEffect(() => { if (document.title !== title) document.title = title }, [title])
  useEffect(() => {
    if (!s.booting) {
      void actions.refreshReviewCount()
      void actions.refreshFileConflicts()
    }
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
  const showMobileTop = narrow && !s.mobileInChat

  return (
    <AuthGate>
      <div className="app-root">
        <div className="relative z-10 flex h-full flex-col" inert={narrow && s.drawerOpen ? true : undefined}>
          {showMobileTop ? (
            <div className="flex min-h-0 flex-1 flex-col">
              <div className="relative flex min-h-0 flex-1 flex-col">
                {s.mobileTopTab === 'waiting' ? (
                  <MobileWaitingView />
                ) : s.mobileTopTab === 'review' ? (
                  <BrainMobileView />
                ) : (
                  <Sidebar fullScreen />
                )}
                {mask.mounted && <LoadMask reconnecting={!s.booting} closing={mask.closing} />}
              </div>
              <MobileTabBar />
            </div>
          ) : (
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
          )}
        </div>

        {narrow && <MobileDrawer open={s.drawerOpen} />}
        <ZoomAnnouncer zoomed={!!zoomedId} />
        <PaneNoteAnnouncer />
        <Overlays />
      </div>
    </AuthGate>
  )
}
