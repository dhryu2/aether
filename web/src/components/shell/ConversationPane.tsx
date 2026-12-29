// 대화 칸 하나. 채널 화면(원탁·루틴·게시판)은 걷어냈다. 항상 대화 스트림 하나다.
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react'
import { Archive, ChevronDown, ChevronLeft, ChevronUp, FileWarning, FolderGit2, Info, Maximize2, Minimize2, TextSearch, X } from 'lucide-react'
import { actions, providerName, showProviderTag, useStore } from '../../lib/store'
import { visibleFileConflicts, visibleWorktreeConflicts } from '../../lib/fileConflicts'
import { focusedSessionId, hiddenPaneIds, otherWaitingPanes, visibleCapacity, visibleSessionIds, type PanePlace } from '../../lib/splitPane'
import { inboxRows } from '../../lib/activityInbox'
import { findRoom, executionId as roomExecutionId } from '../../lib/workspaceRooms'
import { useT } from '../../lib/i18n'
import { useNow } from '../../lib/hooks'
import { MOD, waitAgeText } from '../../lib/format'
import { ConnectionIndicator } from '../ConnectionIndicator'
import { Stream } from '../stream/Stream'
import { Composer } from '../composer/Composer'
import { AttentionDot, Button, IconButton } from '../ui'
import { WaitAge } from '../WaitAge'
import { FindBar } from '../FindBar'
import { Tag } from '../TopBar'
import { TodoChip } from '../TodoChip'
import { AutoResumeChip } from '../AutoResumeChip'
import { ViewSwitch } from '../terminal/ViewSwitch'
import { TerminalProgress } from '../terminal/TerminalProgress'
import { TerminalSlot } from '../terminal/TerminalSlot'
import { PaneMenu, PaneMenuItems } from './PaneMenu'
import { TurnOutlinePopover } from './TurnOutlinePopover'
import { onContextMenuFor } from '../contextMenuFor'
import { C, R } from '../../design/tokens'

export function ConversationPane({
  sessionId,
  index,
  top,
  place,
  showHead,
  onClose,
  zoomed,
  hidden,
}: {
  /** 방 id. */
  sessionId: string
  index: number
  /** 위쪽 줄. 상단 섬이 떠 있으므로 여백이 필요하다. */
  top: boolean
  place?: PanePlace
  /** 칸이 둘 이상일 때만 머리(상태 점·제목·대기·확대·메뉴·닫기)를 그린다. */
  showHead: boolean
  onClose?: () => void
  /** 이 칸이 임시 확대 중이다. */
  zoomed?: boolean
  /** 다른 칸이 확대돼 이 칸은 숨긴다. 언마운트하지 않아 쓰던 글과 스크롤이 남는다. */
  hidden?: boolean
}) {
  const s = useStore()
  const t = useT()
  const [unarchiving, setUnarchiving] = useState(false)
  const room = findRoom(s.rooms, sessionId)
  const title = room?.title || t('nav.session.untitled')
  const cap = visibleCapacity(s.isWide, s.paneW, s.paneH)
  const multi = visibleSessionIds(s.activeId, s.sideIds, cap).length >= 2
  const visibleIds = visibleSessionIds(s.activeId, s.sideIds, cap)
  const othersWaiting = zoomed ? otherWaitingPanes(visibleIds, sessionId, s.rooms) : []
  const mobileWaitingCount = s.isNarrow && s.presenceLive ? inboxRows(s.rooms).filter((r) => r.id !== sessionId).length : 0
  const focused = focusedSessionId(s.focusedId, s.activeId, s.sideIds, cap) === sessionId
  const exec = roomExecutionId(room)
  const sessionConflicts = visibleFileConflicts(exec, s.fileConflicts, s.dismissedFileConflicts)
  const firstConflict = sessionConflicts[0]
  const conflictOther = firstConflict?.sessions.find((x) => x.id !== exec)
  const copyConflicts = visibleWorktreeConflicts(exec, s.worktreeConflicts, s.dismissedFileConflicts)
  const firstCopy = copyConflicts[0]
  const copyOther = firstCopy?.sessions.find((x) => x.id !== exec)
  const searchRet = s.searchReturn && s.searchReturn.roomId === sessionId ? s.searchReturn : null
  const openOther = (id: string) => {
    if (s.isNarrow) actions.selectSession(`dm:${id}`)
    else actions.openBeside(`dm:${id}`)
  }
  const sess = room?.sourceSessionId ? s.sessions.find((x) => x.id === room.sourceSessionId) : undefined
  // 상단 제목 섬에 있던 서비스·폴더는 제목에 마우스를 올리면 보인다.
  const headTitle = [title, sess && showProviderTag(s) ? providerName(s, sess.provider) : '', sess?.cwd ?? room?.cwd ?? ''].filter(Boolean).join(' · ')
  const hiddenPanes = multi && focused ? hiddenPaneIds(s.activeId, s.sideIds, cap) : []
  const waiting = room?.attention === 'waiting'
  const since = waiting ? room?.attentionSince : undefined
  const now = useNow()
  const paneNo = visibleIds.indexOf(sessionId) + 1
  // 칸 영역 이름: 「칸 2, 제목, 12분째 대기」. 칸이 하나일 때는 이름을 붙이지 않는다.
  const paneLabel = !multi
    ? undefined
    : since != null
      ? t('nav.split.paneLabelWaiting', { n: paneNo, title, age: waitAgeText(since, now) })
      : t('nav.split.paneLabel', { n: paneNo, title })

  // 칸이 하나여도 통일된 입력창 칩을 쓰므로 자기 세션 값을 미리 받아 둔다.
  useEffect(() => {
    if (exec) actions.ensurePaneFacets(exec)
  }, [exec])

  // 칸 높이를 이 요소의 --pane-h로 알린다. 입력창 팝오버가 칸 밖으로 자라지 않게 상한을 정할 때 쓴다.
  //   붙일 때 재고, 크기가 바뀌면 다시 재고, 떼이면 지운다(--composer-h와 같은 방식).
  const paneRef = useRef<HTMLElement>(null)
  useLayoutEffect(() => {
    const pane = paneRef.current
    if (!pane) return
    const apply = () => pane.style.setProperty('--pane-h', `${Math.ceil(pane.getBoundingClientRect().height)}px`)
    apply()
    const ro = new ResizeObserver(apply)
    ro.observe(pane)
    return () => {
      ro.disconnect()
      pane.style.removeProperty('--pane-h')
    }
  }, [])

  return (
    <section
      ref={paneRef}
      data-split-pane={String(index)}
      data-split-session={sessionId}
      data-split-focused={focused ? '1' : '0'}
      data-pane-multi={multi ? '1' : '0'}
      data-pane-top={top ? '1' : '0'}
      data-pane-head={showHead ? '1' : '0'}
      data-pane-zoomed={zoomed ? '1' : '0'}
      aria-label={paneLabel}
      aria-current={multi && focused ? 'true' : undefined}
      hidden={hidden}
      className="session-pane pane-in relative flex min-h-0 min-w-0 flex-col"
      onPointerDown={() => actions.focusPane(sessionId)}
      // 키보드로 이 칸 안의 입력창·버튼에 와도 포커스 칸이 따라온다.
      onFocusCapture={() => actions.focusPane(sessionId)}
      style={{ gridColumn: place?.column, gridRow: place?.row }}
    >
      {showHead && (s.isNarrow ? (
        // 폰은 한 줄이다: 뒤로 · 다른 세션의 대기 수 · 제목과 작은 상태 줄 · 보기 전환 · 더보기.
        <div
          className="flex min-w-0 items-center"
          onContextMenu={onContextMenuFor(() => (
            <PaneMenuItems sessionId={sessionId} visibleIds={visibleIds} zoomed={zoomed} onClose={onClose} close={actions.closeContextMenu} />
          ))}
          style={{
            flexShrink: 0,
            height: 'calc(env(safe-area-inset-top) + 52px)',
            marginTop: top ? 'var(--bar-h, 0px)' : 0,
            padding: 'env(safe-area-inset-top) 6px 0 2px',
            borderBottom: `0.5px solid ${C.sepSoft}`,
            background: C.cell,
          }}
        >
          <IconButton
            type="button"
            label={t('nav.mobile.back')}
            onClick={() => actions.backToMobileTop()}
            size={40}
            color={C.tint}
            lift={false}
            className="press icon-ghost hit-44"
            style={{ '--hit-w': '40px' } as CSSProperties}
          >
            <ChevronLeft size={26} />
          </IconButton>
          {mobileWaitingCount > 0 && (
            <button
              type="button"
              data-mobile-others-waiting=""
              aria-label={t('nav.mobile.waitingOthers', { n: mobileWaitingCount })}
              onClick={() => actions.setMobileTopTab('waiting')}
              className="press hit-44 tabular-nums"
              style={{ flexShrink: 0, minWidth: 24, height: 24, marginLeft: -4, padding: '0 7px', border: 'none', borderRadius: R.full, background: C.attnSoft, color: C.attn, fontSize: 13, fontWeight: 600, cursor: 'pointer', '--hit-w': '32px' } as CSSProperties}
            >
              {mobileWaitingCount > 99 ? '99+' : mobileWaitingCount}
            </button>
          )}
          <div className="min-w-0" style={{ flex: 1, margin: '0 8px' }}>
            <div className="flex min-w-0 items-center" style={{ gap: 6 }}>
              {waiting && <AttentionDot attention="waiting" size={8} />}
              <span className="truncate" title={headTitle} style={{ minWidth: 0, fontSize: 15.5, fontWeight: 600, letterSpacing: '-0.01em', lineHeight: '21px', color: C.label }}>
                {title}
              </span>
            </div>
            <div className="flex min-w-0 items-center" style={{ gap: 8, fontSize: 12, lineHeight: '17px', whiteSpace: 'nowrap', color: C.label3 }}>
              {s.conn !== 'connected' && <ConnectionIndicator state={s.conn} compact />}
              {since != null && <WaitAge since={since} />}
              {sess && showProviderTag(s) && <span className="truncate" data-provider-id={sess.provider} style={{ minWidth: 0 }}>{providerName(s, sess.provider)}</span>}
              <AutoResumeChip plan={room?.autoResume} placement="sub" compact />
              {exec && <TodoChip sessionId={exec} placement="sub" compact />}
              {sess?.isolated && <Tag opt="isolated" color={C.label2}>{t('nav.session.isolated')}</Tag>}
              {sess?.needsApply && <Tag opt="needs-apply" color={C.attn}>{t('nav.session.needsApply')}</Tag>}
              {sess?.applyBlocked && <Tag opt="apply-blocked" color={C.attn}>{t('nav.session.applyBlocked')}</Tag>}
            </div>
          </div>
          {exec && <ViewSwitch sessionId={exec} phase={room?.terminal} placement="pane" />}
          {exec && (
            <IconButton
              type="button"
              data-mobile-project-btn=""
              label={t('project.sheet.open')}
              title={t('project.sheet.open')}
              onClick={() => actions.openMobileProjectSheet(sessionId, exec)}
              size={40}
              color={C.label2}
              lift={false}
              className="press icon-ghost hit-44"
              style={{ '--hit-w': '40px' } as CSSProperties}
            >
              <FolderGit2 size={19} />
            </IconButton>
          )}
          <PaneMenu sessionId={sessionId} visibleIds={visibleIds} zoomed={zoomed} onClose={onClose} />
        </div>
      ) : (
        <div
          className="flex min-w-0 items-center"
          // 칸 머리에만 건다(본문 전체가 아니다). 칸 메뉴와 같은 항목이다.
          onContextMenu={onContextMenuFor(() => (
            <PaneMenuItems sessionId={sessionId} visibleIds={visibleIds} zoomed={zoomed} onClose={onClose} close={actions.closeContextMenu} />
          ))}
          style={{
            flexShrink: 0,
            gap: 8,
            height: 46,
            marginTop: top ? 'var(--bar-h, 0px)' : 0,
            padding: '0 12px 0 16px',
            background: focused || !multi ? C.cell : C.bg,
            borderBottom: `1px solid ${C.sep}`,
          }}
        >
          {/* 좁은 칸에서는 제목 묶음만 잘린다. 줄 전체를 자르면 오른쪽 단추의 팝오버까지 잘린다. */}
          <div className="flex min-w-0 items-center" style={{ flex: 1, gap: 8, overflow: 'hidden' }}>
            {waiting && <AttentionDot attention="waiting" size={8} />}
            <span
              className="truncate"
              title={headTitle}
              style={{
                minWidth: 0,
                fontSize: 14,
                fontWeight: focused || !multi ? 600 : 500,
                color: C.label,
              }}
            >
              {title}
            </span>
            {sess && showProviderTag(s) && (
              <span data-provider-id={sess.provider} style={{ flexShrink: 0, fontSize: 12, color: C.label3 }}>
                {providerName(s, sess.provider)}
              </span>
            )}
            {since != null && (
              <span className="inline-flex" style={{ flexShrink: 0, gap: 4 }}>
                <WaitAge since={since} />
                <span style={{ fontSize: 12.5, color: C.label3 }}>{t('nav.split.waitingSuffix')}</span>
              </span>
            )}
            {sess?.isolated && <Tag opt="isolated" color={C.label2}>{t('nav.session.isolated')}</Tag>}
            {sess?.needsApply && <Tag opt="needs-apply" color={C.attn}>{t('nav.session.needsApply')}</Tag>}
            {sess?.applyBlocked && <Tag opt="apply-blocked" color={C.attn}>{t('nav.session.applyBlocked')}</Tag>}
          </div>
          {hiddenPanes.length > 0 && (
            // 창이 좁아 칸 수 상한을 넘은 칸. 누르면 가장 앞의 숨은 칸과 이 칸의 자리를 맞바꾼다.
            <button
              type="button"
              data-hidden-panes={hiddenPanes.length}
              title={t('nav.split.hiddenChipTitle')}
              onClick={() => actions.replacePaneSession(sessionId, hiddenPanes[0])}
              className="press"
              style={{ flexShrink: 0, height: 24, padding: '0 10px', border: 'none', borderRadius: R.full, background: C.fill, color: C.label2, fontSize: 12.5, fontWeight: 500, cursor: 'pointer' }}
            >
              {t('nav.split.hiddenChip', { n: hiddenPanes.length })}
            </button>
          )}
          {exec && <ViewSwitch sessionId={exec} phase={room?.terminal} placement={multi ? 'pane' : 'island'} />}
          <AutoResumeChip plan={room?.autoResume} placement="pane" compact={false} />
          {exec && <TodoChip sessionId={exec} placement="pane" compact={false} />}
          {exec && !room?.terminal && <TurnOutlinePopover roomId={sessionId} execId={exec} />}
          {othersWaiting.length > 0 && (
            // 확대 중에도 다른 칸의 대기를 놓치지 않게. 누르면 확대를 풀고 가장 오래 기다린 칸으로 간다(포커스 이동이 확대를 푼다).
            <button
              type="button"
              data-zoom-others-waiting
              onClick={() => actions.focusPane(othersWaiting[0])}
              className="press"
              style={{ flexShrink: 0, height: 24, padding: '0 10px', border: 'none', borderRadius: R.full, background: C.fill, color: C.attn, fontSize: 12.5, fontWeight: 600, cursor: 'pointer' }}
            >
              {t('nav.split.othersWaiting', { n: othersWaiting.length })}
            </button>
          )}
          {focused && !room?.terminal && (
            <IconButton
              type="button"
              data-find-toggle
              label={t('nav.topbar.findInSession')}
              title={t('nav.topbar.findInSessionTitle', { mod: MOD })}
              onClick={() => actions.toggleFind()}
              size={28}
              color={C.label2}
            >
              <TextSearch size={15} />
            </IconButton>
          )}
          {multi && (
            <IconButton
              type="button"
              data-split-zoom
              aria-pressed={!!zoomed}
              label={zoomed ? t('nav.split.unzoom') : t('nav.split.zoom')}
              title={zoomed ? t('nav.split.unzoom') : t('nav.split.zoom')}
              onClick={() => actions.toggleZoom(sessionId)}
              size={28}
              color={C.label2}
            >
              {zoomed ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
            </IconButton>
          )}
          <PaneMenu sessionId={sessionId} visibleIds={visibleIds} zoomed={zoomed} onClose={onClose} />
          {multi && onClose && (
            <IconButton
              type="button"
              data-split-close
              label={t('nav.split.close')}
              title={t('nav.split.close')}
              onClick={onClose}
              size={28}
              color={C.label2}
            >
              <X size={14} />
            </IconButton>
          )}
        </div>
      ))}
      {searchRet && (
        <SearchReturnBanner
          query={searchRet.query}
          index={searchRet.hitIndex}
          total={searchRet.totalHits}
          insetTop={!showHead && top}
          onBack={actions.returnToSearch}
          onPrev={() => actions.stepSearchReturn(-1)}
          onNext={() => actions.stepSearchReturn(1)}
          onClose={actions.dismissSearchReturn}
        />
      )}
      {firstConflict && conflictOther && (
        <ConflictBanner
          mark="file"
          warn
          text={`${t('nav.conflict.banner', { path: firstConflict.path, other: conflictOther.title || t('nav.session.untitled') })}${sessionConflicts.length > 1 ? ` ${t('nav.conflict.more', { n: sessionConflicts.length - 1 })}` : ''}`}
          onOpen={() => openOther(conflictOther.id)}
          onClose={() => exec && actions.dismissFileConflicts(exec, sessionConflicts)}
        />
      )}
      {firstCopy && copyOther && (
        <ConflictBanner
          mark="worktree"
          warn={firstCopy.conflict}
          wrap
          text={[
            t(firstCopy.conflict ? 'nav.conflict.copyConflict' : 'nav.conflict.copyOverlap', { path: firstCopy.path, other: copyOther.title || t('nav.session.untitled') }),
            copyConflicts.length > 1 ? t('nav.conflict.more', { n: copyConflicts.length - 1 }) : '',
            '·',
            firstCopy.suggestedFirstSessionId === exec
              ? t('nav.conflict.applyThisFirst')
              : t('nav.conflict.applyFirst', { name: firstCopy.sessions.find((x) => x.id === firstCopy.suggestedFirstSessionId)?.title || t('nav.session.untitled') }),
          ].filter(Boolean).join(' ')}
          onOpen={() => openOther(copyOther.id)}
          onClose={() => exec && actions.dismissWorktreeConflicts(exec, copyConflicts)}
        />
      )}
      {exec && !room?.terminal && <Stream key={exec} sessionId={exec} />}
      {exec && room?.terminal === 'running' && <TerminalSlot key={exec} sessionId={exec} />}
      {room?.terminal && room.terminal !== 'running' && <TerminalProgress phase={room.terminal} />}
      {focused && !room?.terminal && <FindBar pane />}
      {room?.terminal ? null : room?.archivedAt && exec ? (
        // 보관된 작업은 읽기 전용이다. 입력창 대신 안내와 해제 버튼을 둔다(바깥 여백은 Composer와 같은 규칙).
        //   떠 있는 입력창과 달리 대화 칸 맨 아래에 흐름대로 앉는다(높이를 따로 알릴 필요가 없다).
        <div
          style={{
            flexShrink: 0,
            paddingLeft: `max(${s.isNarrow ? 10 : 16}px, env(safe-area-inset-left))`,
            paddingRight: `max(${s.isNarrow ? 10 : 16}px, env(safe-area-inset-right))`,
            paddingBottom: `max(${s.isNarrow ? 10 : 14}px, env(safe-area-inset-bottom))`,
          }}
        >
          <div
            className="mx-auto flex flex-wrap items-center"
            data-archived-banner
            style={{
              maxWidth: 760,
              gap: 10,
              padding: '10px 14px',
              background: C.fill,
              border: `0.5px solid ${C.sep}`,
              borderRadius: 16,
            }}
          >
            <Archive size={16} style={{ color: C.label2, flexShrink: 0 }} aria-hidden />
            <span style={{ flex: 1, minWidth: 160, fontSize: 14, lineHeight: 1.4, color: C.label2 }}>{t('nav.session.archivedBanner')}</span>
            <Button
              tone="primary"
              height={s.coarsePointer ? 44 : 36}
              paddingX={16}
              busy={unarchiving}
              onClick={async () => {
                if (unarchiving) return
                setUnarchiving(true)
                try {
                  await actions.unarchiveSession(exec, { quiet: true })
                } finally {
                  setUnarchiving(false)
                }
              }}
            >
              {t('nav.session.unarchive')}
            </Button>
          </div>
        </div>
      ) : (
        <Composer key={`composer-${sessionId}`} sessionId={sessionId} />
      )}
    </section>
  )
}

/** 검색 결과에서 일반 세션으로 진입했을 때 상단에 띄우는 복귀·결과 이동 띠. */
function SearchReturnBanner({
  query,
  index,
  total,
  insetTop,
  onBack,
  onPrev,
  onNext,
  onClose,
}: {
  query: string
  index: number
  total: number
  insetTop: boolean
  onBack: () => void
  onPrev: () => void
  onNext: () => void
  onClose: () => void
}) {
  const t = useT()
  return (
    <div
      data-search-return-banner=""
      className="flex items-center"
      style={{
        flexShrink: 0,
        gap: 6,
        marginTop: insetTop ? 'var(--bar-h, 0px)' : 0,
        padding: '6px 12px',
        background: C.tintSoft,
        borderBottom: `1px solid ${C.sep}`,
        fontSize: 12.5,
        color: C.label,
      }}
    >
      <button
        type="button"
        data-search-return-back=""
        className="press hit-44"
        onClick={onBack}
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          gap: 3,
          flexShrink: 0,
          height: 26,
          padding: '0 10px 0 6px',
          border: 'none',
          borderRadius: R.full,
          background: C.cell,
          color: C.tint,
          fontSize: 12.5,
          fontWeight: 600,
          cursor: 'pointer',
        }}
      >
        <ChevronLeft size={15} />
        <span>{t('brain.search.returnBarBack')}</span>
      </button>
      <span className="truncate" style={{ flex: 1, minWidth: 0, color: C.label2 }}>
        &ldquo;{query}&rdquo;
      </span>
      {total > 1 && (
        <div className="flex items-center" style={{ gap: 2, flexShrink: 0 }}>
          <span className="tabular-nums" style={{ fontSize: 12, color: C.label3, marginRight: 4 }}>
            {index + 1} / {total}
          </span>
          <IconButton
            type="button"
            data-search-return-prev=""
            label={t('brain.search.returnPrev')}
            title={t('brain.search.returnPrev')}
            onClick={onPrev}
            size={26}
            color={C.label2}
            lift={false}
            className="press icon-ghost hit-44"
            style={{ '--hit-w': '32px' } as CSSProperties}
          >
            <ChevronUp size={15} />
          </IconButton>
          <IconButton
            type="button"
            data-search-return-next=""
            label={t('brain.search.returnNext')}
            title={t('brain.search.returnNext')}
            onClick={onNext}
            size={26}
            color={C.label2}
            lift={false}
            className="press icon-ghost hit-44"
            style={{ '--hit-w': '32px' } as CSSProperties}
          >
            <ChevronDown size={15} />
          </IconButton>
        </div>
      )}
      <IconButton
        type="button"
        data-search-return-close=""
        label={t('common.close')}
        title={t('common.close')}
        onClick={onClose}
        size={26}
        color={C.label2}
        lift={false}
        className="press icon-ghost hit-44"
        style={{ '--hit-w': '32px', flexShrink: 0 } as CSSProperties}
      >
        <X size={14} />
      </IconButton>
    </div>
  )
}

/** 대화 상단의 충돌 안내 한 줄. warn이 아니면 정보 색이다. wrap은 긴 글을 자르지 않고 줄을 바꾼다. */
function ConflictBanner({ mark, warn, wrap, text, onOpen, onClose }: { mark: 'file' | 'worktree'; warn: boolean; wrap?: boolean; text: string; onOpen: () => void; onClose: () => void }) {
  const t = useT()
  const ink = warn ? C.attn : C.label2
  const border = warn ? C.attnBorder : C.sep
  const Icon = warn ? FileWarning : Info
  return (
    <div
      {...{ [`data-${mark}-conflict`]: '' }}
      className="flex items-center"
      style={{
        flexShrink: 0,
        gap: 8,
        padding: '6px 12px',
        background: warn ? C.attnSoft : C.fill,
        borderBottom: `1px solid ${border}`,
        fontSize: 12,
        color: ink,
      }}
    >
      <Icon size={14} style={{ flexShrink: 0 }} aria-hidden />
      <span className={wrap ? undefined : 'truncate'} style={{ flex: 1, minWidth: 0, overflowWrap: wrap ? 'anywhere' : undefined }}>
        {text}
      </span>
      <button
        type="button"
        className="press hit-44"
        onClick={onOpen}
        style={{
          flexShrink: 0,
          height: 24,
          padding: '0 8px',
          border: `1px solid ${border}`,
          borderRadius: R.sm,
          background: C.cell,
          color: ink,
          fontSize: 11.5,
          fontWeight: 600,
          cursor: 'pointer',
        }}
      >
        {t('nav.conflict.openOther')}
      </button>
      <IconButton
        type="button"
        {...{ [`data-${mark}-conflict-close`]: '' }}
        label={t('common.close')}
        title={t('common.close')}
        onClick={onClose}
        size={24}
        color={ink}
        lift={false}
        className="press icon-ghost hit-44"
        style={{ '--hit-w': '32px' } as CSSProperties}
      >
        <X size={14} />
      </IconButton>
    </div>
  )
}
