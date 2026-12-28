import { createStorageErrorReporter } from '../lib/errors'
// 목록 — 재설계 A(2026-09-27): 왼쪽에 뜬 유리 기둥. 폰에서는 같은 기둥이 서랍 안에 든다.
//   프로젝트(작업 폴더)별 묶음. 줄 id는 방 id. 한 줄은 세 줄 — 제목, 상태와 시간, 모델.
//   맨 아래에 Agent Brain(참딩)과 설정을 둔다(예전엔 상단바에 있었다).
import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import clsx from 'clsx'
import { Check, Columns2, ChevronRight, CircleAlert, CircleDashed, Archive, CircleHelp, Clock, FolderGit2, Hand, ListFilter, MoreVertical, PanelLeftClose, PanelLeftOpen, Plus, Search, Settings, SquareTerminal, TextSearch, X, type LucideIcon } from 'lucide-react'
import { actions, chromeSessionId, getState, sessionTurn, useStore } from '../lib/store'
import { inboxRows } from '../lib/activityInbox'
import { ConnectionIndicator } from './ConnectionIndicator'
import { HandChip } from './TopBar'
import type { TurnState, WorkspaceRoom } from '../lib/types'
import type { CompactedSession } from '../lib/brain'
import { MOD, relTime, waitAgeText } from '../lib/format'
import { besideVictimIndex, focusedSessionId, paneNumberOf, visibleCapacity, visibleSessionIds } from '../lib/splitPane'
import { cardPreviewLine } from '../lib/attention'
import { autoResumeTimeText } from '../lib/autoResume'
import { useNow } from '../lib/hooks'
import { compactedAsListItem, compactedRows, compactedTitle, folderName, groupRoomsByProject, normalizeFolder, splitArchived } from '../lib/sessionGroups'
import { sortActiveStripRooms } from '../lib/sessionOrder'
import { sessionRowModel } from '../lib/modelLabel'
import { t, useT } from '../lib/i18n'
import chamdingUrl from '../assets/aether-chamding-mark.png'
import { Collapse, EmptyState, IconButton, Skeleton, Spinner } from './ui'
import { MenuItem, WorkMenu } from './WorkMenu'
import { sessionContextMenu, sessionMenuProps } from './sessionMenu'
import { onContextMenuFor, menuOf, copyItem } from './contextMenuFor'
import { WaitAge } from './WaitAge'
import { C, MS, R, alpha } from '../design/tokens'
import { HomeGlass } from './shell/HomeHead'
import { ServerSwitchButton } from './ServerSwitchButton'
import { HOME_HEAD_H } from './shell/homeLayout'
import { useScrollCollapse } from './shell/useScrollCollapse'

function statusPhrase(room: WorkspaceRoom, live: boolean, turn: TurnState): string {
  if (room.status === 'corrupted') return t('nav.session.status.unreachable')
  if (live && turn === 'requires_action') return t('nav.session.status.waiting')
  if (live && (turn === 'running' || turn === 'operation')) return t('nav.session.status.running')
  if (room.attention === 'waiting') return t('nav.session.status.waiting')
  if (room.attention === 'running') return t('nav.session.status.running')
  if (room.attention === 'background') return t('nav.session.status.background', { n: room.backgroundTasks?.length ?? 0 })
  if (room.attention === 'done') return t('nav.session.status.ended')
  if (room.attention === 'failed') return t('nav.session.status.crashed')
  if (room.status === 'ended') return t('nav.session.status.idle')
  return ''
}

/**
 * 줄 둘째 줄의 색과 아이콘 — statusPhrase와 같은 순서로 판정한다.
 * 뜻이 있는 색만 쓴다(SPEC 1절): 기다림 주황, 끝남 초록, 실패·열 수 없음 빨강, 일하는 중 파랑.
 * 도는 아이콘은 일하는 중 하나뿐이다. 작은 크기에서 모양이 일그러지지 않게 트인 원을 쓴다.
 */
type Tone = 'attn' | 'run' | 'bg' | 'ok' | 'del' | 'idle' | null
function rowTone(room: WorkspaceRoom, live: boolean, turn: TurnState): Tone {
  if (room.status === 'corrupted') return 'del'
  if (live && turn === 'requires_action') return 'attn'
  if (live && (turn === 'running' || turn === 'operation')) return 'run'
  if (room.attention === 'waiting') return 'attn'
  if (room.attention === 'running') return 'run'
  if (room.attention === 'background') return 'bg'
  if (room.attention === 'done') return 'ok'
  if (room.attention === 'failed') return 'del'
  if (room.status === 'ended') return 'idle'
  return null
}
const TONE_COLOR: Record<Exclude<Tone, null>, string> = {
  attn: C.attn,
  run: C.label2,
  bg: C.label2,
  ok: C.ok,
  del: C.del,
  idle: C.label2,
}
function toneIcon(tone: Tone, kind: WorkspaceRoom['attentionKind']): LucideIcon | null {
  if (tone === 'attn') return kind === 'question' ? CircleHelp : Hand
  if (tone === 'run') return null // 일하는 중은 SVG 대신 짝수 크기의 공통 CSS Spinner를 쓴다
  if (tone === 'bg') return CircleDashed // 멈춘 점선 원 — 도는 움직임은 참딩 태엽만 쓴다
  if (tone === 'ok') return Check
  if (tone === 'del') return CircleAlert
  if (tone === 'idle') return Clock
  return null
}

// 그룹은 기본으로 닫혀 있고, 사용자가 연 그룹만 저장한다
const PROJECT_EXPAND_KEY = 'aether.projectExpanded.v1'
const readFailure = createStorageErrorReporter({ component: 'storage', operation: 'web.project_collapse.read' })
const writeFailure = createStorageErrorReporter({ component: 'storage', operation: 'web.project_collapse.write' })

function loadExpanded(): Record<string, boolean> {
  try {
    const raw = localStorage.getItem(PROJECT_EXPAND_KEY)
    readFailure.reset()
    if (!raw) return {}
    const v: unknown = JSON.parse(raw)
    if (!v || typeof v !== 'object') return {}
    const out: Record<string, boolean> = {}
    for (const [key, val] of Object.entries(v)) if (val === true) out[key] = true
    return out
  } catch (error) {
    readFailure.report(error)
    return {}
  }
}

const ARCHIVE_OPEN_KEY = 'aether.archiveOpen.v1'
const archiveReadFailure = createStorageErrorReporter({ component: 'storage', operation: 'web.archive_open.read' })
const archiveWriteFailure = createStorageErrorReporter({ component: 'storage', operation: 'web.archive_open.write' })

function loadArchiveOpen(): boolean {
  try {
    const raw = localStorage.getItem(ARCHIVE_OPEN_KEY)
    archiveReadFailure.reset()
    return raw === '1'
  } catch (error) {
    archiveReadFailure.report(error)
    return false
  }
}

/** 정리된 세션 한 줄. 열어 읽을 수만 있고, 메뉴에는 완전 삭제 하나뿐이다. */
function CompactedRow({ item }: { item: CompactedSession }) {
  const st = useStore()
  const t = useT()
  const rowRef = useRef<HTMLDivElement>(null)
  const title = compactedTitle(item, t('nav.sidebar.compactedUntitled'))
  const label = `${title} · ${t('nav.sidebar.compactedReadOnly')}`
  const open = st.contextMenu?.anchor?.dataset.compactedId === item.id
  const menuItems = (
    <MenuItem danger onClick={() => { actions.closeContextMenu(); actions.requestDelete(compactedAsListItem(item)) }}>
      {t('nav.session.delete')}
    </MenuItem>
  )
  return (
    <div
      ref={rowRef}
      className="session-row press-host group hit-44-in flex w-full items-center text-left"
      data-compacted-id={item.id}
      onContextMenu={onContextMenuFor(() => menuItems)}
      style={{ gap: 4, minHeight: 56, padding: '8px 8px 8px 10px', borderRadius: R.field }}
    >
      <button
        type="button"
        className="press-target flex min-w-0 flex-1 flex-col text-left"
        title={label}
        aria-label={label}
        style={{ gap: 2, padding: 0, border: 'none', background: 'transparent', cursor: 'pointer' }}
        onClick={() => {
          actions.openCompacted(item)
          if (getState().drawerOpen) actions.toggleDrawer(false)
        }}
      >
        <span className="truncate" style={{ fontSize: 15, fontWeight: 500, color: C.label2, lineHeight: 1.35 }}>{title}</span>
        <span className="truncate" style={{ fontSize: 13, color: C.label3, lineHeight: 1.35 }}>
          {[folderName(normalizeFolder(item.cwd ?? '')), relTime(item.lastActivityAt)].filter(Boolean).join(' · ')}
        </span>
      </button>
      <IconButton
        type="button"
        className="card-action"
        size={st.coarsePointer ? 36 : 28}
        data-session-opt="work-menu"
        aria-expanded={open}
        aria-haspopup="menu"
        label={t('nav.session.menu')}
        title={t('nav.session.menu')}
        onClick={(e) => {
          e.stopPropagation()
          if (open) return actions.closeContextMenu()
          const rect = e.currentTarget.getBoundingClientRect()
          actions.openContextMenu({ x: rect.right - 188, y: rect.bottom + 6, items: menuItems, anchor: rowRef.current ?? e.currentTarget, byKeyboard: e.detail === 0 })
        }}
      >
        <MoreVertical size={14} />
      </IconButton>
    </div>
  )
}

/** 정리된 세션을 한 번에 그리는 수. 넘으면 「더 보기」로 늘린다. */
const COMPACTED_PAGE = 50

function RoomRow({ room, archived }: { room: WorkspaceRoom; archived?: boolean }) {
  const st = useStore()
  const t = useT()
  const cap = visibleCapacity(st.isWide, st.paneW, st.paneH)
  const isOnScreen = visibleSessionIds(st.activeId, st.sideIds, cap).includes(room.id)
  const isCurrent = focusedSessionId(st.focusedId, st.activeId, st.sideIds, cap) === room.id
  const live = isOnScreen
  // 칸이 둘 이상일 때 떠 있는 줄의 칸 번호, 그리고 옆에 열 수 있는지(넓은 창에서 칸이 둘 이상 들어갈 때, 아직 안 떠 있는 줄).
  const paneNo = paneNumberOf(room.id, st.activeId, st.sideIds, cap)
  const canBeside = st.isWide && cap >= 2 && !archived && !isOnScreen && room.status !== 'corrupted'
  const victim = canBeside ? besideVictimIndex(room.id, st.activeId, st.sideIds, st.focusedId, cap, st.focusOrder) : null
  const besideLabel = victim != null ? t('nav.sidebar.openBesideReplace', { n: victim + 1 }) : t('nav.sidebar.openBeside')
  const exec = room.sourceSessionId
  const turn = live && exec ? sessionTurn(st, exec) : 'idle'
  const title = room.title || t('nav.session.untitled')
  const phrase = statusPhrase(room, live, turn)
  const tone = rowTone(room, live, turn)
  const Icon = toneIcon(tone, room.attentionKind)
  const archiveBlocked = tone === 'attn' || tone === 'run' || tone === 'bg'
  const attention = room.attention ?? 'idle'
  // 기다림·실패는 무엇을 기다리는지(권한·질문 문구)가 더 쓸모 있다. 일함·끝남은 짧은 상태말.
  //   나머지는 마지막 말(미리보기)을 보여 주고, 그것도 없으면 상태말.
  const meta =
    room.terminal
      ? t(`session.terminal.row.${room.terminal}`)
      : tone === 'attn' || tone === 'del'
      ? room.attentionPreview || phrase
      : tone === 'run' || tone === 'bg' || tone === 'ok'
        ? phrase
        : cardPreviewLine(room, '') || phrase
  // 터미널이 무엇을 기다리는지 모르므로 상태 색 없이 중립 색으로 둔다.
  const metaColor = tone && !room.terminal ? TONE_COLOR[tone] : C.label2
  const when = room.lastActivityAt != null && (
    <span style={{ marginLeft: 'auto', flexShrink: 0, fontSize: 12.5, color: C.label3 }}>{relTime(room.lastActivityAt)}</span>
  )
  // 보관된 줄은 상태 표시 없이 「폴더 · 보관 N일 전」 한 줄만 둔다.
  const archivedMeta = archived
    ? t('nav.sidebar.archivedMeta', { folder: folderName(normalizeFolder(room.cwd)), when: relTime(room.archivedAt ?? 0) })
    : ''
  const sess = room.sourceSessionId ? st.sessions.find((x) => x.id === room.sourceSessionId) : undefined
  const catalog = sess && chromeSessionId(st) === sess.id ? st.availableModels : null
  const model = sessionRowModel(sess, catalog)

  return (
    <div
      className={clsx(
        // hit-44-in = 줄 안의 작업 메뉴 버튼(WorkMenu)을 폰에서 44까지 넓힌다(index.css).
        // group = 마우스 기기에서는 줄에 올렸을 때만 작업 메뉴(.card-action)가 보인다.
        'session-row press-host group hit-44-in flex w-full items-center text-left',
        isCurrent && 'session-row-current',
        isOnScreen && 'session-row-on',
      )}
      title={st.isWide && cap >= 2 && !archived ? t('nav.sidebar.rowTitle', { mod: MOD }) : undefined}
      data-session-id={room.id}
      data-room-id={room.id}
      data-room-kind={room.kind}
      data-attention={attention}
      onContextMenu={sessionContextMenu(room, archiveBlocked)}
      style={{ gap: 4, minHeight: archived ? 56 : 68, padding: '8px 8px 8px 10px', borderRadius: R.field }}
    >
      <button
        type="button"
        className="press-target flex min-w-0 flex-1 flex-col text-left"
        style={{ gap: 2, padding: 0, border: 'none', background: 'transparent', cursor: 'pointer' }}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey) {
            e.preventDefault()
            actions.selectSession(room.id, { beside: true })
            if (getState().drawerOpen) actions.toggleDrawer(false)
          }
        }}
        onClick={(e) => {
          actions.selectSession(room.id, { beside: e.metaKey || e.ctrlKey })
          if (getState().drawerOpen) actions.toggleDrawer(false)
        }}
      >
        <span className="flex min-w-0 items-center" style={{ gap: 8 }}>
          <span className="min-w-0 flex-1 truncate" style={{ fontSize: 15, fontWeight: 500, color: archived ? C.label2 : C.label, lineHeight: 1.35 }}>
            {title}
          </span>
          {paneNo > 0 && (
            <span
              data-pane-no={paneNo}
              aria-label={t('nav.sidebar.paneNo', { n: paneNo })}
              title={t('nav.sidebar.paneNo', { n: paneNo })}
              className="inline-flex items-center justify-center"
              style={{ flexShrink: 0, minWidth: 18, height: 18, padding: '0 5px', borderRadius: R.full, background: C.fill, color: C.label2, fontSize: 11.5, fontWeight: 600 }}
            >
              {paneNo}
            </span>
          )}
        </span>
        {archived ? (
          <span className="truncate" style={{ fontSize: 13, color: C.label3, lineHeight: 1.35 }}>{archivedMeta}</span>
        ) : meta && (
        <span className="flex min-w-0 items-center" style={{ gap: 8, fontSize: 13, lineHeight: 1.35 }}>
          <span className="flex min-w-0 items-center" style={{ gap: 4, color: metaColor, fontWeight: tone === 'attn' ? 500 : 400 }}>
            {room.terminal
              ? <SquareTerminal size={13} style={{ flexShrink: 0 }} aria-hidden />
              : tone === 'run'
                ? <Spinner size={12} thickness={2} color={C.label2} track={C.sep} />
                : Icon && <Icon size={13} style={{ flexShrink: 0 }} aria-hidden />}
            <span className="truncate">{meta}</span>
          </span>
          {tone === 'attn' && room.attentionSince != null && <WaitAge since={room.attentionSince} prefix="· " />}
          {when}
        </span>
        )}
        {!archived && (model || !meta) && (
          <span className="flex min-w-0 items-center" style={{ gap: 8, fontSize: 12.5, color: C.label3, lineHeight: 1.35 }}>
            {model && <span className="truncate" data-session-model={model}>{model}</span>}
            {/* 보여 줄 상태가 없는 줄은 시간만 든 빈 줄을 만들지 않고 모델 옆에 붙인다. */}
            {!meta && when}
          </span>
        )}
      </button>
      {/* 마우스 기기에서는 줄 오른쪽 끝의 시간 자리에 겹쳐 두고, 올렸을 때만 시간과 바뀐다(index.css). */}
      <div className="row-actions flex items-center" style={{ gap: 4 }}>
      {canBeside && (
        <span onClick={(e) => e.stopPropagation()} style={{ flexShrink: 0 }}>
          <IconButton
            type="button"
            className="card-action"
            data-session-opt="open-beside-btn"
            label={besideLabel}
            title={besideLabel}
            size={st.coarsePointer ? 36 : 28}
            color={C.label2}
            onClick={(e) => {
              e.stopPropagation()
              actions.openBeside(room.id)
            }}
          >
            <Columns2 size={14} />
          </IconButton>
        </span>
      )}
      <WorkMenu size={st.coarsePointer ? 36 : 28} {...sessionMenuProps(room, archiveBlocked)} />
      </div>
    </div>
  )
}

/** 접힌 띠의 대기 세션 칩. 제목 머리글자 한 글자와 오른쪽 아래 상태 아이콘. 색은 기다림 주황 하나. */
function RailChip({ room }: { room: WorkspaceRoom }) {
  const t = useT()
  const st = useStore()
  const paneNo = paneNumberOf(room.id, st.activeId, st.sideIds, visibleCapacity(st.isWide, st.paneW, st.paneH))
  const now = useNow()
  const waiting = room.attention === 'waiting'
  const resume = room.autoResume
  // 대기 중이 아니면 자동 재개 예약 때문에 띠에 오른 칩이다 — 시계 아이콘과 예약 시각을 이름에 싣는다.
  const Icon = waiting ? toneIcon('attn', room.attentionKind) : resume?.gaveUp ? CircleAlert : Clock
  const title = room.title || t('nav.session.untitled')
  const age = room.attentionSince != null ? waitAgeText(room.attentionSince, now) : ''
  const resumeText = resume ? (resume.restartCutAt !== undefined ? t('nav.autoResume.restartCut') : resume.gaveUp ? t('nav.autoResume.gaveUp') : t('nav.autoResume.at', { time: autoResumeTimeText(resume.at ?? now, now) })) : ''
  const label = [waiting ? t('nav.sidebar.railItem', { title, status: t('nav.session.status.waiting'), age }).trim() : title, resumeText].filter(Boolean).join(' · ')
  return (
    <button
      type="button"
      data-rail-chip={room.id}
      title={label}
      aria-label={label}
      onClick={(e) => actions.selectSession(room.id, { beside: e.metaKey || e.ctrlKey })}
      onContextMenu={sessionContextMenu(room, waiting || room.attention === 'running' || room.attention === 'background')}
      className="press hit-44 relative inline-flex items-center justify-center"
      style={{ width: 36, height: 36, flexShrink: 0, border: 'none', borderRadius: R.full, background: waiting ? alpha.attn(0.16) : C.fill, color: waiting ? C.attn : C.label2, fontSize: 15, fontWeight: 600, cursor: 'pointer' }}
    >
      <span aria-hidden>{Array.from(title)[0]?.toUpperCase()}</span>
      {paneNo > 0 && (
        <span
          data-pane-no={paneNo}
          aria-hidden
          style={{ position: 'absolute', right: -2, top: -2, minWidth: 16, height: 16, padding: '0 4px', borderRadius: R.full, background: C.bg2, color: C.label2, fontSize: 11, fontWeight: 600, display: 'inline-flex', alignItems: 'center', justifyContent: 'center' }}
        >
          {paneNo}
        </span>
      )}
      {Icon && (
        <span aria-hidden style={{ position: 'absolute', right: -2, bottom: -2, width: 16, height: 16, borderRadius: R.full, background: C.bg2, display: 'inline-flex', alignItems: 'center', justifyContent: 'center' }}>
          <Icon size={11} />
        </span>
      )}
    </button>
  )
}

export function Sidebar({ fullScreen = false }: { fullScreen?: boolean } = {}) {
  const s = useStore()
  const t = useT()
  const [query, setQuery] = useState('')
  const [expanded, setExpanded] = useState<Record<string, boolean>>(loadExpanded)
  const [archiveOpen, setArchiveOpen] = useState(loadArchiveOpen)
  // 정리된 세션 펼침과 그린 개수. 저장하지 않고 메모리에만 둔다.
  const [compactedOpen, setCompactedOpen] = useState(false)
  const [compactedLimit, setCompactedLimit] = useState(COMPACTED_PAGE)
  const { active: activeRooms, archived: archivedRooms } = useMemo(() => splitArchived(s.rooms), [s.rooms])
  const groups = useMemo(() => groupRoomsByProject(activeRooms, s.sessions), [activeRooms, s.sessions])
  const narrow = s.isNarrow
  const rail = s.sidebarCollapsed && !narrow && !fullScreen
  // 접고 펼친 뒤 포커스는 토글 버튼에 둔다(처음 그릴 때는 건드리지 않는다).
  const toggleRef = useRef<HTMLButtonElement>(null)
  // 모바일 전체 화면: 목록이 위로 올라가면 머리 유리 막이 서서히 나타난다(--scroll-p는 fadeRef에 쓴다).
  const [scrollEl, setScrollEl] = useState<HTMLElement | null>(null)
  const fadeRef = useRef<HTMLDivElement>(null)
  // 컴퓨터(접지 않은 사이드바)도 같은 훅으로 목록 맨 위만 흐려지게 한다. --scroll-p는 목록 래퍼에 쓴다.
  const listFade = !fullScreen && !narrow && !rail
  useScrollCollapse(fullScreen || listFade ? scrollEl : null, fadeRef)
  const railMounted = useRef(false)
  useEffect(() => {
    if (railMounted.current) toggleRef.current?.focus()
    railMounted.current = true
  }, [rail])
  // 상단 활성 띠: 기다림 → 일하는 중(백그라운드 포함) → 자동 재개 예약 순으로 올린다.
  //   같은 묶음 안에서는 실시간 lastActivityAt 대신 안정된 시각(대기 시작·사람 마지막 입력·생성 시각)으로 고정해 응답 중 순서 바뀜을 막는다.
  const waitingRooms = useMemo(() => sortActiveStripRooms(activeRooms, s.sessions), [activeRooms, s.sessions])
  // 종은 알릴 것이 있을 때만 자리를 차지한다(HandChip이 같은 조건으로 그린다).
  const railBell = !narrow && s.presenceLive && inboxRows(s.rooms).length > 0 ? 46 : 0
  // 하단 Brain·설정 두 버튼(88px) 자리를 빼고 대기 칩 개수를 잰다.
  const railFit = Math.max(1, Math.floor((s.paneH - 20 - 28 - 38 - 82 - 10 - 44 - 92 + 8 - railBell) / 44))
  const railShown = waitingRooms.length > railFit + 1 ? waitingRooms.slice(0, railFit) : waitingRooms
  const railMore = waitingRooms.length - railShown.length

  const toggleProject = (key: string) => {
    setExpanded((prev) => {
      const next = { ...prev }
      if (next[key]) delete next[key]
      else next[key] = true
      try {
        localStorage.setItem(PROJECT_EXPAND_KEY, JSON.stringify(next))
        writeFailure.reset()
      } catch (error) {
        writeFailure.report(error)
        /* 저장 불가 */
      }
      return next
    })
  }

  const toggleArchive = () => {
    // 펼칠 때 서버와 맞춘다. 그 사이 자동 정리로 보관 세션이 정리된 세션으로 바뀌었을 수 있다.
    if (!archiveOpen) void actions.refreshSessions()
    setArchiveOpen((prev) => {
      try {
        localStorage.setItem(ARCHIVE_OPEN_KEY, prev ? '0' : '1')
        archiveWriteFailure.reset()
      } catch (error) {
        archiveWriteFailure.report(error)
        /* 저장 불가 */
      }
      return !prev
    })
  }

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    return groups
      .map((g) => {
        const folderHit = !!q && (
          g.title.toLowerCase().includes(q) ||
          g.label.toLowerCase().includes(q) ||
          g.key.toLowerCase().includes(q)
        )
        return {
          ...g,
          rooms: g.rooms.filter((r) => {
            if (!q || folderHit) return true
            return (
              r.title.toLowerCase().includes(q) ||
              (r.preview ?? '').toLowerCase().includes(q) ||
              (r.attentionPreview ?? '').toLowerCase().includes(q)
            )
          }),
        }
      })
      .filter((g) => g.rooms.length > 0)
  }, [groups, query])

  // 보관됨도 같은 검색 규칙(제목·미리보기)으로 거른다.
  const archivedShown = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return archivedRooms
    return archivedRooms.filter((r) => r.title.toLowerCase().includes(q) || (r.preview ?? '').toLowerCase().includes(q))
  }, [archivedRooms, query])
  const compactedShown = useMemo(() => compactedRows(s.compacted, s.rooms, query), [s.compacted, s.rooms, query])
  const total = groups.reduce((n, g) => n + g.rooms.length, 0) + archivedRooms.length + s.compacted.length
  // 검색에 걸린 보관 줄이 있으면 저장값과 관계없이 펼쳐 보여 준다. 정리된 세션이 걸려도 같다.
  const searching = query.trim() !== ''
  const archiveExpanded = archiveOpen || (searching && (archivedShown.length > 0 || compactedShown.length > 0))
  const compactedExpanded = compactedOpen || (searching && compactedShown.length > 0)
  // 지금 보는 세션이 보관됨이면 그 목록을 펼치고 줄이 보이게 한다(저장값은 바꾸지 않는다).
  const currentId = focusedSessionId(s.focusedId, s.activeId, s.sideIds, visibleCapacity(s.isWide, s.paneW, s.paneH))
  const currentArchived = !!currentId && archivedRooms.some((r) => r.id === currentId)
  useEffect(() => {
    if (currentArchived) setArchiveOpen(true)
  }, [currentId, currentArchived])
  useEffect(() => {
    if (!currentId || !currentArchived || !archiveExpanded) return
    const show = () => document.querySelector(`[data-room-id="${CSS.escape(currentId)}"]`)?.scrollIntoView({ block: 'nearest' })
    const f = requestAnimationFrame(show)
    const timer = window.setTimeout(show, MS.out) // 펼침 애니메이션이 끝난 뒤 한 번 더 맞춘다
    return () => { cancelAnimationFrame(f); window.clearTimeout(timer) }
  }, [currentId, archiveExpanded, currentArchived])
  // 폰 서랍에서 Brain·설정을 열면 서랍은 닫는다 — 안 닫으면 창을 닫은 뒤 서랍이 다시 보인다.
  const leaveDrawer = () => {
    if (narrow) actions.toggleDrawer(false)
  }
  // label인 이유: 검색칸 둘레를 눌러도 검색칸이 켜진다. 목록 필터 아이콘으로 전체 검색과 구분한다.
  const filterBox = (
      <label
        className="side-search hit-44 hit-44-under flex items-center"
        style={{ flexShrink: 0, gap: 8, height: fullScreen ? 40 : 34, padding: '0 8px 0 10px', borderRadius: fullScreen ? R.field : R.btn, background: C.cell, border: `1px solid ${C.sep}`, color: C.label3, marginBottom: fullScreen ? 10 : undefined }}
      >
        {fullScreen ? <Search size={17} style={{ flexShrink: 0 }} aria-hidden /> : <ListFilter size={15} style={{ flexShrink: 0 }} aria-hidden />}
        <input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={t(fullScreen ? 'nav.sidebar.searchAll' : 'nav.sidebar.search')}
          aria-label={t(fullScreen ? 'nav.sidebar.searchAll' : 'nav.sidebar.search')}
          data-sidebar-search
          style={{ flex: 1, minWidth: 0, border: 'none', outline: 'none', background: 'transparent', color: C.label, fontSize: 15 }}
        />
        {query && (
          <IconButton
            type="button"
            label={t('brain.search.clear')}
            onClick={(e) => { e.preventDefault(); setQuery('') }}
            size={24}
            color={C.label3}
            lift={false}
            className="hit-44"
          >
            <X size={14} />
          </IconButton>
        )}
      </label>
  )

  return (
    <aside
      className={fullScreen ? 'flex min-h-0 flex-1 flex-col' : narrow ? 'side-anim flex min-h-0 flex-col' : 'side-anim flex min-h-0 flex-col'}
      style={{
        // 폭은 양쪽 다 직접 준다. 모바일 상위 탭 전체 화면(fullScreen)은 가로를 꽉 채운다.
        // 데스크톱은 화면 왼쪽 끝에 밀착한 도킹 패널이며, 안전 영역은 paddingLeft와 폭에 포함한다.
        width: fullScreen
          ? '100%'
          : narrow
            ? 'min(320px, calc(100vw - 16px))'
            : rail
              ? 'calc(56px + env(safe-area-inset-left))'
              : 'calc(288px + env(safe-area-inset-left))',
        overflow: rail ? 'hidden' : undefined,
        height: fullScreen ? '100%' : narrow ? '100%' : undefined,
        margin: 0,
        flexShrink: fullScreen ? 1 : 0,
        gap: 10,
        padding: fullScreen
          ? 0
          : narrow
            ? '14px 10px 10px'
            : '12px 10px 10px max(10px, env(safe-area-inset-left))',
        borderRadius: fullScreen ? 0 : narrow ? R.modal : 0,
        background: fullScreen ? C.bg : C.rail,
        borderRight: fullScreen ? undefined : `1px solid ${C.sep}`,
      }}
    >
      {rail ? (
        <div className="side-fade flex min-h-0 flex-1 flex-col items-center" style={{ gap: 10 }}>
          {/* 펼쳤을 때의 「Aether」 글자를 대신한다. */}
          <img src={chamdingUrl} width={28} height={28} alt="Aether" style={{ display: 'block', objectFit: 'contain', flexShrink: 0 }} />
          <ConnectionIndicator state={s.conn} compact />
          <IconButton
            type="button"
            ref={toggleRef}
            label={t('nav.sidebar.expand')}
            aria-expanded={false}
            onClick={() => actions.toggleSidebarCollapsed()}
            className="hit-44 press icon-ghost"
            size={36}
            color={C.label2}
            lift={false}
          >
            <PanelLeftOpen size={19} />
          </IconButton>
          <IconButton
            type="button"
            label={t('nav.sidebar.searchPast')}
            data-search-open
            onClick={() => { leaveDrawer(); actions.openSearch() }}
            className="hit-44 press icon-ghost"
            size={36}
            color={C.label2}
            lift={false}
          >
            <Search size={18} />
          </IconButton>
          <IconButton
            type="button"
            label={t('nav.session.new')}
            onClick={() => actions.openModal()}
            className="hit-44 press icon-ghost"
            size={36}
            color={C.label2}
            lift={false}
          >
            <Plus size={20} />
          </IconButton>
          <HandChip inSidebar />
          {waitingRooms.length > 0 && (
            <nav aria-label={t('nav.sidebar.waitingRail')} className="flex min-h-0 flex-col items-center" style={{ gap: 8, paddingTop: 4 }}>
              {railShown.map((room) => (
                <RailChip key={room.id} room={room} />
              ))}
              {railMore > 0 && (
                <button
                  type="button"
                  aria-label={t('nav.sidebar.railMore', { n: railMore })}
                  title={t('nav.sidebar.railMore', { n: railMore })}
                  onClick={() => actions.setHandListOpen(true)}
                  className="press hit-44 inline-flex items-center justify-center"
                  style={{ width: 36, height: 36, flexShrink: 0, border: 'none', borderRadius: R.full, background: C.fill, color: C.attn, fontSize: 13, fontWeight: 600, cursor: 'pointer' }}
                >
                  +{railMore}
                </button>
              )}
            </nav>
          )}
          <div style={{ marginTop: 'auto', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 6, paddingTop: 8, borderTop: `0.5px solid ${C.sep}`, width: '100%' }}>
            <button
              type="button"
              aria-label={t('nav.topbar.brain')}
              title={t('nav.topbar.brainTitle')}
              onClick={() => actions.openBrain()}
              className="brain-orb press icon-ghost hit-44 relative inline-flex items-center justify-center"
              style={{ width: 38, height: 38, borderRadius: R.full, border: 'none', background: s.brainOpen ? C.tintSoft : 'transparent', cursor: 'pointer' }}
            >
              <FolderGit2 size={20} aria-hidden style={{ color: s.brainOpen ? C.tint : C.label2 }} />
            </button>
            <ServerSwitchButton size={36} iconSize={18} />
            <IconButton
              type="button"
              label={t('nav.topbar.settings')}
              title={t('nav.topbar.settings')}
              onClick={() => actions.openSettings()}
              className="hit-44 press icon-ghost"
              size={36}
              color={C.label2}
              lift={false}
            >
              <Settings size={18} />
            </IconButton>
          </div>
        </div>
      ) : (
      <div ref={fullScreen ? fadeRef : undefined} className="side-fade flex min-h-0 flex-1 flex-col" style={{ gap: 10, position: fullScreen ? 'relative' : undefined }}>
      {fullScreen && <HomeGlass />}
      {/* 머리 버튼은 36, 사이 8 — 폰에서 누름 범위(index.css .hit-44)를 44로 넓혀도 이웃과 겹치지 않는다. */}
      {!fullScreen && <div
        className="flex items-center"
        style={{
          flexShrink: 0,
          gap: 6,
          paddingLeft: 6,
          '--hit-w': '44px',
        } as CSSProperties}
      >
        <span className="inline-flex min-w-0 items-center" style={{ flex: 1, gap: 8, fontSize: 19, fontWeight: 700, letterSpacing: '-0.025em', color: C.label }}>
          <img src={chamdingUrl} width={24} height={24} alt="" aria-hidden style={{ display: 'block', objectFit: 'contain', flexShrink: 0 }} />
          <span>Aether</span>
          <ConnectionIndicator state={s.conn} compact />
        </span>
        {!narrow && <HandChip inSidebar />}
        {!narrow && (
          <IconButton
            type="button"
            ref={toggleRef}
            label={t('nav.sidebar.collapse')}
            aria-expanded
            onClick={() => actions.toggleSidebarCollapsed()}
            className="hit-44 press icon-ghost"
            size={36}
            color={C.label2}
            lift={false}
          >
            <PanelLeftClose size={19} />
          </IconButton>
        )}
        <IconButton
          type="button"
          label={t('nav.sidebar.searchPast')}
          title={`${t('nav.sidebar.searchPast')} (${MOD}+K)`}
          data-search-open
          onClick={() => { leaveDrawer(); actions.openSearch() }}
          className="hit-44 press icon-ghost"
          size={36}
          color={C.label2}
          lift={false}
        >
          <Search size={18} />
        </IconButton>
        <IconButton
          type="button"
          label={t('nav.session.new')}
          data-session-opt="new-work"
          onClick={() => actions.openModal()}
          className="hit-44 press icon-ghost"
          size={36}
          color={C.label2}
          lift={false}
        >
          <Plus size={20} />
        </IconButton>
        {narrow && chromeSessionId(s) && (
          <IconButton
            type="button"
            label={t('nav.topbar.findInSession')}
            data-find-toggle
            onClick={() => { actions.toggleDrawer(false); actions.toggleFind() }}
            className="hit-44 press icon-ghost"
            size={36}
            color={C.label2}
            lift={false}
          >
            <TextSearch size={18} />
          </IconButton>
        )}
        {narrow && (
          <IconButton
            type="button"
            label={t('nav.sidebar.closeList')}
            onClick={() => actions.toggleDrawer(false)}
            className="hit-44 press icon-ghost"
            size={36}
            color={C.label2}
            lift={false}
          >
            <X size={18} />
          </IconButton>
        )}
      </div>}

      {!fullScreen && filterBox}

      <div ref={listFade ? fadeRef : undefined} className={listFade ? 'relative flex min-h-0 flex-1 flex-col' : 'contents'}>
      {listFade && <div className="scroll-glass-fade" aria-hidden />}
      <div
        ref={fullScreen || listFade ? setScrollEl : undefined}
        className="scroll-area min-h-0 flex-1 overflow-y-auto"
        style={{
          overflowX: 'hidden',
          // 전체 화면은 머리 막 높이만큼 위를 비워 두고 목록 필터를 그 안에 둔다. 스크롤하면 막 뒤로 흐려지며 들어간다.
          ...(fullScreen ? { padding: `calc(${HOME_HEAD_H} + 2px) 14px var(--mobile-tabbar-h)`, scrollPaddingTop: HOME_HEAD_H } : null),
        }}
      >
        {fullScreen && filterBox}
        {/* 이름으로 못 찾으면 같은 낱말로 지난 대화 내용을 찾는다. 입력칸은 하나만 둔다. */}
        {fullScreen && query.trim() !== '' && (
          <button
            type="button"
            data-search-open
            onClick={() => actions.openSearch(query)}
            className="press-row flex w-full items-center text-left"
            style={{ gap: 10, minHeight: 48, marginBottom: 6, padding: '0 10px', border: 'none', borderRadius: R.field, background: 'transparent', color: C.tint, fontSize: 15, cursor: 'pointer' }}
          >
            <Search size={17} aria-hidden style={{ flexShrink: 0 }} />
            <span className="min-w-0 flex-1 truncate">{t('nav.sidebar.searchInChats', { q: query.trim() })}</span>
            <ChevronRight size={16} aria-hidden style={{ flexShrink: 0, color: C.label3 }} />
          </button>
        )}
        {/* 그룹이 닫혀 있어도 기다리는·작업 중인 세션을 바로 찾도록 맨 위에 모은다. */}
        {query.trim() === '' && waitingRooms.length > 0 && (
          <section data-active-strip="" style={{ marginBottom: 10 }}>
            <div style={{ padding: '2px 8px 4px', fontSize: 11.5, fontWeight: 600, color: C.label3 }}>
              {t('nav.sidebar.activeStrip')}
            </div>
            <div className="flex flex-col" style={{ gap: 2 }}>
              {waitingRooms.map((room) => (
                <RoomRow key={`active-${room.id}`} room={room} />
              ))}
            </div>
          </section>
        )}
        {s.loadingSessions && total === 0 ? (
          // 세션 줄 모양의 자리표시. 글자 "불러오는 중"은 낭독기용으로만 남긴다.
          <div role="status" aria-busy="true" style={{ display: 'flex', flexDirection: 'column', gap: 16, padding: '12px 10px' }}>
            <span className="sr-only">{t('nav.sidebar.loading')}</span>
            {[0, 1, 2, 3].map((i) => (
              <div key={i} aria-hidden style={{ display: 'flex', flexDirection: 'column', gap: 7 }}>
                <Skeleton width={i % 2 ? '58%' : '72%'} height={14} />
                <Skeleton width="42%" height={12} />
              </div>
            ))}
          </div>
        ) : total === 0 ? (
          <EmptyState title={t('nav.sidebar.emptyTitle')} desc={t('nav.sidebar.emptyHint')} />
        ) : filtered.length === 0 && archivedShown.length === 0 && compactedShown.length === 0 && query.trim() !== '' ? (
          <div style={{ padding: '8px 10px', fontSize: 13, color: C.label3 }}>
            {t('nav.sidebar.searchEmpty')}
          </div>
        ) : (
          filtered.map((group, i) => {
            // 검색 중에는 결과가 가려지지 않게 모두 연다
            const open = !!expanded[group.key] || query.trim() !== ''
            const name = group.title || t('nav.sidebar.unknownProject')
            const panelId = `project-panel-${i}`
            return (
              <section key={group.key || 'unknown'} data-project-key={group.key}>
                <button
                  type="button"
                  data-project-head
                  aria-expanded={open}
                  aria-controls={panelId}
                  title={group.key || t('nav.sidebar.unknownProject')}
                  onClick={() => toggleProject(group.key)}
                  onContextMenu={onContextMenuFor(() => menuOf(
                    <MenuItem onClick={() => toggleProject(group.key)}>{open ? t('composer.code.collapse') : t('composer.code.expand')}</MenuItem>,
                    copyItem(group.key, t('menu.copyFolderPath')),
                  ))}
                  className="press-row flex w-full items-center text-left"
                  style={{
                    gap: 6,
                    height: narrow ? 44 : 32,
                    padding: '0 8px',
                    border: 'none',
                    background: 'transparent',
                    cursor: 'pointer',
                  }}
                >
                  <ChevronRight size={14} className="chev-rot" data-open={open ? '1' : undefined} style={{ color: C.label3, flexShrink: 0 }} aria-hidden />
                  <span className="truncate" style={{ fontSize: 13, fontWeight: 600, color: C.label2 }}>
                    {name}
                  </span>
                  <span style={{ flexShrink: 0, fontSize: 12.5, color: C.label3 }}>
                    {t('nav.sidebar.sessionCount', { n: group.rooms.length })}
                  </span>
                </button>
                <Collapse open={open} id={panelId}>
                  <div className="flex flex-col" style={{ gap: 2 }}>
                    {group.rooms.map((room) => (
                      <RoomRow key={room.id} room={room} />
                    ))}
                  </div>
                </Collapse>
              </section>
            )
          })
        )}
        {/* 보관됨 — 맨 아래에 접어 둔다. 보관한 작업이 없으면(또는 검색에 안 걸리면) 통째로 숨긴다. */}
        {!(s.loadingSessions && total === 0) && (archivedShown.length > 0 || compactedShown.length > 0) && (
          <section data-archive-group style={{ marginTop: 6, paddingTop: 4, borderTop: `0.5px solid ${C.sep}` }}>
            <button
              type="button"
              data-project-head
              aria-expanded={archiveExpanded}
              aria-controls="archive-panel"
              aria-label={t('nav.sidebar.archivedAria', { n: archivedShown.length + compactedShown.length })}
              onClick={toggleArchive}
              className="press-row flex w-full items-center text-left"
              style={{ gap: 6, height: narrow ? 44 : 32, padding: '0 8px', border: 'none', background: 'transparent', cursor: 'pointer' }}
            >
              <ChevronRight size={14} className="chev-rot" data-open={archiveExpanded ? '1' : undefined} style={{ color: C.label3, flexShrink: 0 }} aria-hidden />
              <Archive size={14} style={{ color: C.label2, flexShrink: 0 }} aria-hidden />
              <span className="truncate" style={{ fontSize: 13, fontWeight: 600, color: C.label2 }}>{t('nav.sidebar.archived')}</span>
              <span style={{ flexShrink: 0, fontSize: 12.5, color: C.label3 }}>
                {t('nav.sidebar.sessionCount', { n: archivedShown.length + compactedShown.length })}
              </span>
            </button>
            <Collapse open={archiveExpanded} id="archive-panel">
              <div className="flex flex-col" style={{ gap: 2 }}>
                {archivedShown.map((room) => (
                  <RoomRow key={room.id} room={room} archived />
                ))}
                {compactedShown.length > 0 && (
                  <>
                    {/* 보관 줄과 같은 깊이에 둔다. 사이드바는 두 단계까지만 쓴다. */}
                    <button
                      type="button"
                      aria-expanded={compactedExpanded}
                      aria-controls="compacted-panel"
                      onClick={() => setCompactedOpen((v) => !v)}
                      className="press-row flex w-full items-center text-left"
                      style={{ gap: 6, height: narrow ? 44 : 32, padding: '0 8px', border: 'none', background: 'transparent', cursor: 'pointer' }}
                    >
                      <ChevronRight size={14} className="chev-rot" data-open={compactedExpanded ? '1' : undefined} style={{ color: C.label3, flexShrink: 0 }} aria-hidden />
                      <span className="truncate" style={{ fontSize: 13, fontWeight: 600, color: C.label2 }}>
                        {t('nav.sidebar.compacted', { n: compactedShown.length })}
                      </span>
                    </button>
                    <Collapse open={compactedExpanded} id="compacted-panel">
                      <div className="flex flex-col" style={{ gap: 2 }}>
                        {compactedShown.slice(0, compactedLimit).map((c) => (
                          <CompactedRow key={c.id} item={c} />
                        ))}
                        {compactedShown.length > compactedLimit && (
                          <button
                            type="button"
                            className="press hit-44 text-left"
                            onClick={() => setCompactedLimit((n) => n + COMPACTED_PAGE)}
                            style={{ height: narrow ? 44 : 32, padding: '0 10px', border: 'none', background: 'transparent', color: C.tint, fontSize: 13, cursor: 'pointer' }}
                          >
                            {t('nav.sidebar.compactedMore', { n: compactedShown.length - compactedLimit })}
                          </button>
                        )}
                      </div>
                    </Collapse>
                  </>
                )}
              </div>
            </Collapse>
          </section>
        )}
      </div>
      </div>

      {/* 프로젝트 패널을 여는 자리. 모바일 전체 화면은 하단 탭 막대에 프로젝트가 있으므로 생략. */}
      {!fullScreen && (
      <div className="flex items-center" style={{ flexShrink: 0, gap: 8, paddingTop: 10, borderTop: `0.5px solid ${C.sep}` }}>
        <button
          type="button"
          aria-label={t('nav.topbar.brain')}
          title={t('nav.topbar.brainTitle')}
          onClick={() => {
            leaveDrawer()
            if (!narrow && s.brainOpen) actions.closeBrain()
            else actions.openBrain()
          }}
          className="brain-orb press icon-ghost hit-44 inline-flex min-w-0 items-center"
          style={{
            gap: 10,
            height: 40,
            padding: '0 14px 0 6px',
            borderRadius: R.full,
            fontSize: 14,
            fontWeight: 500,
            color: C.label,
            background: !narrow && s.brainOpen ? C.tintSoft : undefined,
          }}
        >
          <FolderGit2 size={20} aria-hidden style={{ flexShrink: 0, marginLeft: 6, color: !narrow && s.brainOpen ? C.tint : C.label2 }} />
          <span className="truncate">{t('nav.topbar.brain')}</span>
        </button>
        <span style={{ flex: 1 }} />
        <ServerSwitchButton size={36} iconSize={19} />
        <IconButton
          type="button"
          label={t('nav.topbar.help')}
          title={t('nav.topbar.help')}
          onClick={() => { leaveDrawer(); actions.openShortcuts('guide') }}
          className="hit-44 press icon-ghost"
          size={36}
          color={C.label2}
          lift={false}
        >
          <CircleHelp size={19} />
        </IconButton>
        <IconButton
          type="button"
          label={t('nav.topbar.settings')}
          title={t('nav.topbar.settings')}
          onClick={() => { leaveDrawer(); actions.openSettings() }}
          className="hit-44 press icon-ghost"
          size={36}
          color={C.label2}
          lift={false}
        >
          <Settings size={19} />
        </IconButton>
      </div>
      )}
      </div>
      )}
    </aside>
  )
}
