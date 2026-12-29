import { createClientErrorReporter } from '../../lib/errors'
// 세션 대화 읽기 전용 뷰어.
//   정리된(삭제된) 세션 전체 보기와 데스크톱 2단 검색 팝업의 대화 미리보기에서 함께 쓴다.
//   상단 머리(뒤로·제목·세션 열기·닫기)를 스크롤 밖에 고정해 자동 스크롤로 버튼이 사라지지 않게 한다.
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { ArrowUpRight, ChevronLeft, SquareTerminal, X } from 'lucide-react'
import { C, FONT, R } from '../../design/tokens'
import { api } from '../../lib/api'
import { fmtDate } from '../../lib/format'
import { useT } from '../../lib/i18n'
import { hitTerms, type DeletedSessionRow, type SearchHit } from '../../lib/brain'
import { groupDeletedRows } from '../../lib/searchPalette'
import { sessionWorkTitle } from '../../lib/workTitle'
import { Markdown } from '../Markdown'
import { AssistantBubble, UserBubble } from '../stream/Bubbles'
import { captureAnchor, centerOn, createAnchorFixer, termRanges, type PrependAnchor } from '../stream/scrollAnchor'
import { Button, IconButton, Spinner } from '../ui'
import { SessionBadge } from './SearchHits'
import { projName } from './helpers'

/** 누른 줄: 같은 seq·part → id가 같거나 뒤인 첫 줄 → 마지막 줄. */
function pickAnchor(rows: readonly DeletedSessionRow[], hit: SearchHit): DeletedSessionRow | undefined {
  if (hit.id <= 0) return rows[rows.length - 1]
  return rows.find((r) => r.seq === hit.seq && r.part === hit.part) ?? rows.find((r) => r.id >= hit.id) ?? rows[rows.length - 1]
}

/** id로 중복을 걷어 오름차순으로 합친다. */
function mergeRows(...lists: DeletedSessionRow[][]): DeletedSessionRow[] {
  const byId = new Map<number, DeletedSessionRow>()
  for (const list of lists) for (const r of list) byId.set(r.id, r)
  return [...byId.values()].sort((a, b) => a.id - b.id)
}

export function DeletedSessionView({
  hit,
  query,
  onBack,
  backLabel,
  onClose,
  onOpenSession,
  openLabel,
  pageSize = 100,
  compactHeader = false,
  archived = false,
}: {
  hit: SearchHit
  /** 다중 단어 강조를 위한 원본 검색어. */
  query?: string
  /** 뒤로가기 콜백. 있으면 왼쪽에 뒤로 버튼을 그린다. */
  onBack?: () => void
  backLabel?: string
  /** 창 닫기(×) 콜백. 있으면 오른쪽에 닫기 버튼을 그린다. */
  onClose?: () => void
  /** 살아있는/보관 세션 미리보기에서 실제 세션으로 이동하는 콜백. */
  onOpenSession?: () => void
  openLabel?: string
  /** 한 번에 읽어올 줄 수(2단 미리보기는 25, 전체 보기는 100). */
  pageSize?: number
  /** 2단 미리보기 오른쪽 칸용 콤팩트 헤더 여백. */
  compactHeader?: boolean
  /** 보관 세션 배지 표시 여부. */
  archived?: boolean
}) {
  const t = useT()
  const [rows, setRows] = useState<DeletedSessionRow[]>([])
  const [moreBefore, setMoreBefore] = useState(false)
  const [moreAfter, setMoreAfter] = useState(false)
  const [busy, setBusy] = useState<'before' | 'after' | null>(null)
  const [moreFailed, setMoreFailed] = useState({ before: false, after: false })
  const [expanded, setExpanded] = useState<Set<number>>(new Set())
  const [status, setStatus] = useState<'loading' | 'ok' | 'error'>('loading')
  const scrollRef = useRef<HTMLDivElement>(null)
  const bodyRef = useRef<HTMLDivElement>(null)
  const hitRef = useRef<HTMLDivElement>(null)
  const backRef = useRef<HTMLButtonElement>(null)
  const prependRef = useRef<{ anchor: PrependAnchor; scroller: HTMLElement } | null>(null)
  const panelId = useId()
  const terms = useMemo(() => hitTerms(hit, query), [hit, query])
  // 화면 인스턴스마다 하나를 만들어 같은 읽기 실패의 반복을 첫 건만 남긴다.
  const [failure] = useState(() => createClientErrorReporter({ component: 'search', operation: 'web.deleted_session.read' }))

  const hitSessionId = hit.sessionId
  const hitId = hit.id
  const hitSeq = hit.seq
  const hitPart = hit.part
  const hitKeyStr = `${hitSessionId}:${hitId}:${pageSize}`
  const [prevHitKey, setPrevHitKey] = useState(hitKeyStr)
  if (prevHitKey !== hitKeyStr) {
    setPrevHitKey(hitKeyStr)
    setStatus('loading')
    setRows([])
    setMoreBefore(false)
    setMoreAfter(false)
    setMoreFailed({ before: false, after: false })
    setExpanded(new Set())
  }

  useEffect(() => {
    let alive = true
    ;(async () => {
      if (hitId <= 0) {
        // 제목 일치(대화 좌표 없음)나 최신 대화 미리보기: 끝에서 pageSize줄을 읽는다.
        const latest = await api.deletedSessionPage(hitSessionId, { before: Number.MAX_SAFE_INTEGER - 1, limit: pageSize })
        if (!alive) return
        setRows(latest.rows)
        setMoreBefore(latest.rows.length >= pageSize)
        setMoreAfter(false)
        setStatus('ok')
        failure.reset()
        return
      }
      // 누른 줄을 가운데 두고 앞뒤로 한 쪽씩 읽는다. 줄 id는 seq와 part로 만든 한 축이라 쪽 커서와 같다.
      const [before, after] = await Promise.all([
        api.deletedSessionPage(hitSessionId, { before: hitId + 1, limit: pageSize }),
        api.deletedSessionPage(hitSessionId, { after: hitId, limit: pageSize }),
      ])
      if (!alive) return
      const got = mergeRows(before.rows, after.rows)
      const at = got.find((r) => r.seq === hitSeq && r.part === hitPart) ?? got.find((r) => r.id >= hitId) ?? got[got.length - 1]
      const inGroup = groupDeletedRows(got).find((g) => g.kind === 'tools' && g.rows.some((r) => r.id === at?.id))
      setRows(got)
      setMoreBefore(before.rows.length >= pageSize)
      setMoreAfter(after.rows.length >= pageSize)
      if (inGroup?.kind === 'tools') setExpanded(new Set(inGroup.rows.map((r) => r.id)))
      setStatus('ok')
      failure.reset()
    })().catch((error) => {
      failure.report(error, { session_id: hitSessionId })
      if (alive) setStatus('error')
    })
    return () => {
      alive = false
    }
  }, [hitSessionId, hitId, hitSeq, hitPart, pageSize, failure])

  // 처음 읽은 뒤 누른 줄의 검색어(없으면 그 줄)를 본문 스크롤 영역 가운데로 가져온다.
  useEffect(() => {
    if (status !== 'ok') return
    const scroller = scrollRef.current
    if (!scroller) return
    if (hit.id <= 0) {
      scroller.scrollTop = scroller.scrollHeight
      return
    }
    const box = hitRef.current
    if (!box) return
    let range: Range | undefined
    for (const term of terms) {
      const found = termRanges(box, term)[0]
      if (found) {
        range = found
        break
      }
    }
    const rect = range?.getBoundingClientRect()
    if (range && rect && rect.height > 0) centerOn(scroller, rect)
    else box.scrollIntoView({ block: 'center' })
  }, [status, hit.sessionId, hit.id]) // eslint-disable-line react-hooks/exhaustive-deps

  // 앞쪽 줄을 붙인 뒤에도 보던 글이 그 자리에 있게 맞춘다.
  useLayoutEffect(() => {
    const pending = prependRef.current
    if (!pending) return
    prependRef.current = null
    const { anchor, scroller } = pending
    const fix = createAnchorFixer(anchor.top)
    const delta = anchor.node?.isConnected
      ? fix({ nodeTop: anchor.node.getBoundingClientRect().top, boxTop: scroller.getBoundingClientRect().top, scrollTop: scroller.scrollTop })
      : null
    scroller.scrollTop += delta ?? scroller.scrollHeight - anchor.height
  }, [rows])

  // 본문의 모든 일치 검색어를 CSS highlight로 칠한다. 접힌 묶음은 그려지지 않으므로 펼침이 바뀔 때도 다시 칠한다.
  useLayoutEffect(() => {
    if (status !== 'ok' || terms.length === 0 || !bodyRef.current || !('highlights' in CSS)) return
    const ranges: Range[] = []
    for (const term of terms) {
      for (const r of termRanges(bodyRef.current, term)) ranges.push(r)
    }
    if (ranges.length === 0) return
    CSS.highlights.set('search-term', new Highlight(...ranges))
    return () => {
      CSS.highlights.delete('search-term')
    }
  }, [rows, expanded, status, terms])

  async function loadMore(dir: 'before' | 'after', button: HTMLButtonElement) {
    const edge = dir === 'before' ? rows[0] : rows[rows.length - 1]
    if (!edge || busy) return
    setBusy(dir)
    setMoreFailed((f) => ({ ...f, [dir]: false }))
    const refocus = (more: boolean) => requestAnimationFrame(() => (more ? button : backRef.current)?.focus({ preventScroll: true }))
    try {
      const page = (
        await api.deletedSessionPage(
          hit.sessionId,
          dir === 'before' ? { before: edge.id, limit: pageSize } : { after: edge.id, limit: pageSize },
        )
      ).rows
      const more = page.length >= pageSize
      if (dir === 'before') {
        const scroller = scrollRef.current
        if (scroller) prependRef.current = { anchor: captureAnchor(scroller), scroller }
        setMoreBefore(more)
      } else setMoreAfter(more)
      setRows((prev) => mergeRows(prev, page))
      refocus(more)
      failure.reset()
    } catch (error) {
      failure.report(error, { session_id: hit.sessionId })
      setMoreFailed((f) => ({ ...f, [dir]: true }))
      refocus(true)
    } finally {
      setBusy(null)
    }
  }

  const anchor = hit.id > 0 ? pickAnchor(rows, hit) : undefined
  const sub = [projName(hit.session.cwd ?? undefined), hit.session.model, hit.session.createdAt ? fmtDate(hit.session.createdAt) : null].filter(Boolean).join(' · ')
  const roleLabel = (row: DeletedSessionRow) => t(row.role === 'user' ? 'brain.role.user' : row.role === 'tool' ? 'brain.role.tool' : 'brain.role.assistant')
  const srLabel = (row: DeletedSessionRow) => <span className="brain-sr">{roleLabel(row)} · {fmtDate(row.ts)}</span>
  const isArchived = !hit.deleted && (archived || !!hit.archived)
  const moreButton = (dir: 'before' | 'after') => (
    <>
      {moreFailed[dir] && <div role="alert" style={{ fontSize: 13, color: C.del, textAlign: 'center', marginBottom: 6 }}>{t('brain.search.deletedFailed')}</div>}
      <button
        type="button"
        className="press hit-44"
        disabled={busy !== null}
        aria-busy={busy === dir}
        onClick={(e) => void loadMore(dir, e.currentTarget)}
        style={{ display: 'flex', alignItems: 'center', gap: 6, margin: '0 auto', minHeight: 32, padding: '0 16px', border: 'none', borderRadius: R.full, background: C.fill, color: C.label, fontSize: 13, cursor: busy ? 'default' : 'pointer' }}
      >
        {busy === dir && <Spinner size={13} thickness={2} />}
        {t(moreFailed[dir] ? 'project.retry' : dir === 'before' ? 'brain.search.deletedMoreBefore' : 'brain.search.deletedMore')}
      </button>
    </>
  )

  return (
    <div style={{ display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0, overflow: 'hidden' }}>
      {/* 상단 고정 헤더 — 본문이 자동 스크롤되어도 뒤로·제목·세션 열기·닫기 버튼이 항상 보인다. */}
      <div
        data-session-viewer-head=""
        style={{
          flexShrink: 0,
          padding: compactHeader
            ? '12px 16px 10px'
            : 'max(12px, calc(env(safe-area-inset-top) + 10px)) 16px 10px',
          borderBottom: `1px solid ${C.sep}`,
          background: C.bg,
        }}
      >
        <div className="flex items-center" style={{ gap: 8 }}>
          {onBack && (
            <button
              ref={backRef}
              type="button"
              data-viewer-back=""
              className="press hit-44"
              onClick={onBack}
              style={{ display: 'inline-flex', alignItems: 'center', gap: 2, minHeight: 32, padding: '0 10px 0 4px', border: 'none', borderRadius: R.full, background: C.fill, color: C.tint, fontSize: 13.5, fontWeight: 500, cursor: 'pointer', flexShrink: 0 }}
            >
              <ChevronLeft size={17} />
              {backLabel ?? t('brain.search.deletedBack')}
            </button>
          )}
          <div style={{ flex: 1, minWidth: 0 }}>
            <div className="flex items-center" style={{ gap: 6, minWidth: 0 }}>
              <span className="truncate" style={{ fontSize: 15, fontWeight: 600, color: C.label }}>
                {sessionWorkTitle(hit.session, t('nav.session.untitled'))}
              </span>
              {hit.deleted && <SessionBadge kind="deleted" />}
              {isArchived && <SessionBadge kind="archived" />}
            </div>
            {sub && <div className="truncate" style={{ fontSize: 12, color: C.label3, marginTop: 2 }}>{sub}</div>}
          </div>
          {onOpenSession && !hit.deleted && (
            <Button
              tone="primary"
              height={32}
              paddingX={12}
              data-viewer-open-session=""
              onClick={onOpenSession}
              style={{ flexShrink: 0, fontSize: 13, gap: 4 }}
            >
              <span>{openLabel ?? t(hit.seq > 0 ? 'brain.search.openAtHit' : 'brain.search.openSession')}</span>
              <ArrowUpRight size={14} aria-hidden />
            </Button>
          )}
          {onClose && (
            <IconButton
              type="button"
              data-viewer-close=""
              label={t('common.close')}
              title={t('common.close')}
              size={32}
              color={C.label2}
              lift={false}
              className="press icon-ghost hit-44"
              onClick={onClose}
              style={{ flexShrink: 0 }}
            >
              <X size={18} />
            </IconButton>
          )}
        </div>
        {hit.deleted && (
          <div style={{ fontSize: 12.5, color: C.label2, marginTop: 8 }}>
            {t('brain.search.deletedNotice')}
          </div>
        )}
      </div>

      {/* 본문 스크롤 영역 */}
      <div
        ref={scrollRef}
        className="scroll-area"
        style={{
          flex: 1,
          minHeight: 0,
          overflowY: 'auto',
          padding: compactHeader
            ? '14px 16px 20px'
            : '16px 20px calc(20px + env(safe-area-inset-bottom))',
        }}
      >
        <div ref={bodyRef}>
          {status === 'loading' && (
            <div className="flex items-center" style={{ gap: 8, fontSize: 13, color: C.label3, padding: '12px 0' }}>
              <Spinner size={14} thickness={2} />
              <span>{t('brain.loading')}</span>
            </div>
          )}
          {status === 'error' && <div style={{ fontSize: 13, color: C.del, padding: '12px 0' }}>{t('brain.search.deletedFailed')}</div>}
          {status === 'ok' && rows.length === 0 && (
            <div style={{ fontSize: 13.5, color: C.label3, textAlign: 'center', padding: '32px 12px' }}>
              {t('brain.search.previewNoContent')}
            </div>
          )}
          {status === 'ok' && moreBefore && <div style={{ marginBottom: 14 }}>{moreButton('before')}</div>}
          {status === 'ok' && rows.length > 0 && (
            <div className="flex flex-col" style={{ gap: 14 }}>
              {groupDeletedRows(rows).map((g) => {
                if (g.kind === 'talk') {
                  const { row } = g
                  const isHit = anchor !== undefined && row === anchor
                  return (
                    <div key={row.id} ref={isHit ? hitRef : undefined} data-seq={row.seq} className={isHit ? 'flex flex-col seg-flash' : 'flex flex-col'}>
                      {srLabel(row)}
                      {row.role === 'user' ? (
                        <UserBubble sessionId={hit.sessionId} text={row.content} />
                      ) : (
                        <AssistantBubble><Markdown size={15}>{row.content}</Markdown></AssistantBubble>
                      )}
                    </div>
                  )
                }
                const open = g.rows.some((r) => expanded.has(r.id))
                const holdsHit = anchor !== undefined && g.rows.some((r) => r === anchor)
                return (
                  <div key={g.key} ref={holdsHit ? hitRef : undefined} data-seq={g.rows[0].seq} className={holdsHit ? 'flex flex-col seg-flash' : 'flex flex-col'} style={{ gap: 8 }}>
                    <button
                      type="button"
                      className="press hit-44 self-start inline-flex items-center"
                      aria-expanded={open}
                      aria-controls={`${panelId}-${g.key}`}
                      onClick={() => setExpanded((prev) => {
                        // 줄 id로 기억해 앞에 줄이 붙어 묶음 key가 바뀌어도 펼침이 남는다.
                        const next = new Set(prev)
                        if (open) g.rows.forEach((r) => next.delete(r.id))
                        else g.rows.forEach((r) => next.add(r.id))
                        return next
                      })}
                      style={{ height: 32, fontSize: 13, color: C.label2, gap: 7, padding: '0 12px', maxWidth: '100%', background: C.fill, borderRadius: R.full, border: 'none', cursor: 'pointer' }}
                    >
                      <SquareTerminal size={14} style={{ flexShrink: 0 }} aria-hidden />
                      <span style={{ flexShrink: 0 }}>{t('stream.toolRun.count', { count: g.rows.length })}</span>
                    </button>
                    {open && (
                      <div id={`${panelId}-${g.key}`} className="flex flex-col" style={{ gap: 8 }}>
                        {g.rows.map((row) => (
                          <div key={row.id}>
                            {srLabel(row)}
                            <div style={{ fontFamily: FONT.mono, fontSize: 13, lineHeight: 1.45, color: C.label, background: C.cell2, borderRadius: R.field, padding: '8px 10px', maxHeight: 240, overflow: 'auto', whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>
                              {row.content}
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )
              })}
            </div>
          )}
          {status === 'ok' && moreAfter && <div style={{ marginTop: 14 }}>{moreButton('after')}</div>}
        </div>
      </div>
    </div>
  )
}
