// 권한 카드용 unified diff(한 컬럼 — 모바일 가독). mutation.hunks에서 렌더. 검토함도 쓴다(fragment면 줄 번호를 비운다).
//   comments와 onAddComment를 주면 줄마다 지적을 달 수 있다(CommentableDiff). 안 주는 승인 카드에서는 읽기만 한다.
//   재설계 4단계: 카드 여백 안에 들어앉은 둥근 판(모서리 12, 화면 바탕색)이다. 카드 폭 끝까지 가로지르는 띠가 아니다.
import { Fragment, useEffect, useRef, useState } from 'react'
import { MessageSquare } from 'lucide-react'
import type { MutationPreview } from '../lib/types'
import type { DiffComment, DiffLine } from '../lib/diffComments'
import { sameLine } from '../lib/diffComments'
import { useT } from '../lib/i18n'
import { useStoreSelector } from '../lib/store'
import { C } from '../design/tokens'
import { Button } from './ui'

// 줄 종류별 색 — 배경/글자/줄번호(거터) 세 자리. 값은 전부 공통 토큰에서 가져온다.
//   bar = 줄 왼쪽 끝에 세우는 색 막대. 변경 없는 줄에는 세우지 않는다(없음 = 아무 일도 안 일어난 줄).
//   numberBg = 줄 번호 칸의 바탕. 변경된 줄에서는 비워 둔다 — 칠하면 그 줄을 가로지르는 색 띠가 왼쪽에서 끊긴다.
const ADD = { bg: C.okSoft, text: C.ok, gutter: C.label2, bar: C.ok, numberBg: undefined }
const DEL = { bg: C.delSoft, text: C.del, gutter: C.label2, bar: C.del, numberBg: undefined }
const CTX = { bg: undefined, text: C.label2, gutter: C.label3, bar: undefined, numberBg: undefined }

/** 둥근 판 — 안내 한 줄과 diff 본문이 같은 모양을 쓴다. */
const PANEL = { borderRadius: 12, overflow: 'hidden' } as const

function Label({ children, tone = 'muted' }: { children: React.ReactNode; tone?: 'muted' | 'warn' }) {
  return (
    <div
      className={tone === 'warn' ? 'font-mono' : 'font-mono diff-surface'}
      style={{
        ...PANEL,
        fontSize: 12,
        color: tone === 'warn' ? C.attn : C.label3,
        background: tone === 'warn' ? C.attnSoft : undefined,
        padding: '10px 14px',
      }}
    >
      {children}
    </div>
  )
}

type Row = { type: DiffLine['side']; n: number | null; text: string }

type CommentProps = {
  /** 이 diff가 가리키는 파일과 조각. 지적에 그대로 적힌다. */
  at?: Pick<DiffLine, 'path' | 'part'>
  comments?: readonly DiffComment[]
  /** 줄 하나의 지적을 저장한다. 빈 글이면 지운다. */
  onAddComment?: (line: DiffLine, text: string) => void
  onRemoveComment?: (id: number) => void
}

export function UnifiedDiff({ m, at, comments, onAddComment, onRemoveComment }: { m: MutationPreview } & CommentProps) {
  const t = useT()
  const narrow = useStoreSelector((s) => s.isNarrow)
  const listRef = useRef<HTMLDivElement>(null)
  const [cursor, setCursor] = useState(0) // 키보드로 고른 줄. diff마다 탭 한 번에 들어오고 위아래 화살표로 옮긴다
  const [editing, setEditing] = useState<DiffLine | null>(null)
  const [draft, setDraft] = useState('')
  // 쓰던 글은 취소를 눌러야만 버린다. 다른 줄로 옮기거나 접으면 지적으로 저장한다.
  const pending = useRef<(() => void) | null>(null)
  useEffect(() => {
    pending.current = editing && draft.trim() && onAddComment ? () => onAddComment(editing, draft) : null
  })
  useEffect(() => () => pending.current?.(), [])
  if (m.redacted) return <Label tone="warn">{t('stream.diff.secretHidden')}</Label>
  if (m.binary) return <Label>{t('stream.diff.binary')}</Label>
  if (m.truncated) return <Label tone="warn">{t('stream.diff.truncated')}</Label>
  if (!m.hunks || m.hunks.length === 0) return <Label>{t('stream.diff.noPreview')}</Label>

  const rows: Row[] = []
  for (const h of m.hunks) {
    let oldLine = h.oldStart
    let newLine = h.newStart
    for (const raw of h.lines) {
      const c = raw[0]
      const text = raw.slice(1)
      if (c === '+') {
        rows.push({ type: 'add', n: m.fragment ? null : newLine++, text })
      } else if (c === '-') {
        rows.push({ type: 'del', n: m.fragment ? null : oldLine++, text })
      } else {
        rows.push({ type: 'ctx', n: m.fragment ? null : newLine, text })
        oldLine++
        newLine++
      }
    }
  }

  const commentable = !!at && !!onAddComment
  const lineOf = (i: number): DiffLine => ({ ...at!, side: rows[i].type, line: rows[i].n, row: i, code: rows[i].text })
  const commentAt = (i: number) => (commentable ? comments?.find((c) => sameLine(c, lineOf(i))) : undefined)
  const nameOf = (l: DiffLine) => (l.line === null ? t('stream.diffComment.thisLine') : t(l.side === 'del' ? 'stream.diffComment.lineDeleted' : 'stream.diffComment.line', { n: l.line }))
  const open = (line: DiffLine) => {
    if (editing && sameLine(editing, line)) return
    pending.current?.()
    setEditing(line)
    setDraft(comments?.find((c) => sameLine(c, line))?.text ?? '')
  }
  const focusRow = (i: number) => {
    setCursor(i)
    listRef.current?.querySelector<HTMLElement>(`[data-row="${i}"]`)?.focus()
  }
  const close = () => {
    if (!editing) return
    const i = rows.findIndex((_, k) => sameLine(editing, lineOf(k)))
    setEditing(null)
    setDraft('')
    if (i >= 0) focusRow(i)
  }
  const save = () => {
    if (editing) onAddComment?.(editing, draft)
    close()
  }
  const rowAt = (e: { target: EventTarget }) => {
    const el = (e.target as HTMLElement).closest<HTMLElement>('[data-row]')
    return el ? Number(el.dataset.row) : null
  }
  const listProps = commentable
    ? {
        onClick: (e: React.MouseEvent) => {
          const i = rowAt(e)
          // 코드를 복사하려고 끌어서 고르는 중이면 열지 않는다.
          if (i === null || window.getSelection()?.isCollapsed === false) return
          setCursor(i)
          open(lineOf(i))
        },
        onKeyDown: (e: React.KeyboardEvent) => {
          const i = rowAt(e)
          if (i === null) return
          if (e.key === 'Enter' || e.key === ' ') open(lineOf(i))
          else if (e.key === 'ArrowDown') focusRow(Math.min(i + 1, rows.length - 1))
          else if (e.key === 'ArrowUp') focusRow(Math.max(i - 1, 0))
          else return
          e.preventDefault()
        },
      }
    : undefined
  const lost = commentable ? (comments ?? []).filter((c) => !rows.some((_, i) => sameLine(c, lineOf(i)))) : []
  const tabStop = Math.min(cursor, rows.length - 1)

  return (
    <div className="flex flex-col" style={{ gap: 8 }}>
      {m.inexact && <Label tone="warn">{t('stream.diff.inexact')}</Label>}
      {m.beforeUnknown && <Label>{t('stream.diff.beforeUnknown')}</Label>}
      {m.replaceAll && <Label tone="warn">{t('stream.diff.replaceAll')}</Label>}
      {/* tabular-nums = 줄 번호의 숫자 폭을 같게. 9와 10에서 자릿수가 어긋나 보이지 않는다. */}
      <div
        ref={listRef}
        {...listProps}
        className={`diff-surface font-mono tabular-nums overflow-x-auto${commentable ? ' diff-commentable' : ''}`}
        style={{ ...PANEL, overflow: 'auto', fontSize: 12.5, lineHeight: commentable && narrow ? 2 : 1.7, padding: '8px 0' }}
      >
        {rows.map((r, i) => {
          const c = r.type === 'add' ? ADD : r.type === 'del' ? DEL : CTX
          const comment = commentAt(i)
          const line = commentable ? lineOf(i) : undefined
          const active = !!line && !!editing && sameLine(editing, line)
          return (
            <Fragment key={i}>
              <div
                className="diff-row flex"
                style={{ background: c.bg }}
                {...(line && {
                  'data-row': i,
                  role: 'button',
                  tabIndex: i === tabStop ? 0 : -1,
                  'aria-expanded': active,
                  'aria-label': `${t(comment ? 'stream.diffComment.edit' : 'stream.diffComment.open', { at: nameOf(line) })}: ${r.text.trim()}`,
                })}
              >
                {/* 줄 왼쪽 끝의 색 막대 — 배경색만으로 구분하던 것을 눈에 띄는 선으로 바꾼다.
                    변경 없는 줄에서는 색을 비워 자리만 차지한다(자리까지 없애면 줄들이 좌우로 어긋난다). */}
                <span
                  aria-hidden
                  className={`diff-bar ${r.type === 'add' ? 'diff-bar-add' : r.type === 'del' ? 'diff-bar-del' : ''}`}
                  style={{ width: 2.5, flexShrink: 0, background: c.bar ?? 'transparent' }}
                />
                <span
                  style={{
                    width: 38,
                    flexShrink: 0,
                    textAlign: 'right',
                    paddingRight: 8,
                    userSelect: 'none',
                    color: c.gutter,
                    background: c.numberBg,
                    borderRight: `1px solid ${C.sepSoft}`,
                  }}
                >
                  {r.n ?? ''}
                </span>
                {/* 구분선이 생겼으니 본문이 선에 붙지 않게 왼쪽 여백을 준다. */}
                <span style={{ flex: 1, color: c.text, whiteSpace: 'pre-wrap', wordBreak: 'break-word', paddingLeft: 8, paddingRight: 10 }}>
                  <span style={{ userSelect: 'none', opacity: 0.7 }}>{r.type === 'add' ? '+' : r.type === 'del' ? '-' : ' '}</span>
                  {r.text}
                </span>
              </div>
              {active && line ? (
                <CommentEditor
                  label={t(comment ? 'stream.diffComment.edit' : 'stream.diffComment.open', { at: nameOf(line) })}
                  value={draft}
                  narrow={narrow}
                  onChange={setDraft}
                  onSave={save}
                  onCancel={close}
                  onRemove={comment && (() => { onRemoveComment?.(comment.id); close() })}
                />
              ) : (
                comment && <CommentNote comment={comment} label={t('stream.diffComment.edit', { at: nameOf(comment) })} onClick={() => open(comment)} />
              )}
            </Fragment>
          )
        })}
      </div>
      {/* 다시 읽은 뒤 사라진 줄의 지적. 숨기면 입력창에 왜 들어가는지 알 수 없다. */}
      {lost.map((c) => (
        <div key={c.id} className="flex flex-wrap items-center" style={{ gap: 8, fontSize: 13, lineHeight: 1.45, color: C.label2 }}>
          <span style={{ flex: 1, minWidth: 160, overflowWrap: 'anywhere' }}>{t('stream.diffComment.moved')}: {c.text}</span>
          <Button tone="gray" height={narrow ? 44 : 32} onClick={() => onRemoveComment?.(c.id)}>{t('stream.diffComment.remove')}</Button>
        </div>
      ))}
    </div>
  )
}

const noteBox = { margin: '4px 10px 8px', padding: '8px 12px', borderRadius: 8, background: C.cell2, border: `1px solid ${C.sep}`, fontFamily: 'var(--font-sans)', lineHeight: 1.45 } as const

/** 줄 아래에 붙은 지적. 누르면 고친다. */
function CommentNote({ comment, label, onClick }: { comment: DiffComment; label: string; onClick: () => void }) {
  return (
    <button
      type="button"
      className="press-row hit-44"
      aria-label={`${label}: ${comment.text}`}
      onClick={onClick}
      style={{ ...noteBox, display: 'flex', alignItems: 'flex-start', gap: 8, width: 'calc(100% - 20px)', textAlign: 'left', cursor: 'pointer', fontSize: 13.5, color: C.label }}
    >
      <MessageSquare size={14} aria-hidden style={{ flexShrink: 0, marginTop: 3, color: C.label2 }} />
      <span style={{ minWidth: 0, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{comment.text}</span>
    </button>
  )
}

function CommentEditor({ label, value, narrow, onChange, onSave, onCancel, onRemove }: {
  label: string
  value: string
  narrow: boolean
  onChange: (v: string) => void
  onSave: () => void
  onCancel: () => void
  onRemove?: () => void
}) {
  const t = useT()
  const height = narrow ? 44 : 32
  return (
    <div style={{ ...noteBox, display: 'flex', flexDirection: 'column', gap: 8 }}>
      <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13, fontWeight: 600, color: C.label }}>
        {label}
        <textarea
          autoFocus
          className="sheet-field diff-surface"
          rows={2}
          maxLength={2000}
          value={value}
          placeholder={t('stream.diffComment.placeholder')}
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return
            // Esc는 이 칸만 닫는다. 위로 올라가면 창이 닫히거나 도는 작업이 멈춘다.
            if (e.key === 'Escape') { e.stopPropagation(); onCancel() }
            else if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); e.stopPropagation(); onSave() }
          }}
          // 폰에서 16보다 작으면 칸을 누를 때 화면이 확대된다.
          style={{ width: '100%', boxSizing: 'border-box', padding: '8px 10px', border: `1px solid ${C.sep}`, borderRadius: 8, color: C.label, fontSize: narrow ? 16 : 14, fontWeight: 400, fontFamily: 'inherit', lineHeight: 1.45, resize: 'vertical' }}
        />
      </label>
      <div className="flex flex-wrap" style={{ gap: 8 }}>
        <Button tone="primary" height={height} paddingX={14} disabled={!value.trim()} onClick={onSave}>{t('stream.diffComment.save')}</Button>
        <Button tone="gray" height={height} paddingX={14} onClick={onCancel}>{t('stream.diffComment.cancel')}</Button>
        {onRemove && <Button tone="gray" height={height} paddingX={14} style={{ marginLeft: 'auto', color: C.del }} onClick={onRemove}>{t('stream.diffComment.remove')}</Button>}
      </div>
    </div>
  )
}
