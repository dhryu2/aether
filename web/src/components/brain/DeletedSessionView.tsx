import { createClientErrorReporter } from '../../lib/errors'
// 지운 세션의 대화 글. 세션은 열 수 없으니 검색 색인에 남은 글을 읽기 전용으로 차례대로 보인다.
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { ChevronLeft, SquareTerminal } from 'lucide-react'
import { C, FONT, R } from '../../design/tokens'
import { api } from '../../lib/api'
import { fmtDate } from '../../lib/format'
import { useT } from '../../lib/i18n'
import { hitTerm, type DeletedSessionRow, type SearchHit } from '../../lib/brain'
import { groupDeletedRows } from '../../lib/searchPalette'
import { sessionWorkTitle } from '../../lib/workTitle'
import { Markdown } from '../Markdown'
import { AssistantBubble, UserBubble } from '../stream/Bubbles'
import { captureAnchor, centerOn, createAnchorFixer, termRanges, type PrependAnchor } from '../stream/scrollAnchor'
import { Spinner } from '../ui'
import { SessionBadge } from './SearchHits'
import { projName } from './helpers'

const PAGE = 100

/** 누른 줄: 같은 seq·part → id가 같거나 뒤인 첫 줄 → 마지막 줄. */
function pickAnchor(rows: readonly DeletedSessionRow[], hit: SearchHit): DeletedSessionRow | undefined {
  return rows.find((r) => r.seq === hit.seq && r.part === hit.part) ?? rows.find((r) => r.id >= hit.id) ?? rows[rows.length - 1]
}

/** id로 중복을 걷어 오름차순으로 합친다. */
function mergeRows(...lists: DeletedSessionRow[][]): DeletedSessionRow[] {
  const byId = new Map<number, DeletedSessionRow>()
  for (const list of lists) for (const r of list) byId.set(r.id, r)
  return [...byId.values()].sort((a, b) => a.id - b.id)
}

export function DeletedSessionView({ hit, onBack, backLabel }: { hit: SearchHit; onBack: () => void; backLabel?: string }) {
  const t = useT()
  const [rows, setRows] = useState<DeletedSessionRow[]>([])
  const [moreBefore, setMoreBefore] = useState(false)
  const [moreAfter, setMoreAfter] = useState(false)
  const [busy, setBusy] = useState<'before' | 'after' | null>(null)
  const [moreFailed, setMoreFailed] = useState({ before: false, after: false })
  const [expanded, setExpanded] = useState<Set<number>>(new Set())
  const [status, setStatus] = useState<'loading' | 'ok' | 'error'>('loading')
  const rootRef = useRef<HTMLDivElement>(null)
  const hitRef = useRef<HTMLDivElement>(null)
  const backRef = useRef<HTMLButtonElement>(null)
  const prependRef = useRef<{ anchor: PrependAnchor; scroller: HTMLElement } | null>(null)
  const panelId = useId()
  const term = hitTerm(hit)
  // 화면 인스턴스마다 하나를 만들어 같은 읽기 실패의 반복을 첫 건만 남긴다(렌더 중 ref 접근을 피하려 state 초기값으로 둔다).
  const [failure] = useState(() => createClientErrorReporter({ component: 'search', operation: 'web.deleted_session.read' }))

  useEffect(() => {
    let alive = true
    ;(async () => {
      // 누른 줄을 가운데 두고 앞뒤로 한 쪽씩 읽는다. 줄 id는 seq와 part로 만든 한 축이라 쪽 커서와 같다.
      const [before, after] = await Promise.all([
        api.deletedSessionPage(hit.sessionId, { before: hit.id + 1 }),
        api.deletedSessionPage(hit.sessionId, { after: hit.id }),
      ])
      if (!alive) return
      const got = mergeRows(before.rows, after.rows)
      const at = pickAnchor(got, hit)
      const inGroup = groupDeletedRows(got).find((g) => g.kind === 'tools' && g.rows.some((r) => r.id === at?.id))
      setRows(got)
      setMoreBefore(before.rows.length >= PAGE)
      setMoreAfter(after.rows.length >= PAGE)
      if (inGroup?.kind === 'tools') setExpanded(new Set(inGroup.rows.map((r) => r.id)))
      setStatus('ok')
      failure.reset()
    })().catch(error => {
      failure.report(error, { session_id: hit.sessionId })
      if (alive) setStatus('error')
    })
    return () => {
      alive = false
    }
  }, [hit.sessionId, hit.id, failure])

  // 처음 읽은 뒤 누른 줄의 검색어(없으면 그 줄)를 가운데로 가져온다.
  useEffect(() => {
    if (status !== 'ok') return
    const box = hitRef.current
    const scroller = rootRef.current?.closest<HTMLElement>('.scroll-area')
    if (!box) return
    const range = term && scroller ? termRanges(box, term)[0] : undefined
    const rect = range?.getBoundingClientRect()
    if (range && rect && rect.height > 0 && scroller) centerOn(scroller, rect)
    else box.scrollIntoView({ block: 'center' })
  }, [status]) // eslint-disable-line react-hooks/exhaustive-deps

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

  // 본문의 검색어를 CSS highlight로 칠한다. 접힌 묶음은 그려지지 않으므로 펼침이 바뀔 때도 다시 칠한다.
  useLayoutEffect(() => {
    if (status !== 'ok' || !term || !rootRef.current || !('highlights' in CSS)) return
    CSS.highlights.set('search-term', new Highlight(...termRanges(rootRef.current, term)))
    return () => {
      CSS.highlights.delete('search-term')
    }
  }, [rows, expanded, status, term])

  async function loadMore(dir: 'before' | 'after', button: HTMLButtonElement) {
    const edge = dir === 'before' ? rows[0] : rows[rows.length - 1]
    if (!edge || busy) return
    setBusy(dir)
    setMoreFailed((f) => ({ ...f, [dir]: false }))
    // 누르는 동안 버튼이 비활성이라 초점이 빠진다. 끝나면 버튼으로, 버튼이 사라졌으면 뒤로 버튼으로 돌려준다.
    const refocus = (more: boolean) => requestAnimationFrame(() => (more ? button : backRef.current)?.focus({ preventScroll: true }))
    try {
      const page = (await api.deletedSessionPage(hit.sessionId, dir === 'before' ? { before: edge.id } : { after: edge.id })).rows
      const more = page.length >= PAGE
      if (dir === 'before') {
        const scroller = rootRef.current?.closest<HTMLElement>('.scroll-area')
        if (scroller) prependRef.current = { anchor: captureAnchor(scroller as HTMLDivElement), scroller }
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

  const anchor = pickAnchor(rows, hit)
  const sub = [projName(hit.session.cwd ?? undefined), hit.session.model, hit.session.createdAt ? fmtDate(hit.session.createdAt) : null].filter(Boolean).join(' · ')
  const roleLabel = (row: DeletedSessionRow) => t(row.role === 'user' ? 'brain.role.user' : row.role === 'tool' ? 'brain.role.tool' : 'brain.role.assistant')
  const srLabel = (row: DeletedSessionRow) => <span className="brain-sr">{roleLabel(row)} · {fmtDate(row.ts)}</span>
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
    <div ref={rootRef}>
      <button
        ref={backRef}
        type="button"
        className="press hit-44"
        onClick={onBack}
        style={{ display: 'inline-flex', alignItems: 'center', gap: 4, minHeight: 32, padding: '0 10px 0 4px', border: 'none', borderRadius: R.full, background: 'transparent', color: C.tint, fontSize: 14, cursor: 'pointer' }}
      >
        <ChevronLeft size={18} />
        {backLabel ?? t('brain.search.deletedBack')}
      </button>
      <div className="flex items-baseline" style={{ gap: 8, margin: '12px 0 4px' }}>
        <span className="truncate" style={{ fontSize: 15, fontWeight: 600, color: C.label }}>{sessionWorkTitle(hit.session, t('nav.session.untitled'))}</span>
        <SessionBadge kind="deleted" />
      </div>
      {sub && <div className="truncate" style={{ fontSize: 12.5, color: C.label3, marginBottom: 4 }}>{sub}</div>}
      <div style={{ fontSize: 13, color: C.label2, marginBottom: 12 }}>{t('brain.search.deletedNotice')}</div>

      {status === 'loading' && <div style={{ fontSize: 13, color: C.label3 }}>{t('brain.loading')}</div>}
      {status === 'error' && <div style={{ fontSize: 13, color: C.del }}>{t('brain.search.deletedFailed')}</div>}
      {status === 'ok' && moreBefore && <div style={{ marginBottom: 14 }}>{moreButton('before')}</div>}
      {status === 'ok' && (
        <div className="flex flex-col" style={{ gap: 14 }}>
          {groupDeletedRows(rows).map((g) => {
            if (g.kind === 'talk') {
              const { row } = g
              const isHit = row === anchor
              return (
                <div key={row.id} ref={isHit ? hitRef : undefined} data-seq={row.seq} className={isHit ? 'flex flex-col seg-flash' : 'flex flex-col'}>
                  {srLabel(row)}
                  {row.role === 'user' ? (
                    <UserBubble sessionId={hit.sessionId} text={row.content} />
                  ) : (
                    <AssistantBubble><Markdown size={15.5}>{row.content}</Markdown></AssistantBubble>
                  )}
                </div>
              )
            }
            const open = g.rows.some((r) => expanded.has(r.id))
            const holdsHit = g.rows.some((r) => r === anchor)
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
  )
}
