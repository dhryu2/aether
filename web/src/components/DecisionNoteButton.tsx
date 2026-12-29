// 답을 마친 질문 카드·질문지의 「프로젝트 메모에 결정 기록」. 누를 때만 메모 끝에 날짜와 질문, 답을 한 줄씩 더한다.
import { useState } from 'react'
import { Check, NotebookPen } from 'lucide-react'
import { api } from '../lib/api'
import { announceDecisions, appendDecisions, type DecisionNote } from '../lib/projectNotes'
import { useStoreSelector } from '../lib/store'
import { subscribeActiveRemote } from '../lib/remoteTarget'
import { useT } from '../lib/i18n'
import { C } from '../design/tokens'
import { Button } from './ui'

// 메모는 통째로 읽고 통째로 쓴다. 카드 둘을 잇달아 눌러도 앞의 줄이 사라지지 않게 차례로 처리한다.
let queue: Promise<unknown> = Promise.resolve()
// 옛 서버의 응답은 끝나지 않으므로 서버를 바꾸면 줄을 새로 세운다.
subscribeActiveRemote(() => { queue = Promise.resolve() })

function record(sessionId: string, items: readonly DecisionNote[]): Promise<void> {
  const next = queue.then(async () => {
    const date = new Date().toLocaleDateString('sv')
    const cur = await api.projectNotes(sessionId)
    const markdown = appendDecisions(cur.markdown, items, date)
    if (markdown !== cur.markdown) await api.saveProjectNotes(sessionId, { markdown, todos: cur.todos })
    announceDecisions({ projectKey: cur.projectKey, items, date })
  })
  queue = next.catch(() => undefined)
  return next
}

export function DecisionNoteButton({ sessionId, items }: { sessionId: string; items: readonly DecisionNote[] }) {
  const t = useT()
  const narrow = useStoreSelector((s) => s.isNarrow)
  const [phase, setPhase] = useState<'idle' | 'busy' | 'saved' | 'failed'>('idle')
  const kept = items.filter((d) => d.question.trim() && d.answer.trim())
  if (!kept.length) return null
  const save = async () => {
    setPhase('busy')
    try {
      await record(sessionId, kept)
      setPhase('saved')
    } catch {
      setPhase('failed')
    }
  }
  return (
    <div role="status" style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 6 }}>
      {phase === 'saved' ? (
        <span className="inline-flex items-center" style={{ gap: 6, minHeight: narrow ? 44 : 34, fontSize: 13, color: C.label2 }}>
          <Check size={14} aria-hidden />
          {t('session.decision.saved')}
        </span>
      ) : (
        <Button tone="gray" height={narrow ? 44 : 34} paddingX={14} fontSize={13} busy={phase === 'busy'} onClick={() => void save()}>
          <NotebookPen size={14} aria-hidden />
          {t('session.decision.save')}
        </Button>
      )}
      {phase === 'failed' && <span style={{ fontSize: 13, color: C.del }}>{t('session.decision.failed')}</span>}
    </div>
  )
}
