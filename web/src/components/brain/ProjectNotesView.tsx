// 프로젝트 패널 「메모」 탭: 위는 체크리스트, 아래는 마크다운 메모장.
//   저장은 Aether 데이터 폴더에 프로젝트별로 한 벌이라, 같은 폴더를 보는 세션이 같은 메모를 본다.
//   체크리스트는 바뀔 때 바로, 메모 글은 입력이 600ms 멈추면 저장한다. 요청이 날아가는 중에 또 바뀌면 끝난 뒤 최신본을 한 번 더 보낸다.
//   패널이 세션 id를 key로 다시 만들어지므로, 사라질 때 못 보낸 변경을 이전 세션 id로 보내고 새 세션 메모를 새로 읽는다.
import { useCallback, useEffect, useRef, useState } from 'react'
import { getActiveRemoteId, withRemote } from '../../lib/remoteTarget'
import { Circle, CheckCircle2, CornerDownLeft, NotebookPen, Trash2 } from 'lucide-react'
import type { ProjectTodoItem } from '@shared/project'
import { C, R } from '../../design/tokens'
import { projectTargetApi, targetKey, type ProjectTarget } from '../../lib/projectTarget'
import { useT } from '../../lib/i18n'
import { errMsg } from '../../lib/errors'
import { actions } from '../../lib/store'
import { addTodo, appendDecisions, clearDoneTodos, MAX_TODOS, onDecisionsAppended, removeTodo, toggleTodo } from '../../lib/projectNotes'
import { Markdown } from '../Markdown'
import { Button, IconButton, SegmentedControl } from '../ui'
import { PanelFailed, PanelNoSession, RowsSkeleton } from './Bits'
import { useBrainChrome } from './useBrainChrome'
import type { ProjectChanges } from './useProjectChanges'

const SAVE_DELAY_MS = 600
const note = { fontSize: 13, lineHeight: 1.45, color: C.label2 } as const
const sectionTitle = { fontSize: 13, fontWeight: 700, color: C.label2, letterSpacing: '0.01em' } as const
const linkBtn = { minHeight: 44, padding: '0 4px', border: 'none', background: 'transparent', color: C.tint, fontSize: 13, cursor: 'pointer' } as const

type Status = 'idle' | 'saving' | 'saved' | 'failed'

export function ProjectNotesView({ pc, docked, onSendToChat }: { pc: ProjectChanges; docked: boolean; onSendToChat: (text: string, noticeTitle?: string, noticeMsg?: string) => void }) {
  const t = useT()
  const { registerScroller } = useBrainChrome()
  return (
    <div
      ref={registerScroller}
      className="flex flex-col"
      style={{ flex: 1, minHeight: 0, overflowY: 'auto', gap: 16, paddingBottom: docked ? 4 : 96 }}
    >
      {pc.target
        ? <Notes key={pc.key} target={pc.target} rev={pc.rev} onSendToChat={onSendToChat} />
        : <PanelNoSession Icon={NotebookPen} desc={t('project.notes.empty.noSession')} />}
    </div>
  )
}

function Notes({ target, rev, onSendToChat }: { target: ProjectTarget; rev: number; onSendToChat: (text: string, noticeTitle?: string, noticeMsg?: string) => void }) {
  const t = useT()
  const tKey = targetKey(target)
  const [todos, setTodos] = useState<ProjectTodoItem[]>([])
  const [markdown, setMarkdown] = useState('')
  const [loaded, setLoaded] = useState<'loading' | 'ok' | 'failed'>('loading')
  const [tries, setTries] = useState(0)
  const [status, setStatus] = useState<Status>('idle')
  const [preview, setPreview] = useState(false)
  const [draft, setDraft] = useState('')

  const latest = useRef({ todos, markdown })
  const projectKey = useRef('')
  const dirty = useRef(false)
  const inflight = useRef(false)
  const again = useRef(false)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const seenRev = useRef(rev)
  const targetRef = useRef(target)
  const [remote] = useState(getActiveRemoteId) // 이 화면이 읽고 쓰는 서버
  useEffect(() => { targetRef.current = target }, [target])

  useEffect(() => {
    let live = true
    projectTargetApi.notes(target)
      .then((r) => {
        if (!live) return
        projectKey.current = r.projectKey
        latest.current = { todos: r.todos, markdown: r.markdown }
        setTodos(r.todos)
        setMarkdown(r.markdown)
        setLoaded('ok')
      })
      .catch(() => live && setLoaded('failed'))
    return () => { live = false }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tKey, tries])

  // AI가 대화 중 project_notes 도구로 메모·할 일을 갱신하면 세션 활동(rev) 변화에 맞춰 조용히 다시 읽는다.
  useEffect(() => {
    if (rev === seenRev.current) return
    seenRev.current = rev
    if (loaded !== 'ok' || dirty.current || inflight.current) return
    let live = true
    projectTargetApi.notes(target)
      .then((r) => {
        if (!live || dirty.current || inflight.current) return
        if (r.markdown === latest.current.markdown && JSON.stringify(r.todos) === JSON.stringify(latest.current.todos)) return
        latest.current = { todos: r.todos, markdown: r.markdown }
        setTodos(r.todos)
        setMarkdown(r.markdown)
      })
      .catch(() => {})
    return () => { live = false }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tKey, rev, loaded])

  const persist = useCallback(async () => {
    if (inflight.current) { again.current = true; return }
    inflight.current = true
    try {
      do {
        again.current = false
        dirty.current = false
        setStatus('saving')
        await projectTargetApi.saveNotes(targetRef.current, latest.current)
      } while (again.current)
      setStatus(dirty.current ? 'saving' : 'saved')
    } catch (e) {
      dirty.current = true
      setStatus('failed')
      // 상태 줄은 목록을 내려 두면 안 보이므로 토스트로도 알린다.
      actions.showError(`${t('project.run.saveFailed')}: ${errMsg(e)}`)
    } finally {
      inflight.current = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tKey])

  // 사라질 때: 타이머를 치우고, 못 보낸 변경이 있으면 이 대상으로 마지막으로 보낸다.
  useEffect(() => () => {
    clearTimeout(timer.current)
    // 서버를 바꾸며 사라지면 진행 중 저장의 뒷일은 버려지므로, 남은 변경은 원래 서버에 여기서 보낸다.
    const switched = getActiveRemoteId() !== remote
    if (dirty.current && (switched || !inflight.current)) {
      withRemote(remote, () => void projectTargetApi.saveNotes(targetRef.current, latest.current).catch(() => {}))
    }
  }, [tKey, remote])

  const changeTodos = (next: ProjectTodoItem[]) => {
    if (next === latest.current.todos) return
    latest.current = { ...latest.current, todos: next }
    dirty.current = true
    setTodos(next)
    clearTimeout(timer.current) // 메모 글도 같이 실려 가므로 대기 중인 저장은 합친다
    void persist()
  }
  const changeMarkdown = (next: string) => {
    latest.current = { ...latest.current, markdown: next }
    dirty.current = true
    setMarkdown(next)
    setStatus('saving')
    clearTimeout(timer.current)
    timer.current = setTimeout(() => void persist(), SAVE_DELAY_MS)
  }

  // 질문 카드에서 결정을 메모에 남기면 여기 글에도 더한다. 안 그러면 다음 저장이 그 줄을 지운다.
  const changeMarkdownRef = useRef(changeMarkdown)
  useEffect(() => { changeMarkdownRef.current = changeMarkdown })
  useEffect(() => onDecisionsAppended((a) => {
    if (a.projectKey === projectKey.current) changeMarkdownRef.current(appendDecisions(latest.current.markdown, a.items, a.date))
  }), [])

  const submit = () => {
    changeTodos(addTodo(todos, draft))
    setDraft('')
  }
  const send = (text: string) => {
    onSendToChat(text, t('project.notes.sent'), text)
  }

  if (loaded === 'loading') {
    return <RowsSkeleton field rows={3} />
  }
  if (loaded === 'failed') {
    return <PanelFailed title={t('project.notes.loadFailed')} onRetry={() => { setLoaded('loading'); setTries((n) => n + 1) }} />
  }

  const hasDone = todos.some((x) => x.done)
  const full = todos.length >= MAX_TODOS
  return (
    <>
      <section className="flex flex-col" style={{ gap: 8 }} aria-label={t('project.notes.todos')}>
        <div className="flex items-center justify-between" style={{ minHeight: 28 }}>
          <span style={sectionTitle}>{t('project.notes.todos')}</span>
          {hasDone && <button type="button" className="press" style={linkBtn} onClick={() => changeTodos(clearDoneTodos(todos))}>{t('project.notes.clearDone')}</button>}
        </div>
        <form className="flex items-center" style={{ gap: 8 }} onSubmit={(e) => { e.preventDefault(); submit() }}>
          <input
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            maxLength={500}
            disabled={full}
            placeholder={full ? t('project.notes.todoFull') : t('project.notes.todoPlaceholder')}
            aria-label={t('project.notes.todoPlaceholder')}
            style={{ flex: 1, minWidth: 0, height: 40, padding: '0 12px', border: 'none', borderRadius: R.field, background: C.fill, color: C.label, fontSize: 15, fontFamily: 'inherit' }}
          />
          <Button type="submit" tone="gray" height={40} disabled={full || !draft.trim()}>{t('project.notes.add')}</Button>
        </form>
        {todos.length === 0 ? (
          <div style={{ ...note, color: C.label3, padding: '4px 4px' }}>{t('project.notes.todoEmpty')}</div>
        ) : (
          <ul style={{ listStyle: 'none', margin: 0, padding: 0, background: C.cell, borderRadius: R.field, overflow: 'hidden' }}>
            {todos.map((x) => (
              <li key={x.id} className="flex items-center" style={{ paddingRight: 6 }}>
                <button
                  type="button"
                  className="press-row flex items-center"
                  aria-pressed={x.done}
                  aria-label={x.done ? t('project.notes.undone') : t('project.notes.done')}
                  onClick={() => changeTodos(toggleTodo(todos, x.id))}
                  style={{ flex: 1, minWidth: 0, minHeight: 44, gap: 8, padding: '6px 8px 6px 12px', border: 'none', background: 'transparent', textAlign: 'left', cursor: 'pointer', color: C.label }}
                >
                  {x.done
                    ? <CheckCircle2 size={18} aria-hidden style={{ color: C.tint, flexShrink: 0 }} />
                    : <Circle size={18} aria-hidden style={{ color: C.label3, flexShrink: 0 }} />}
                  <span style={{ minWidth: 0, flex: 1, fontSize: 14, lineHeight: 1.4, overflowWrap: 'anywhere', color: x.done ? C.label3 : C.label, textDecoration: x.done ? 'line-through' : 'none' }}>{x.text}</span>
                </button>
                <IconButton type="button" label={t('project.notes.send')} title={t('project.notes.send')} size={36} color={C.label2} lift={false} className="press icon-ghost hit-44" onClick={() => send(x.text)}>
                  <CornerDownLeft size={16} />
                </IconButton>
                <IconButton type="button" label={t('project.notes.delete')} title={t('project.notes.delete')} size={36} color={C.label2} lift={false} className="press icon-ghost hit-44" onClick={() => changeTodos(removeTodo(todos, x.id))}>
                  <Trash2 size={16} />
                </IconButton>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="flex flex-col" style={{ gap: 8 }} aria-label={t('project.notes.memo')}>
        <div className="flex items-center justify-between" style={{ minHeight: 28, gap: 8 }}>
          <span style={sectionTitle}>{t('project.notes.memo')}</span>
          {status === 'failed'
            ? <button type="button" className="press" style={{ ...linkBtn, color: C.del}} onClick={() => void persist()}>{t('project.notes.saveFailed')}</button>
            : <span role="status" style={{ fontSize: 12, color: C.label3 }}>{status === 'saving' ? t('project.notes.saving') : status === 'saved' ? t('project.notes.saved') : ''}</span>}
        </div>
        <SegmentedControl
          items={[{ value: 'edit', label: t('project.notes.edit') }, { value: 'preview', label: t('project.notes.preview') }]}
          value={preview ? 'preview' : 'edit'}
          onChange={(v) => setPreview(v === 'preview')}
          itemHeight={30}
        />
        {preview ? (
          markdown.trim()
            ? <div style={{ background: C.cell, borderRadius: R.field, padding: '10px 12px' }}><Markdown>{markdown}</Markdown></div>
            : <div style={{ ...note, color: C.label3, padding: '8px 4px' }}>{t('project.notes.previewEmpty')}</div>
        ) : (
          <textarea
            value={markdown}
            onChange={(e) => changeMarkdown(e.target.value)}
            maxLength={50000}
            placeholder={t('project.notes.placeholder')}
            aria-label={t('project.notes.memo')}
            style={{ width: '100%', minHeight: 180, padding: '10px 12px', border: 'none', borderRadius: R.field, background: C.fill, color: C.label, fontSize: 14, lineHeight: 1.5, fontFamily: 'inherit', resize: 'vertical', boxSizing: 'border-box' }}
          />
        )}
      </section>
    </>
  )
}
