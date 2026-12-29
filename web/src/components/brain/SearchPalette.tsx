// 검색 팝업. 지난 대화와 세션 제목, 도구·명령 실행 결과를 세션 묶음으로 보여 준다.
//   데스크톱: 좌우 2단(좌측 검색 결과/최근 세션 + 우측 대화 미리보기). 결과 클릭=미리보기, 더블클릭/Enter/열기 버튼=세션 진입.
//   모바일: 전체 화면 단일 목록 + 정리된 세션 고정 헤더 상세 뷰 + 역방향 줌 모핑 닫기.
//   세션 목록 머리의 검색 아이콘과 Cmd/Ctrl+K로 연다. 닫아도 직전 검색 상태를 유지한다.
import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent as ReactKey, type RefObject } from 'react'
import { ChevronDown, ChevronRight, Clock, RotateCcw, Search, SearchX, SlidersHorizontal, Terminal, X } from 'lucide-react'
import { C, R, Z } from '../../design/tokens'
import { relTime } from '../../lib/format'
import { useT } from '../../lib/i18n'
import { startOfLocalDay, type SearchHit, type SearchRoleFilter, type SearchStatusFilter } from '../../lib/brain'
import { swallowEnter } from '../../lib/questionnaire'
import { groupSearchHits, hitKey, hitOptionId, openBlockReason, recentRooms, stepActive, uniqueProjectFolders } from '../../lib/searchPalette'
import { actions, useStore } from '../../lib/store'
import { executionId, findRoom } from '../../lib/workspaceRooms'
import { closeWithZoom } from '../../lib/zoomTransition'
import type { SessionListItem, WorkspaceRoom } from '../../lib/types'
import { IconButton, ModalCard, ModalShell, SegmentedControl, Skeleton, Spinner } from '../ui'
import { useModalFrame } from '../ui/useModalFrame'
import { DeletedSessionView } from './DeletedSessionView'
import { PanelFailed, PanelState } from './Bits'
import { SearchHits } from './SearchHits'
import { projName } from './helpers'

type Sort = 'relevance' | 'recent' | 'oldest'
type Period = 'all' | 'today' | 'd7' | 'd30'

const DAY = 86_400_000

// 이 화면이 고른 기간 이름. 시각으로 되돌리면 날짜가 바뀐 뒤 메뉴만 전체로 바뀐다.
let chosenPeriod: Period = 'all'

const SORTS: { value: Sort; key: string }[] = [
  { value: 'relevance', key: 'brain.search.sort.relevance' },
  { value: 'recent', key: 'brain.search.sort.recent' },
  { value: 'oldest', key: 'brain.search.sort.oldest' },
]

const PERIODS: { value: Period; key: string }[] = [
  { value: 'all', key: 'brain.search.period.all' },
  { value: 'today', key: 'brain.search.period.today' },
  { value: 'd7', key: 'brain.search.period.d7' },
  { value: 'd30', key: 'brain.search.period.d30' },
]

const ROLES: { value: SearchRoleFilter; key: string }[] = [
  { value: 'all', key: 'brain.search.role.all' },
  { value: 'user', key: 'brain.search.role.user' },
  { value: 'assistant', key: 'brain.search.role.assistant' },
  { value: 'tool', key: 'brain.search.role.tool' },
]

const STATUSES: { value: SearchStatusFilter; key: string }[] = [
  { value: 'all', key: 'brain.search.status.all' },
  { value: 'active', key: 'brain.search.status.active' },
  { value: 'archived', key: 'brain.search.status.archived' },
  { value: 'deleted', key: 'brain.search.status.deleted' },
]

function rangeFor(period: Period): { fromTs: string; toTs: string } {
  const now = Date.now()
  if (period === 'today') return { fromTs: String(startOfLocalDay(now)), toTs: '' }
  if (period === 'd7') return { fromTs: String(now - 7 * DAY), toTs: '' }
  if (period === 'd30') return { fromTs: String(now - 30 * DAY), toTs: '' }
  return { fromTs: '', toTs: '' }
}

function applyPeriod(period: Period) {
  chosenPeriod = period
  const range = rangeFor(period)
  actions.setSearchFilters({ fromTs: range.fromTs, toTs: range.toTs })
}

/** 최근 세션을 우측 미리보기 뷰어가 읽을 수 있는 SearchHit 모양으로 변환한다. */
function roomAsPreviewHit(room: WorkspaceRoom, sessions: readonly SessionListItem[]): SearchHit | null {
  const exec = executionId(room)
  if (!exec) return null
  const sess = room.sourceSessionId ? sessions.find((x) => x.id === room.sourceSessionId) : undefined
  return {
    id: 0,
    sessionId: exec,
    seq: 0,
    part: 0,
    role: 'user',
    ts: room.lastInputAt ?? room.lastActivityAt ?? 0,
    snippet: '',
    session: {
      displayName: room.title || null,
      cwd: room.cwd ?? sess?.cwd ?? null,
      model: sess?.observedModel || sess?.model || null,
      createdAt: sess?.createdAt ?? null,
    },
    archived: !!room.archivedAt,
  }
}

const LISTBOX_ID = 'search-palette-list'
const recentOptionId = (roomId: string) => `search-opt-recent-${roomId}`

export function SearchPalette() {
  const open = useStore().searchOpen
  return open ? <PaletteWindow /> : null
}

function PaletteWindow() {
  const narrow = useStore().isNarrow
  const inputRef = useRef<HTMLInputElement>(null)
  return (
    <ModalShell onClose={actions.closeSearch} zIndex={Z.root.search} initialFocusRef={inputRef}>
      <ModalCard
        variant="palette"
        maxWidth={960}
        data-window="search"
        style={narrow ? undefined : { height: 'min(680px, 84vh)' }}
      >
        <PaletteBody inputRef={inputRef} />
      </ModalCard>
    </ModalShell>
  )
}

function PaletteBody({ inputRef }: { inputRef: RefObject<HTMLInputElement | null> }) {
  const s = useStore()
  const t = useT()
  const { titleId, boxRef, skipGhost } = useModalFrame()
  const narrow = s.isNarrow
  const splitDesktop = !narrow
  const { query, sort, includeTools, role, projectCwd, statusFilter, results, hasMore, loadingMore, status } = s.kSearch
  const [period, setPeriod] = useState<Period>(chosenPeriod)
  const [filterOpen, setFilterOpen] = useState(false)
  const [visibleNonce, setVisibleNonce] = useState(-1)
  const [active, setActive] = useState(0)
  const listId = useId()
  // 모바일에서 정리된 세션 결과를 누르면 목록 대신 고정 헤더 읽기 전용 화면으로 전환한다.
  const [deletedHit, setDeletedHit] = useState<SearchHit | null>(null)
  const [prevNonce, setPrevNonce] = useState(s.kSearchNonce)
  if (prevNonce !== s.kSearchNonce) {
    setPrevNonce(s.kSearchNonce)
    setDeletedHit(null)
  }

  // 모바일 정리된 세션 상세 화면에서 Esc를 누르면 창 전체를 닫지 않고 먼저 결과 목록으로 돌아간다.
  useEffect(() => {
    if (!deletedHit) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.preventDefault()
      e.stopPropagation()
      setDeletedHit(null)
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [deletedHit])

  // 닫기: 모바일에서는 기존 버튼 줌 모핑을 유지한다.
  function closePalette() {
    if (narrow) closeWithZoom(boxRef.current, '[data-search-open]', actions.closeSearch, skipGhost)
    else actions.closeSearch()
  }

  // 모바일 상세에서 돌아오면 입력칸에 초점 복원. 처음 열 때 기존 검색어가 있으면 전체 선택해 바로 덮어쓰거나 이어 볼 수 있게 한다.
  const sawDeleted = useRef(false)
  const deletedRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (deletedHit) {
      sawDeleted.current = true
      deletedRef.current?.querySelector<HTMLElement>('[data-viewer-back]')?.focus()
    } else if (sawDeleted.current) {
      inputRef.current?.focus()
    }
  }, [deletedHit, inputRef])

  useEffect(() => {
    if (query.trim()) inputRef.current?.select()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // 열릴 때 기억한 기간으로 시작 시각을 다시 맞춘다(검색어가 없으면 필터 값만 갱신).
  useEffect(() => {
    if (chosenPeriod !== 'all') applyPeriod(chosenPeriod)
  }, [])

  // 빠른 검색은 뼈대를 그리지 않는다. 180ms보다 짧으면 깜빡임만 남기 때문이다.
  useEffect(() => {
    if (status !== 'loading') return
    const nonce = s.kSearchNonce
    const timer = setTimeout(() => setVisibleNonce(nonce), 180)
    return () => clearTimeout(timer)
  }, [s.kSearchNonce, status])

  const [retrying, setRetrying] = useState(false)
  const [prevStatus, setPrevStatus] = useState(status)
  if (status !== prevStatus) {
    setPrevStatus(status)
    if (status === 'ok' || status === 'empty' || status === 'error' || query.trim() === '') setRetrying(false)
  }
  const showSkeleton = query.trim() !== '' && (retrying || (status === 'loading' && visibleNonce === s.kSearchNonce))

  const { groups, flat } = useMemo(() => groupSearchHits(results), [results])
  const showRecent = query.trim() === ''
  const recent = useMemo(() => (showRecent ? recentRooms(s.rooms) : []), [showRecent, s.rooms])
  const projectFolders = useMemo(() => uniqueProjectFolders(s.rooms), [s.rooms])
  const count = showRecent ? recent.length : status === 'ok' ? flat.length : 0
  const activeIdx = count ? Math.min(active, count - 1) : -1
  const activeHit = !showRecent && status === 'ok' && activeIdx >= 0 ? flat[activeIdx] : null
  const activeRoom = showRecent && activeIdx >= 0 ? recent[activeIdx] : null
  const activeKey = activeHit ? hitKey(activeHit) : undefined
  const activeDomId = activeIdx < 0 ? undefined : showRecent ? recentOptionId(recent[activeIdx].id) : hitOptionId(activeKey!)

  // 직전 선택 결과(복귀 시) 복원 또는 새 검색 시 첫 행 선택.
  const focusToken = `${s.kSearchNonce}|${showRecent ? 'r' : 's'}|${status}|${s.searchFocusHitKey ?? ''}`
  const [prevFocusToken, setPrevFocusToken] = useState('')
  if (prevFocusToken !== focusToken) {
    setPrevFocusToken(focusToken)
    if (!showRecent && status === 'ok' && s.searchFocusHitKey) {
      const idx = flat.findIndex((h) => hitKey(h) === s.searchFocusHitKey)
      if (idx >= 0) {
        setActive(idx)
        // 모바일에서 복귀 띠로 정리된 세션에 온 경우 바로 상세로 열어 준다.
        if (narrow && flat[idx].deleted) setDeletedHit(flat[idx])
      } else {
        setActive(0)
      }
    } else {
      setActive(0)
    }
  }

  useEffect(() => {
    if (activeDomId) document.getElementById(activeDomId)?.scrollIntoView({ block: 'nearest' })
  }, [activeDomId])

  // 데스크톱 2단 우측 미리보기 대상. 키보드 이동 시 120ms 디바운스, 클릭 시 즉시 반영.
  const desiredPreview = useMemo(() => {
    if (!splitDesktop) return null
    if (activeHit) return { kind: 'hit' as const, key: hitKey(activeHit), hit: activeHit, room: findRoom(s.rooms, activeHit.sessionId) }
    if (activeRoom) {
      const h = roomAsPreviewHit(activeRoom, s.sessions)
      return h ? { kind: 'room' as const, key: `recent:${activeRoom.id}`, hit: h, room: activeRoom } : null
    }
    return null
  }, [splitDesktop, activeHit, activeRoom, s.rooms, s.sessions])

  const [debouncedPreview, setDebouncedPreview] = useState(desiredPreview)
  const immediatePreviewRef = useRef(false)
  useEffect(() => {
    if (!desiredPreview) return
    const delay = immediatePreviewRef.current ? 0 : 120
    immediatePreviewRef.current = false
    const timer = setTimeout(() => setDebouncedPreview(desiredPreview), delay)
    return () => clearTimeout(timer)
  }, [desiredPreview])
  const preview = desiredPreview ? (debouncedPreview?.key === desiredPreview.key ? desiredPreview : (debouncedPreview ?? desiredPreview)) : null

  function openHit(hit: SearchHit) {
    if (hit.deleted) {
      if (narrow) setDeletedHit(hit)
      else {
        const idx = flat.findIndex((h) => hitKey(h) === hitKey(hit))
        if (idx >= 0) {
          immediatePreviewRef.current = true
          setActive(idx)
        }
      }
      return
    }
    actions.openSessionAt(hit.sessionId, hit.seq, hit)
  }

  function selectHit(hit: SearchHit) {
    const k = hitKey(hit)
    actions.setSearchFocusHit(k)
    if (narrow) {
      openHit(hit)
      return
    }
    const idx = flat.findIndex((h) => hitKey(h) === k)
    if (idx >= 0) {
      // 이미 선택된 살아있는 결과를 다시 클릭하면 바로 세션으로 진입한다.
      if (idx === activeIdx && !hit.deleted) {
        openHit(hit)
        return
      }
      immediatePreviewRef.current = true
      setActive(idx)
    }
  }

  function openRoom(room: WorkspaceRoom) {
    const blocked = openBlockReason(room)
    if (blocked) {
      actions.showNotice({ title: t(blocked === 'corrupted' ? 'brain.search.openCorrupted' : 'brain.search.openMissing') })
      return
    }
    actions.closeSearch()
    actions.selectSession(room.id)
  }

  function selectRoom(room: WorkspaceRoom, index: number) {
    if (narrow) {
      openRoom(room)
      return
    }
    if (index === activeIdx) {
      openRoom(room)
      return
    }
    immediatePreviewRef.current = true
    setActive(index)
  }

  function onKeyDown(e: ReactKey<HTMLInputElement>) {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      setActive(stepActive(activeIdx, e.key === 'ArrowDown' ? 1 : -1, count))
    } else if (swallowEnter({ key: e.key, isComposing: e.nativeEvent.isComposing, keyCode: e.keyCode }) && activeIdx >= 0) {
      e.preventDefault()
      if (showRecent) openRoom(recent[activeIdx])
      else openHit(flat[activeIdx])
    }
  }

  function onPeriod(next: Period) {
    setPeriod(next)
    applyPeriod(next)
  }

  function onResetAllFilters() {
    chosenPeriod = 'all'
    setPeriod('all')
    actions.resetSearchFilters()
  }

  const activeFilterCount =
    (sort !== 'relevance' ? 1 : 0) +
    (period !== 'all' ? 1 : 0) +
    (includeTools ? 1 : 0) +
    (role !== 'all' ? 1 : 0) +
    (projectCwd ? 1 : 0) +
    (statusFilter !== 'all' ? 1 : 0)

  const selectStyle = {
    height: narrow ? 40 : 30,
    padding: '0 26px 0 10px',
    border: 'none',
    borderRadius: R.full,
    background: C.fill,
    color: C.label,
    fontSize: 12.5,
    fontWeight: 500,
    appearance: 'none' as const,
    maxWidth: narrow ? '100%' : 190,
  }

  const summary = status === 'ok' && !showRecent ? (
    <span className="tabular-nums" style={{ marginLeft: 'auto', fontSize: 12.5, color: C.label3, whiteSpace: 'nowrap' }}>
      {t(hasMore ? 'brain.search.resultsSummaryMore' : 'brain.search.resultsSummary', { count: results.length, sessions: groups.length })}
    </span>
  ) : null

  return (
    <>
      <h2 id={titleId} className="brain-sr">{t('nav.sidebar.searchPast')}</h2>
      {narrow && deletedHit ? (
        <div ref={deletedRef} style={{ display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0, overflow: 'hidden' }}>
          <DeletedSessionView
            hit={deletedHit}
            query={query}
            onBack={() => setDeletedHit(null)}
            onClose={closePalette}
          />
        </div>
      ) : (
        <>
          {/* 상단 고정 검색·필터 헤더 */}
          <div
            style={{
              flexShrink: 0,
              padding: narrow ? 'calc(env(safe-area-inset-top) + 8px) 12px 8px' : '12px 14px 10px',
              borderBottom: `1px solid ${C.sep}`,
            }}
          >
            <div className="flex items-center" style={{ gap: 8 }}>
              <div style={{ position: 'relative', flex: 1, minWidth: 0 }}>
                <Search size={16} style={{ position: 'absolute', left: 13, top: '50%', transform: 'translateY(-50%)', pointerEvents: 'none', color: C.label3 }} />
                <input
                  ref={inputRef}
                  className="brain-input"
                  type="text"
                  role="combobox"
                  aria-expanded={count > 0}
                  aria-controls={count ? (showRecent ? listId : LISTBOX_ID) : undefined}
                  aria-autocomplete="list"
                  aria-activedescendant={activeDomId}
                  aria-label={t('nav.sidebar.searchPast')}
                  value={query}
                  placeholder={t('brain.search.placeholder')}
                  onChange={(e) => actions.runSearch(e.target.value)}
                  onKeyDown={onKeyDown}
                  style={{ width: '100%', height: narrow ? 44 : 40, border: 'none', borderRadius: R.field, background: C.fill, color: C.label, fontSize: 15, padding: '0 40px 0 38px' }}
                />
                {query && (
                  <button
                    type="button"
                    aria-label={t('brain.search.clear')}
                    className="press icon-ghost"
                    onClick={() => { actions.clearSearchQuery(); inputRef.current?.focus() }}
                    style={{ position: 'absolute', right: 2, top: 0, width: narrow ? 40 : 32, height: '100%', border: 'none', background: 'transparent', color: C.label3, cursor: 'pointer', display: 'grid', placeItems: 'center' }}
                  >
                    <X size={15} />
                  </button>
                )}
              </div>
              {/* 데스크톱과 모바일 모두 명시적 닫기(×) 버튼을 둔다. */}
              <IconButton
                type="button"
                data-search-close=""
                label={t('common.close')}
                title={`${t('common.close')} (Esc)`}
                size={narrow ? 36 : 34}
                color={C.label2}
                lift={false}
                className="press icon-ghost hit-44"
                onClick={closePalette}
                style={{ flexShrink: 0 }}
              >
                <X size={narrow ? 20 : 18} />
              </IconButton>
            </div>

            {/* 빠른 필터 줄 */}
            <div className="flex flex-wrap items-center" style={{ gap: 6, marginTop: 8 }}>
              <button
                type="button"
                className="press"
                aria-expanded={filterOpen}
                onClick={() => setFilterOpen((v) => !v)}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 6,
                  height: narrow ? 36 : 30,
                  padding: '0 11px',
                  border: 'none',
                  borderRadius: R.full,
                  background: filterOpen || activeFilterCount > 0 ? C.tintSoft : C.fill,
                  color: filterOpen || activeFilterCount > 0 ? C.tint : C.label,
                  fontSize: 12.5,
                  fontWeight: 500,
                  cursor: 'pointer',
                }}
              >
                <SlidersHorizontal size={13} />
                <span>{t('brain.search.filter')}</span>
                {activeFilterCount > 0 && (
                  <span className="tabular-nums" style={{ fontSize: 11, fontWeight: 600 }}>
                    {activeFilterCount}
                  </span>
                )}
              </button>

              {/* 도구·명령 출력 포함 빠른 토글 */}
              <button
                type="button"
                data-search-include-tools=""
                aria-pressed={includeTools}
                className="press"
                onClick={() => {
                  const next = !includeTools
                  actions.setSearchFilters({
                    includeTools: next,
                    role: !next && role === 'tool' ? 'all' : role,
                  })
                }}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 5,
                  height: narrow ? 36 : 30,
                  padding: '0 11px',
                  border: 'none',
                  borderRadius: R.full,
                  background: includeTools ? C.tintSoft : C.fill,
                  color: includeTools ? C.tint : C.label2,
                  fontSize: 12.5,
                  fontWeight: 500,
                  cursor: 'pointer',
                }}
              >
                <Terminal size={13} />
                <span>{t('brain.search.includeTools')}</span>
              </button>

              {activeFilterCount > 0 && (
                <button
                  type="button"
                  data-search-reset-filters=""
                  className="press"
                  onClick={onResetAllFilters}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 4,
                    height: narrow ? 36 : 30,
                    padding: '0 10px',
                    border: 'none',
                    borderRadius: R.full,
                    background: 'transparent',
                    color: C.label3,
                    fontSize: 12,
                    cursor: 'pointer',
                  }}
                >
                  <RotateCcw size={12} />
                  <span>{t('brain.search.resetFilters')}</span>
                </button>
              )}

              {summary}
            </div>

            {/* 확장 필터 패널 */}
            {filterOpen && (
              <div className="flex flex-wrap items-center" style={{ gap: 8, marginTop: 8 }}>
                <SegmentedControl
                  size="compact"
                  fullWidth={narrow}
                  itemHeight={narrow ? 34 : 28}
                  items={SORTS.map((it) => ({ value: it.value, label: t(it.key) }))}
                  value={sort}
                  onChange={(next) => actions.setSearchSort(next)}
                  style={narrow ? { width: '100%' } : undefined}
                />

                {/* 기간 */}
                <span style={{ position: 'relative', display: 'inline-flex' }}>
                  <select
                    data-search-period=""
                    aria-label={t('brain.search.periodLabel')}
                    value={period}
                    onChange={(e) => onPeriod(e.target.value as Period)}
                    style={selectStyle}
                  >
                    {PERIODS.map((it) => (
                      <option key={it.value} value={it.value}>
                        {t('brain.search.periodLabel')}: {t(it.key)}
                      </option>
                    ))}
                  </select>
                  <ChevronDown size={13} style={{ position: 'absolute', right: 9, top: '50%', transform: 'translateY(-50%)', pointerEvents: 'none', color: C.label3 }} />
                </span>

                {/* 역할 */}
                <span style={{ position: 'relative', display: 'inline-flex' }}>
                  <select
                    data-search-role=""
                    aria-label={t('brain.search.roleLabel')}
                    value={role}
                    onChange={(e) => actions.setSearchFilters({ role: e.target.value as SearchRoleFilter })}
                    style={selectStyle}
                  >
                    {ROLES.map((it) => (
                      <option key={it.value} value={it.value}>
                        {t('brain.search.roleLabel')}: {t(it.key)}
                      </option>
                    ))}
                  </select>
                  <ChevronDown size={13} style={{ position: 'absolute', right: 9, top: '50%', transform: 'translateY(-50%)', pointerEvents: 'none', color: C.label3 }} />
                </span>

                {/* 세션 상태 */}
                <span style={{ position: 'relative', display: 'inline-flex' }}>
                  <select
                    data-search-status=""
                    aria-label={t('brain.search.statusLabel')}
                    value={statusFilter}
                    onChange={(e) => actions.setSearchFilters({ statusFilter: e.target.value as SearchStatusFilter })}
                    style={selectStyle}
                  >
                    {STATUSES.map((it) => (
                      <option key={it.value} value={it.value}>
                        {t('brain.search.statusLabel')}: {t(it.key)}
                      </option>
                    ))}
                  </select>
                  <ChevronDown size={13} style={{ position: 'absolute', right: 9, top: '50%', transform: 'translateY(-50%)', pointerEvents: 'none', color: C.label3 }} />
                </span>

                {/* 프로젝트 폴더 */}
                {projectFolders.length > 0 && (
                  <span style={{ position: 'relative', display: 'inline-flex' }}>
                    <select
                      data-search-project=""
                      aria-label={t('brain.search.projectLabel')}
                      value={projectCwd}
                      onChange={(e) => actions.setSearchFilters({ projectCwd: e.target.value })}
                      style={selectStyle}
                    >
                      <option value="">{t('brain.search.projectAll')}</option>
                      {projectFolders.map((p) => (
                        <option key={p.path} value={p.path}>
                          {p.name}
                        </option>
                      ))}
                    </select>
                    <ChevronDown size={13} style={{ position: 'absolute', right: 9, top: '50%', transform: 'translateY(-50%)', pointerEvents: 'none', color: C.label3 }} />
                  </span>
                )}
              </div>
            )}
          </div>

          {/* 본문 영역: 데스크톱 2단(좌측 목록 + 우측 대화 미리보기), 모바일 단일 목록 */}
          <div style={{ display: 'flex', flex: 1, minHeight: 0, overflow: 'hidden' }}>
            <div
              className="scroll-area"
              aria-busy={status === 'loading'}
              style={{
                flex: splitDesktop ? '0 0 390px' : '1 1 auto',
                minWidth: 0,
                minHeight: 0,
                overflowY: 'auto',
                borderRight: splitDesktop ? `1px solid ${C.sep}` : undefined,
                padding: narrow ? '8px 12px calc(16px + env(safe-area-inset-bottom))' : '10px 12px 16px',
              }}
            >
              {showRecent && (
                <>
                  {/* 최근 검색어 */}
                  {s.recentSearchQueries.length > 0 && (
                    <div style={{ marginBottom: 14 }}>
                      <div className="flex items-center" style={{ padding: '4px 4px 6px' }}>
                        <span style={{ fontSize: 12, fontWeight: 600, color: C.label3 }}>{t('brain.search.recentQueries')}</span>
                        <button
                          type="button"
                          onClick={actions.clearRecentSearchQueries}
                          style={{ marginLeft: 'auto', border: 'none', background: 'transparent', color: C.label3, fontSize: 11.5, cursor: 'pointer', padding: '2px 4px' }}
                        >
                          {t('brain.search.clearRecentQueries')}
                        </button>
                      </div>
                      <div className="flex flex-wrap" style={{ gap: 6 }}>
                        {s.recentSearchQueries.map((rq) => (
                          <span
                            key={rq}
                            style={{
                              display: 'inline-flex',
                              alignItems: 'center',
                              maxWidth: '100%',
                              borderRadius: R.full,
                              background: C.fill,
                              color: C.label,
                              fontSize: 12.5,
                              overflow: 'hidden',
                            }}
                          >
                            <button
                              type="button"
                              className="press truncate"
                              onClick={() => { actions.runSearch(rq); inputRef.current?.focus() }}
                              style={{ display: 'inline-flex', alignItems: 'center', gap: 5, height: 28, padding: '0 6px 0 10px', border: 'none', background: 'transparent', color: C.label, fontSize: 12.5, cursor: 'pointer', maxWidth: 200 }}
                            >
                              <Clock size={12} style={{ color: C.label3, flexShrink: 0 }} />
                              <span className="truncate">{rq}</span>
                            </button>
                            <button
                              type="button"
                              aria-label={t('brain.search.removeRecentQuery', { query: rq })}
                              onClick={() => actions.removeRecentSearchQuery(rq)}
                              style={{ display: 'grid', placeItems: 'center', width: 22, height: 28, paddingRight: 4, border: 'none', background: 'transparent', color: C.label3, cursor: 'pointer' }}
                            >
                              <X size={12} />
                            </button>
                          </span>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* 최근 세션 */}
                  {recent.length > 0 ? (
                    <>
                      <div style={{ padding: '4px 4px 6px', fontSize: 12, fontWeight: 600, color: C.label3 }}>{t('brain.search.recent')}</div>
                      <div id={listId} role="listbox" aria-label={t('brain.search.recent')}>
                        {recent.map((room, i) => (
                          <RecentRow
                            key={room.id}
                            room={room}
                            active={i === activeIdx}
                            onSelect={() => selectRoom(room, i)}
                            onOpen={() => openRoom(room)}
                          />
                        ))}
                      </div>
                    </>
                  ) : (
                    <PanelState Icon={Search} title={t('brain.search.recentEmpty')} />
                  )}
                </>
              )}

              {showSkeleton && (
                <>
                  <span className="brain-sr">{t('brain.search.loading')}</span>
                  {[0, 1].map((g) => (
                    <div key={g} aria-hidden style={{ marginTop: g === 0 ? 8 : 16 }}>
                      <Skeleton width={g === 0 ? 160 : 120} height={14} />
                      <div style={{ background: C.cell, borderRadius: R.card, padding: '4px 12px', marginTop: 6 }}>
                        {[0.92, 0.72].map((w, i) => (
                          <div key={i} style={{ padding: '10px 0' }}>
                            <Skeleton width={`${w * 100}%`} height={13} />
                            <Skeleton width={80} height={11} style={{ marginTop: 6 }} />
                          </div>
                        ))}
                      </div>
                    </div>
                  ))}
                </>
              )}

              {!showRecent && status === 'error' && (
                <PanelFailed title={t('brain.search.errorTitle')} onRetry={() => { setRetrying(true); actions.runSearch(query) }} />
              )}

              {!showRecent && status === 'empty' && (
                <PanelState Icon={SearchX} title={t('brain.search.emptyTitle', { query })} desc={t('brain.search.emptyDesc')} />
              )}

              {!showRecent && status === 'ok' && (
                <>
                  <SearchHits
                    groups={groups}
                    onSelectHit={selectHit}
                    onOpenHit={openHit}
                    activeKey={activeKey}
                    listboxId={LISTBOX_ID}
                    compact={splitDesktop}
                  />
                  {hasMore && (
                    <div style={{ marginTop: 14, paddingBottom: 4 }}>
                      <button
                        type="button"
                        data-search-load-more=""
                        className="press"
                        disabled={loadingMore}
                        aria-busy={loadingMore}
                        onClick={() => void actions.loadMoreSearch()}
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          gap: 6,
                          width: '100%',
                          height: 36,
                          border: 'none',
                          borderRadius: R.field,
                          background: C.fill,
                          color: C.label,
                          fontSize: 13,
                          fontWeight: 500,
                          cursor: loadingMore ? 'default' : 'pointer',
                        }}
                      >
                        {loadingMore && <Spinner size={13} thickness={2} />}
                        <span>{t('brain.search.loadMore')}</span>
                      </button>
                    </div>
                  )}
                </>
              )}
            </div>

            {/* 데스크톱 우측 대화 미리보기 */}
            {splitDesktop && (
              <div
                data-search-preview=""
                style={{
                  flex: 1,
                  minWidth: 0,
                  minHeight: 0,
                  display: 'flex',
                  flexDirection: 'column',
                  overflow: 'hidden',
                  background: C.bg,
                }}
              >
                {preview ? (
                  <DeletedSessionView
                    key={preview.key}
                    hit={preview.hit}
                    query={preview.kind === 'hit' ? query : ''}
                    pageSize={25}
                    compactHeader
                    archived={!!preview.room?.archivedAt || !!preview.hit.archived}
                    onOpenSession={
                      preview.hit.deleted
                        ? undefined
                        : () => {
                            if (preview.kind === 'hit') openHit(preview.hit)
                            else if (preview.room) openRoom(preview.room)
                          }
                    }
                    openLabel={preview.kind === 'room' ? t('brain.search.openSession') : undefined}
                  />
                ) : (
                  <div className="flex flex-1 items-center justify-center" style={{ padding: 24, textAlign: 'center', color: C.label3, fontSize: 13.5 }}>
                    {t(showRecent ? 'brain.search.previewRecentEmpty' : 'brain.search.previewEmpty')}
                  </div>
                )}
              </div>
            )}
          </div>

          {/* 데스크톱 하단 키보드 안내 줄 */}
          {splitDesktop && (
            <div
              className="flex items-center"
              style={{
                flexShrink: 0,
                padding: '6px 14px',
                borderTop: `1px solid ${C.sep}`,
                fontSize: 11.5,
                color: C.label3,
              }}
            >
              <span>{t('brain.search.kbdHint')}</span>
            </div>
          )}
        </>
      )}
    </>
  )
}

function RecentRow({
  room,
  active,
  onSelect,
  onOpen,
}: {
  room: WorkspaceRoom
  active: boolean
  onSelect: () => void
  onOpen: () => void
}) {
  const t = useT()
  const sub = [projName(room.cwd), relTime(room.lastInputAt ?? room.lastActivityAt ?? 0)].filter(Boolean).join(' · ')
  return (
    <button
      type="button"
      id={recentOptionId(room.id)}
      role="option"
      aria-selected={active}
      tabIndex={-1}
      className="press-row key-active"
      onClick={onSelect}
      onDoubleClick={onOpen}
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: 8,
        width: '100%',
        minHeight: 44,
        padding: '8px 10px',
        border: 'none',
        borderRadius: R.field,
        background: active ? C.tintSoft : 'transparent',
        cursor: 'pointer',
        textAlign: 'left',
      }}
    >
      <div style={{ flex: 1, minWidth: 0 }}>
        <div className="truncate" style={{ fontSize: 14, fontWeight: 500, color: C.label }}>{room.title || t('nav.session.untitled')}</div>
        {sub && <div className="truncate" style={{ fontSize: 12, color: C.label3, marginTop: 2 }}>{sub}</div>}
      </div>
      <ChevronRight size={15} style={{ flexShrink: 0, color: active ? C.tint : C.label3 }} />
    </button>
  )
}
