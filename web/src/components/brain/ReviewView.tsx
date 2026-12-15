// 검토함. 끝난 세션의 변경·실패·할 일을 기록에서 모아 목록과 상세로 보이고, 사람이 "검토 완료"로 처리한다.
//   넓은 화면은 목록 옆에 상세, 폰은 목록과 상세가 번갈아 전체 화면이다(뒤로 가기는 창 껍데기가 그린다).
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKey } from 'react'
import { CircleAlert, Columns2 } from 'lucide-react'
import type { ReviewRow } from '@shared/brain'
import { C, MS, R, alpha } from '../../design/tokens'
import { api } from '../../lib/api'
import { relTime } from '../../lib/format'
import { useT } from '../../lib/i18n'
import { flatReview, groupReview, nextAfterDone, rowSubtitle, stepReview } from '../../lib/review'
import { actions, useStore } from '../../lib/store'
import { openBlockReason } from '../../lib/searchPalette'
import { findRoom } from '../../lib/workspaceRooms'
import { Button, EmptyState, Skeleton } from '../ui'
import { ChamdingMascot } from '../ChamdingMascot'
import { PullRefreshIndicator } from '../shell/PullRefreshIndicator'
import { usePullToRefresh } from '../shell/usePullToRefresh'
import { BACK_PARALLAX_PCT } from '../shell/useEdgeBack'
import { ReviewDetail } from './ReviewDetail'
import { CompareSheet } from './CompareSheet'
import { loadFanoutGroups } from '../../lib/fanoutStart'
import { useBrainChrome } from './useBrainChrome'
import { useReviewDetailBack } from './useReviewDetailBack'

const optionId = (id: string) => `review-opt-${id}`
// previous는 처리 전 위치, saved는 이번 완료가 저장한 위치(되돌릴 때 서버가 아직 그대로인지 확인한다).
type Done = { id: string; previous: number | null; saved: number | null }

/** 모바일 검토 상세 층의 마운트와 열림(2층 슬라이드). 나갈 때는 이동이 끝난 뒤 내린다. */
function useDetailLayer(open: boolean) {
  const [mounted, setMounted] = useState(open)
  const [entered, setEntered] = useState(open)
  if (open && !mounted) setMounted(true)
  useEffect(() => {
    if (open) {
      const id = requestAnimationFrame(() => requestAnimationFrame(() => setEntered(true)))
      return () => cancelAnimationFrame(id)
    }
    const id = window.setTimeout(() => { setMounted(false); setEntered(false) }, MS.nav + 60)
    return () => clearTimeout(id)
  }, [open])
  return { mounted, shown: open && entered }
}

export function ReviewView({ docked = false }: { docked?: boolean } = {}) {
  const s = useStore()
  const t = useT()
  const narrow = s.isNarrow || docked
  const { setBack, registerScroller } = useBrainChrome()
  const [rows, setRows] = useState<ReviewRow[] | null>(null)
  const [loadError, setLoadError] = useState(false)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [detailOpen, setDetailOpen] = useState(false) // 폰에서 상세 화면인지
  const [compareOpen, setCompareOpen] = useState(false)
  const [busyId, setBusyId] = useState<string | null>(null)
  const [skeleton, setSkeleton] = useState(false)
  const [live, setLive] = useState('')
  const lastDone = useRef<Done | null>(null)
  const loadN = useRef(0)

  const load = useCallback(async () => {
    const n = ++loadN.current
    try {
      const r = await api.reviewList()
      if (n !== loadN.current) return
      setRows(r.rows)
      actions.setReviewCount(r.rows.length)
      setLoadError(false)
    } catch {
      if (n === loadN.current) setLoadError(true)
    }
  }, [])

  // 창을 열 때 한 번, 그 뒤로는 세션의 상태·보관이 바뀔 때(presence) 조용히 다시 읽는다.
  useEffect(() => { void load() }, [load])
  const presenceKey = s.sessions.map((x) => `${x.id}:${x.attention ?? ''}:${x.archivedAt ?? 0}`).join('|')
  const firstKey = useRef(true)
  useEffect(() => {
    if (firstKey.current) { firstKey.current = false; return }
    const timer = setTimeout(() => void load(), 800)
    return () => clearTimeout(timer)
  }, [presenceKey, load])

  // 빠른 응답은 뼈대를 그리지 않는다. 180ms보다 짧으면 깜빡임만 남기 때문이다.
  useEffect(() => {
    if (rows !== null) { setSkeleton(false); return }
    const timer = setTimeout(() => setSkeleton(true), 180)
    return () => clearTimeout(timer)
  }, [rows])

  // 넓은 화면에서 목록이 처음 뜨면 선택된 행에 초점을 둔다(E·Z·위아래가 바로 되게). 사람이 이미 다른 곳으로 옮겼으면 건드리지 않는다.
  const focused = useRef(false)
  useEffect(() => {
    if (narrow || focused.current || !rows?.length) return
    // 창 껍데기가 열린 직후 닫기 버튼에 초점을 두므로 그보다 늦게(두 프레임 뒤) 옮긴다.
    let inner = 0
    const outer = requestAnimationFrame(() => { inner = requestAnimationFrame(() => {
      focused.current = true
      const active = document.activeElement
      if (active instanceof HTMLElement && (active.getAttribute('aria-label') === t('common.close') || active === document.body)) {
        document.querySelector<HTMLElement>('[data-review-list]')?.focus()
      }
    }) })
    return () => { cancelAnimationFrame(outer); cancelAnimationFrame(inner) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows, narrow])

  const groups = useMemo(() => groupReview(rows ?? []), [rows])
  const flat = useMemo(() => flatReview(groups), [groups])
  const selected = flat.find((r) => r.id === selectedId) ?? (narrow ? null : flat[0] ?? null)
  const showDetail = !!selected && (!narrow || detailOpen)
  const mobileStack = !docked && s.isNarrow
  const detailLayer = useDetailLayer(mobileStack && showDetail)
  const [closingRow, setClosingRow] = useState<ReviewRow | null>(null)
  if (selected && closingRow?.id !== selected.id) setClosingRow(selected)
  const activeDetailRow = selected ?? closingRow
  const listScrollRef = useRef<HTMLDivElement>(null)
  // 오류·빈 화면·목록 분기마다 스크롤 칸이 새로 그려지므로 콜백 ref로 껍데기에 알린다(머리 유리 전환용).
  const setListScroller = useCallback((el: HTMLDivElement | null) => { listScrollRef.current = el; registerScroller(el) }, [registerScroller])
  const listLayerRef = useRef<HTMLDivElement>(null)
  const detailLayerRef = useRef<HTMLDivElement>(null)
  const dimLayerRef = useRef<HTMLDivElement>(null)
  const onPullRefresh = useCallback(async () => {
    await Promise.all([load(), actions.refreshFileConflicts()])
  }, [load])
  const pull = usePullToRefresh(listScrollRef, onPullRefresh, mobileStack && !showDetail)
  const closeDetail = useCallback(() => setDetailOpen(false), [])
  useReviewDetailBack(mobileStack && detailLayer.mounted && showDetail, detailLayerRef, listLayerRef, dimLayerRef, closeDetail)
  // 폰에서 상세를 보던 행이 목록에서 사라지면(다른 곳에서 처리됨) 목록 화면으로 돌아간다.
  // 같은 id가 되살아나도 상세가 저절로 다시 열리지 않게 상태도 끈다.
  useEffect(() => {
    if (detailOpen && !selected) setDetailOpen(false)
  }, [detailOpen, selected])

  // 폰 상세 화면의 뒤로 가기는 창 껍데기의 뒤로 버튼이 맡는다(시트를 또 띄우지 않는다).
  useEffect(() => {
    if (narrow && showDetail) setBack({ label: t('brain.tabs.review'), onBack: () => setDetailOpen(false) })
    else setBack(null)
    return () => setBack(null)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [narrow, showDetail, s.locale, setBack])

  useEffect(() => {
    if (selected) document.getElementById(optionId(selected.id))?.scrollIntoView({ block: 'nearest' })
  }, [selected?.id]) // eslint-disable-line react-hooks/exhaustive-deps

  function openSession(row: ReviewRow, seq?: number) {
    // 열 수 없는 세션이면 창을 닫지 않고 알림만 받는다(openSessionAt이 알린다).
    if (seq !== undefined && openBlockReason(findRoom(s.rooms, row.id))) return actions.openSessionAt(row.id, seq)
    // 데스크톱 도킹 패널은 세션을 열어도 유지해 대화와 diff를 나란히 보며 확인한다.
    if (s.isNarrow) actions.closeBrain()
    if (seq === undefined) actions.selectSession(row.id)
    else actions.openSessionAt(row.id, seq)
  }

  async function undo(entry: Done) {
    try {
      await api.reviewUndo(entry.id, entry.previous ?? undefined, entry.saved)
      if (lastDone.current?.id === entry.id) lastDone.current = null
      setSelectedId(entry.id)
      setDetailOpen(false)
      setLive(t('brain.review.undone'))
      await load()
    } catch (e) {
      // 409: 다른 기기에서 이미 바꿨다. 목록을 다시 읽어 실제 상태를 보인다.
      if ((e as { status?: number }).status === 409) {
        if (lastDone.current?.id === entry.id) lastDone.current = null
        actions.showError(t('brain.review.undoConflict'))
        void load()
      } else actions.showError(t('brain.review.actionFailed'))
    }
  }

  async function markDone(row: ReviewRow) {
    if (busyId) return
    setBusyId(row.id)
    try {
      const r = await api.reviewDone(row.id, row.lastSeq)
      const entry = { id: row.id, previous: r.previous, saved: r.reviewedSeq }
      lastDone.current = entry
      setSelectedId(nextAfterDone(flat, row.id))
      setDetailOpen(false)
      setRows((prev) => {
        const next = prev && prev.filter((x) => x.id !== row.id)
        if (next) actions.setReviewCount(next.length)
        return next
      })
      void load() // 이 사이에 늦게 도착한 옛 목록 응답이 행을 되살리지 못하게 다시 읽는다
      setLive(t('brain.review.doneNotice'))
      actions.showNotice({ title: t('brain.review.doneNotice'), action: { label: t('brain.review.undo'), onClick: () => void undo(entry) } })
    } catch {
      actions.showError(t('brain.review.actionFailed'))
    } finally {
      setBusyId(null)
    }
  }

  // 목록에 초점이 있을 때만 받는다. 입력칸이나 다른 창 위의 키는 이 자리에 오지 않는다.
  function onKeyDown(e: ReactKey<HTMLDivElement>) {
    if (e.metaKey || e.ctrlKey || e.altKey || e.nativeEvent.isComposing) return
    // 글자는 물리 키(e.code)로 본다. 한글 입력 상태에서는 e.key가 ㄷ·ㅋ로 온다.
    const k = e.code === 'KeyE' ? 'e' : e.code === 'KeyZ' ? 'z' : ''
    if (k && e.repeat) return // 글자 키는 누르고 있어도 한 번만 처리한다
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      setSelectedId(stepReview(flat, selected?.id ?? null, e.key === 'ArrowDown' ? 1 : -1))
    } else if (e.key === 'Enter' && selected) {
      e.preventDefault()
      openSession(selected)
    } else if (k === 'e' && selected) {
      e.preventDefault()
      void markDone(selected)
    } else if (k === 'z' && lastDone.current) {
      e.preventDefault()
      void undo(lastDone.current)
    }
  }

  if (rows === null && loadError) {
    return (
      <div className="relative flex flex-1 min-h-0 flex-col overflow-hidden">
        {mobileStack && <PullRefreshIndicator state={pull} />}
        <div ref={setListScroller} className="scroll-area flex flex-1 flex-col items-center justify-center" style={{ gap: 12, padding: '48px 0', overflowY: 'auto', paddingBottom: mobileStack ? 'var(--mobile-tabbar-h)' : 48 }}>
          <EmptyState icon={<CircleAlert size={28} aria-hidden style={{ color: C.label4 }} />} title={t('brain.review.loadFailed')} padding="0" />
          <Button tone="gray" height={narrow ? 44 : 36} onClick={() => { setLoadError(false); void load() }}>{t('brain.review.retry')}</Button>
        </div>
      </div>
    )
  }
  if (rows !== null && rows.length === 0) {
    return (
      <div className="relative flex flex-1 min-h-0 flex-col overflow-hidden">
        {mobileStack && <PullRefreshIndicator state={pull} />}
        <div ref={setListScroller} className="scroll-area flex flex-1 flex-col items-center justify-center text-center" style={{ gap: 14, padding: '40px 16px', overflowY: 'auto', paddingBottom: mobileStack ? 'var(--mobile-tabbar-h)' : 40 }}>
          <ChamdingMascot state="success" size={64} interactive playOnMount priority={1} />
          <div style={{ fontSize: 16, fontWeight: 600, color: C.label }}>{t('brain.review.emptyTitle')}</div>
          <div style={{ fontSize: 13.5, color: C.label3, maxWidth: 280, lineHeight: 1.5 }}>{t('brain.review.emptyDesc')}</div>
        </div>
      </div>
    )
  }

  const canCompare = (rows?.length ?? 0) >= 2 || loadFanoutGroups().length > 0

  const mobileTabPad = mobileStack ? 'var(--mobile-tabbar-h)' : undefined

  const listPane = (
    <div ref={setListScroller} className="scroll-area" style={narrow ? { flex: 1, minWidth: 0, minHeight: 0, overflowY: 'auto', margin: '0 -12px', paddingBottom: mobileTabPad } : { width: 300, flexShrink: 0, minHeight: 0, overflowY: 'auto', paddingRight: 8 }}>
      {canCompare && (
        <div style={{ padding: '0 12px 8px', display: 'flex', justifyContent: 'flex-end' }}>
          <Button tone="gray" height={32} paddingX={10} fontSize={12.5} onClick={() => setCompareOpen(true)}>
            <span className="inline-flex items-center" style={{ gap: 5 }}>
              <Columns2 size={13} aria-hidden />
              {t('brain.compare.open')}
            </span>
          </Button>
        </div>
      )}
      {rows === null ? (
        skeleton ? (
          <div role="status" aria-label={t('brain.loading')} style={{ display: 'flex', flexDirection: 'column', gap: 10, padding: '8px 4px' }}>
            {[0, 1, 2, 3].map((i) => <Skeleton key={i} width="100%" height={52} radius={R.field} />)}
          </div>
        ) : null
      ) : (
        <div
          role="listbox"
          aria-label={t('brain.review.listLabel')}
          aria-activedescendant={selected ? optionId(selected.id) : undefined}
          tabIndex={0}
          data-review-list=""
          onKeyDown={onKeyDown}
        >
          {([['attention', 'brain.review.groupAttention'], ['changes', 'brain.review.groupChanges']] as const).map(([key, label]) =>
            groups[key].length === 0 ? null : (
              <div key={key} role="group" aria-labelledby={`review-group-${key}`}>
                <div id={`review-group-${key}`} style={{ padding: '12px 12px 4px', fontSize: 12.5, fontWeight: 600, color: C.label3 }}>{t(label)}</div>
                {groups[key].map((row) => (
                  <ReviewRowItem
                    key={row.id}
                    row={row}
                    active={row.id === selected?.id}
                    onPick={() => { setSelectedId(row.id); if (narrow) setDetailOpen(true) }}
                  />
                ))}
              </div>
            ),
          )}
        </div>
      )}
    </div>
  )

  if (mobileStack) {
    return (
      <div
        data-review=""
        data-review-detail-open={showDetail ? '1' : '0'}
        className="relative flex flex-1 min-h-0 overflow-hidden"
        style={{ height: '100%' }}
      >
        <div className="brain-sr" role="status" aria-live="polite">{live}</div>
        <div
          ref={listLayerRef}
          className="nav-layer absolute inset-0 flex flex-col overflow-hidden"
          inert={showDetail ? true : undefined}
          aria-hidden={showDetail ? true : undefined}
          style={{ background: C.bg, transform: detailLayer.shown ? `translateX(-${BACK_PARALLAX_PCT}%)` : 'none' }}
        >
          <PullRefreshIndicator state={pull} />
          {listPane}
          <div
            ref={dimLayerRef}
            className="nav-dim"
            aria-hidden
            style={{ position: 'absolute', inset: 0, zIndex: 3, pointerEvents: 'none', background: alpha.ink(0.14), opacity: detailLayer.shown ? 1 : 0 }}
          />
        </div>
        {detailLayer.mounted && activeDetailRow && (
          <div
            ref={detailLayerRef}
            className="nav-layer absolute inset-0 flex flex-col overflow-hidden"
            inert={detailLayer.shown ? undefined : true}
            aria-hidden={detailLayer.shown ? undefined : true}
            style={{
              background: C.bg,
              paddingBottom: mobileTabPad,
              transform: detailLayer.shown ? 'none' : 'translateX(100%)',
              boxShadow: `-8px 0 24px ${alpha.ink(0.12)}`,
            }}
          >
            <ReviewDetail
              row={activeDetailRow}
              narrow
              busy={busyId === activeDetailRow.id}
              onOpen={(seq) => openSession(activeDetailRow, seq)}
              onDone={() => void markDone(activeDetailRow)}
            />
          </div>
        )}
        {compareOpen && <CompareSheet rows={rows ?? []} onClose={() => setCompareOpen(false)} />}
      </div>
    )
  }

  return (
    <div data-review="" style={{ display: 'flex', flex: 1, minHeight: 0, height: '100%', gap: narrow ? 0 : 20 }}>
      <div className="brain-sr" role="status" aria-live="polite">{live}</div>
      {(!narrow || !showDetail) && listPane}
      {showDetail && selected && (
        <div style={{ flex: 1, minWidth: 0, minHeight: 0, maxWidth: 760, paddingBottom: mobileTabPad }}>
          <ReviewDetail
            row={selected}
            narrow={narrow}
            busy={busyId === selected.id}
            onOpen={(seq) => openSession(selected, seq)}
            onDone={() => void markDone(selected)}
          />
        </div>
      )}
      {compareOpen && <CompareSheet rows={rows ?? []} onClose={() => setCompareOpen(false)} />}
    </div>
  )
}

function ReviewRowItem({ row, active, onPick }: { row: ReviewRow; active: boolean; onPick: () => void }) {
  const t = useT()
  const title = row.title || t('brain.review.untitled')
  const subtitle = rowSubtitle(row, t)
  return (
    <div
      id={optionId(row.id)}
      role="option"
      aria-selected={active}
      data-review-opt=""
      className="press"
      onClick={onPick}
      style={{ minHeight: 56, padding: '9px 12px', borderRadius: R.field, cursor: 'pointer', background: active ? C.fill : 'transparent' }}
    >
      <div style={{ display: 'flex', alignItems: 'baseline', gap: 8 }}>
        <div className="truncate" title={title} style={{ flex: 1, minWidth: 0, fontSize: 15, fontWeight: 600, color: C.label }}>{title}</div>
        <div className="tabular-nums" style={{ flexShrink: 0, fontSize: 12.5, color: C.label3 }}>{relTime(row.lastActivityAt)}</div>
      </div>
      <div style={{ display: 'flex', alignItems: 'center', gap: 5, marginTop: 2, fontSize: 13, color: C.label2 }}>
        {row.failureCount > 0 && <CircleAlert size={13} aria-hidden style={{ flexShrink: 0, color: C.del }} />}
        <span className="truncate tabular-nums" title={subtitle}>{subtitle}</span>
      </div>
    </div>
  )
}
