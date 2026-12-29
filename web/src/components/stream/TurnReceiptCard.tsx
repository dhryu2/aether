// 턴 영수증 — 끝난 턴 아래의 접힌 한 줄. 펼치면 실제로 바뀐 파일의 diff(줄 지적 가능), 실패한 명령, 남은 할 일이 나온다.
//   AI의 요약이 아니라 서버가 기록과 폴더 상태에서 모은 값이다. 변경도 실패도 남은 할 일도 없으면 그리지 않는다.
//   받기 전에는 화면에 있는 기록으로 센 어림값(hint)을 보여 줘서 줄이 뒤늦게 끼어들며 대화를 밀지 않게 한다.
import { useEffect, useId, useState, type ReactNode } from 'react'
import { AlertTriangle, ChevronRight, ReceiptText } from 'lucide-react'
import type { TurnReceiptFile, TurnReceiptResponse } from '@shared/brain'
import { api } from '../../lib/api'
import { splitPath } from '../../lib/projectChanges'
import type { ReceiptHint } from '../../lib/streamSegments'
import { actions, useStoreSelector } from '../../lib/store'
import { useT } from '../../lib/i18n'
import { roomIdForExecution } from '../../lib/workspaceRooms'
import { C, FONT } from '../../design/tokens'
import { Button, Collapse, Skeleton } from '../ui'
import { DiffCommentBar } from '../CommentableDiff'
import { FileDiff } from '../brain/ProjectDiff'
import { subscribeActiveRemote } from '../../lib/remoteTarget'

const CACHE_MAX = 200
const cache = new Map<string, TurnReceiptResponse>()
// 대화를 열면 카드 여러 장이 한꺼번에 뜬다. 서버가 git을 여러 번 돌리지 않게 한 장씩 차례로 묻는다.
let queue: Promise<unknown> = Promise.resolve()
// 옛 서버의 응답은 끝나지 않으므로 서버를 바꾸면 줄을 새로 세운다.
subscribeActiveRemote(() => {
  queue = Promise.resolve()
  cache.clear()
})

/** 차례가 왔을 때 카드가 이미 사라졌으면(wanted가 false) 묻지 않고 null을 준다. */
function loadReceipt(key: string, sessionId: string, turnSeq: number, wanted: () => boolean): Promise<TurnReceiptResponse | null> {
  const next = queue.then(async () => {
    if (!wanted()) return null
    const res = cache.get(key) ?? (await api.turnReceipt(sessionId, turnSeq))
    cache.set(key, res)
    if (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value as string)
    return res
  })
  queue = next.catch(() => undefined)
  return next
}

const note = { margin: 0, fontSize: 13, lineHeight: 1.45, color: C.label2 } as const
const mono = { fontFamily: FONT.mono, fontVariantLigatures: 'none' } as const

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section aria-label={title} style={{ display: 'flex', flexDirection: 'column', gap: 4, padding: '0 14px' }}>
      <h4 style={{ margin: 0, fontSize: 13, fontWeight: 600, color: C.label2 }}>{title}</h4>
      {children}
    </section>
  )
}

export function TurnReceiptCard({ sessionId, turnSeq, endSeq, hint }: { sessionId: string; turnSeq: number; endSeq: number; hint: ReceiptHint }) {
  const t = useT()
  const id = useId()
  const key = `${sessionId}:${turnSeq}:${endSeq}`
  const [res, setRes] = useState(() => cache.get(key) ?? null)
  const [failed, setFailed] = useState(false)
  const [tries, setTries] = useState(0)
  const [open, setOpen] = useState(false)
  const roomId = useStoreSelector((s) => roomIdForExecution(s.rooms, sessionId))

  useEffect(() => {
    let alive = true
    loadReceipt(key, sessionId, turnSeq, () => alive)
      .then((r) => { if (alive && r) { setRes(r); setFailed(false) } })
      .catch(() => { if (alive) setFailed(true) })
    return () => { alive = false }
  }, [key, sessionId, turnSeq, tries])

  const n = res ? { files: res.changedFiles.length, failed: res.failedCommands.length, todos: res.openTodos.length } : hint
  if (!n.files && !n.failed && !n.todos) return null
  const scope = `turn:${sessionId}:${turnSeq}`
  const fill = (text: string) => {
    actions.editMessage(text, roomId, { append: true })
    actions.showNotice({ title: t('stream.diffComment.filled') })
  }
  return (
    <div className="flex flex-col" data-turn-receipt={turnSeq} style={{ gap: 8 }}>
      <div style={{ background: C.cell, border: `0.5px solid ${C.sep}`, borderRadius: 12, overflow: 'hidden', alignSelf: open ? 'stretch' : 'flex-start', maxWidth: '100%' }}>
        <button
          type="button"
          className="press-row hit-44 flex items-center"
          aria-expanded={open}
          aria-controls={id}
          onClick={() => setOpen((v) => !v)}
          style={{ gap: 8, width: '100%', minHeight: 36, padding: '6px 14px 6px 10px', border: 'none', background: 'transparent', color: C.label2, fontSize: 13, textAlign: 'left', cursor: 'pointer' }}
        >
          <ChevronRight size={15} aria-hidden className="chev-rot" data-open={open ? '1' : undefined} style={{ flexShrink: 0, color: C.label3 }} />
          {n.failed > 0
            ? <AlertTriangle size={14} aria-hidden style={{ flexShrink: 0, color: C.attn }} />
            : <ReceiptText size={14} aria-hidden style={{ flexShrink: 0 }} />}
          <span className="sr-only">{t('stream.receipt.title')}:</span>
          <span className="tabular-nums" style={{ minWidth: 0 }}>{t('stream.receipt.summary', n)}</span>
        </button>
        <Collapse open={open} id={id}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 14, padding: '6px 0 14px' }}>
            {res ? <Detail sessionId={sessionId} res={res} scope={scope} /> : failed ? (
              <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 8, padding: '0 14px' }}>
                <p role="alert" style={note}>{t('stream.receipt.loadFailed')}</p>
                <Button tone="gray" height={44} onClick={() => { setFailed(false); setTries((x) => x + 1) }}>{t('stream.receipt.retry')}</Button>
              </div>
            ) : (
              <div role="status" aria-label={t('brain.loading')} style={{ padding: '0 14px' }}><Skeleton width="80%" height={18} radius={6} /></div>
            )}
          </div>
        </Collapse>
      </div>
      {/* 카드를 접어도 모아 둔 지적이 있다는 것이 보여야 한다. */}
      <DiffCommentBar scope={scope} onFill={fill} />
    </div>
  )
}

function Detail({ sessionId, res, scope }: { sessionId: string; res: TurnReceiptResponse; scope: string }) {
  const t = useT()
  const jump = (seq: number) => actions.jumpInSession(seq, sessionId)
  return (
    <>
      {res.changedFiles.length > 0 && (
        <Section title={t('stream.receipt.files')}>
          <div style={{ margin: '0 -14px' }}>
            {res.changedFiles.map((f) => <FileRow key={f.path} sessionId={sessionId} turnSeq={res.turnSeq} endSeq={res.endSeq} file={f} scope={scope} />)}
          </div>
        </Section>
      )}
      {res.partial && <p style={{ ...note, padding: '0 14px' }}>{t('stream.receipt.partial')}</p>}
      {res.snapshot !== 'used' && <p style={{ ...note, padding: '0 14px' }}>{t(res.snapshot === 'shared' ? 'stream.receipt.shared' : 'stream.receipt.noSnapshot')}</p>}
      {res.failedCommands.length > 0 && <Commands title={t('stream.receipt.failed')} list={res.failedCommands} onOpen={jump} />}
      {res.otherFailures.length > 0 && <Commands title={t('stream.receipt.otherFailed')} list={res.otherFailures} onOpen={jump} />}
      {res.failedCommands.length + res.otherFailures.length > 0 && <p style={{ ...note, fontSize: 12.5, padding: '0 14px' }}>{t('stream.receipt.failedNote')}</p>}
      {res.openTodos.length > 0 && (
        <Section title={t('stream.receipt.todos')}>
          <ul style={{ margin: 0, paddingLeft: 18, fontSize: 13.5, lineHeight: 1.5, color: C.label, listStyle: 'disc' }}>
            {res.openTodos.map((x, i) => <li key={i} style={{ overflowWrap: 'anywhere' }}>{x.text}</li>)}
          </ul>
        </Section>
      )}
      {res.changedFiles.length > 0 && <Leftovers sessionId={sessionId} turnSeq={res.turnSeq} />}
    </>
  )
}

function FileRow({ sessionId, turnSeq, endSeq, file, scope }: { sessionId: string; turnSeq: number; endSeq: number; file: TurnReceiptFile; scope: string }) {
  const t = useT()
  const id = useId()
  const [open, setOpen] = useState(false)
  const { name, dir } = splitPath(file.path)
  const tag = file.redacted ? 'stream.receipt.secret' : file.source === 'snapshot' ? 'stream.receipt.viaCommand' : null
  return (
    <div>
      <button
        type="button"
        className="press-row flex items-center"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen((v) => !v)}
        style={{ gap: 8, width: '100%', minHeight: 44, padding: '6px 14px 6px 10px', border: 'none', background: 'transparent', color: C.label, textAlign: 'left', cursor: 'pointer' }}
      >
        <ChevronRight size={15} aria-hidden className="chev-rot" data-open={open ? '1' : undefined} style={{ flexShrink: 0, color: C.label3 }} />
        <span style={{ minWidth: 0, flex: 1, display: 'flex', flexDirection: 'column', gap: 1 }}>
          <span className="truncate" style={{ fontSize: 14, fontWeight: 500 }}>{name}</span>
          {dir && <span className="truncate" style={{ ...mono, fontSize: 12, color: C.label3 }}>{dir}</span>}
        </span>
        {tag && <span style={{ flexShrink: 0, fontSize: 12, color: C.label2 }}>{t(tag)}</span>}
      </button>
      <Collapse open={open} id={id}>
        <FileDiff
          load={() => api.turnFileDiff(sessionId, turnSeq, file.path)}
          loadKey={`${sessionId}:${turnSeq}:${endSeq}:${file.path}`}
          scope={scope}
          path={file.path}
          part="turn"
          sourceNotes={{ git: 'stream.receipt.fromGit' }}
        />
      </Collapse>
    </div>
  )
}

function Commands({ title, list, onOpen }: { title: string; list: { text: string; seq: number }[]; onOpen: (seq: number) => void }) {
  return (
    <Section title={title}>
      <div style={{ margin: '0 -14px' }}>
        {list.map((c) => (
          <button
            key={c.seq}
            type="button"
            className="press-row"
            onClick={() => onOpen(c.seq)}
            style={{ ...mono, display: 'block', width: '100%', minHeight: 44, padding: '8px 14px', border: 'none', background: 'transparent', color: C.label, fontSize: 12.5, lineHeight: 1.5, textAlign: 'left', cursor: 'pointer' }}
          >
            <span style={{ display: '-webkit-box', WebkitLineClamp: 3, WebkitBoxOrient: 'vertical', overflow: 'hidden', overflowWrap: 'anywhere' }}>{c.text}</span>
          </button>
        ))}
      </div>
    </Section>
  )
}

/** 지운 파일이나 정의의 이름이 코드에 아직 있는지. 저장소를 훑어 느릴 수 있어 누를 때만 찾는다. */
function Leftovers({ sessionId, turnSeq }: { sessionId: string; turnSeq: number }) {
  const t = useT()
  const [phase, setPhase] = useState<'idle' | 'loading' | 'failed'>('idle')
  const [res, setRes] = useState<TurnReceiptResponse | null>(null)
  const find = async () => {
    setPhase('loading')
    try {
      setRes(await api.turnReceipt(sessionId, turnSeq, { leftovers: true }))
      setPhase('idle')
    } catch {
      setPhase('failed')
    }
  }
  return (
    <div role="status" style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 6, padding: '0 14px' }}>
      {!res && (
        <>
          <Button tone="gray" height={44} paddingX={14} busy={phase === 'loading'} onClick={() => void find()}>{t('stream.receipt.leftovers')}</Button>
          <p style={{ ...note, fontSize: 12.5 }}>{t(phase === 'failed' ? 'stream.receipt.loadFailed' : 'stream.receipt.leftoversHint')}</p>
        </>
      )}
      {res && !res.leftovers?.length && <p style={note}>{t('stream.receipt.leftoversNone')}</p>}
      {res?.leftovers?.map((l) => (
        <div key={`${l.from}:${l.name}`} style={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0, maxWidth: '100%' }}>
          <span style={{ ...mono, fontSize: 13, fontWeight: 600, color: C.label, overflowWrap: 'anywhere' }}>{l.name}</span>
          {l.hits.map((h) => <span key={`${h.path}:${h.line}`} className="truncate" style={{ ...mono, fontSize: 12, color: C.label2 }}>{h.path}:{h.line} {h.text.trim()}</span>)}
        </div>
      ))}
      {res?.leftoversIncomplete && <p style={{ ...note, fontSize: 12.5 }}>{t('stream.receipt.leftoversPartial')}</p>}
    </div>
  )
}
