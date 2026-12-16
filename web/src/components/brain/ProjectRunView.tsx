// 프로젝트 패널 「실행」 탭: 한 번만 쓸 명령 입력, 저장한 명령, package.json·Makefile에서 찾은 후보를 실행하고 결과를 보여 준다.
//   실패하면 출력 꼬리를 입력창에 채워 AI에게 고쳐 달라고 할 수 있다. 명령은 서버가 세션 작업 폴더에서 돌리고 한 번에 하나만 돈다.
import { useCallback, useEffect, useState } from 'react'
import { Copy, Play, Plus, Square, Trash2, X } from 'lucide-react'
import type { ProjectCommandItem, ProjectCommandRunResult, ProjectCommandsResponse } from '@shared/project'
import { C, R } from '../../design/tokens'
import { api } from '../../lib/api'
import { useT } from '../../lib/i18n'
import { addSavedCommand, buildErrorFixPrompt, formatDuration, isCommandSaved, MAX_COMMAND_CHARS, MAX_NAME_CHARS, removeSavedCommand, stripAnsi } from '../../lib/projectCommands'
import { actions } from '../../lib/store'
import { Button, IconButton, Skeleton, Spinner } from '../ui'
import { useBrainChrome } from './useBrainChrome'
import type { ProjectChanges } from './useProjectChanges'

const note = { fontSize: 13, lineHeight: 1.45, color: C.label2 } as const
const sectionTitle = { fontSize: 13, fontWeight: 700, color: C.label2, letterSpacing: '0.01em' } as const
const linkBtn = { minHeight: 44, padding: '0 4px', border: 'none', background: 'transparent', color: C.tint, fontSize: 13, cursor: 'pointer' } as const
const input = { flex: 1, minWidth: 0, height: 40, padding: '0 12px', border: 'none', borderRadius: R.field, background: C.fill, color: C.label, fontSize: 14, fontFamily: 'inherit' } as const
const mono = { fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace' } as const

export function ProjectRunView({ pc, docked }: { pc: ProjectChanges; docked: boolean }) {
  const t = useT()
  const { registerScroller } = useBrainChrome()
  return (
    <div
      ref={registerScroller}
      className="flex flex-col"
      style={{ flex: 1, minHeight: 0, overflowY: 'auto', gap: 16, paddingBottom: docked ? 4 : 96 }}
    >
      {pc.execId
        ? <Runner execId={pc.execId} roomId={pc.roomId} docked={docked} />
        : <div style={{ ...note, padding: '24px 4px', textAlign: 'center' }}>{t('project.run.empty.noSession')}</div>}
    </div>
  )
}

function Runner({ execId, roomId, docked }: { execId: string; roomId: string | null; docked: boolean }) {
  const t = useT()
  const [data, setData] = useState<ProjectCommandsResponse | null>(null)
  const [loaded, setLoaded] = useState<'loading' | 'ok' | 'failed'>('loading')
  const [tries, setTries] = useState(0)
  const [running, setRunning] = useState<string | null>(null)
  const [result, setResult] = useState<ProjectCommandRunResult | null>(null)
  const [quick, setQuick] = useState('')
  const [adding, setAdding] = useState(false)
  const [name, setName] = useState('')
  const [cmd, setCmd] = useState('')

  useEffect(() => {
    let live = true
    api.projectCommands(execId)
      .then((r) => {
        if (!live) return
        setData(r)
        setRunning(r.running?.command ?? null)
        setLoaded('ok')
      })
      .catch(() => live && setLoaded('failed'))
    return () => { live = false }
  }, [execId, tries])

  const notice = (title: string, message?: string) => actions.showNotice({ title, message })

  const run = useCallback(async (command: string) => {
    const c = command.trim()
    if (!c) return
    setResult(null)
    setRunning(c)
    try {
      setResult(await api.runProjectCommand(execId, c))
    } catch (e) {
      notice((e as { status?: number }).status === 409 ? t('project.run.busy') : t('project.run.requestFailed'), (e as Error).message)
    } finally {
      setRunning(null)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [execId])

  const stop = () => void api.cancelProjectCommand(execId).catch(() => {})

  const saveList = async (saved: ProjectCommandItem[]) => {
    const before = data
    setData((d) => (d ? { ...d, saved } : d))
    try {
      setData(await api.saveProjectCommands(execId, { saved }))
    } catch {
      setData(before)
      notice(t('project.run.saveFailed'))
    }
  }

  const copy = (text: string) => {
    void navigator.clipboard?.writeText(text).then(() => notice(t('project.run.copied')), () => {})
  }

  const askAi = (r: ProjectCommandRunResult) => {
    actions.editMessage(buildErrorFixPrompt(r), roomId ?? undefined, { append: true })
    notice(t('project.run.sent'))
    if (!docked) actions.closeBrain() // 모바일은 프로젝트 화면을 벗어나야 입력창이 보인다
  }

  if (loaded === 'loading') {
    return (
      <div role="status" style={{ display: 'flex', flexDirection: 'column', gap: 8, padding: '4px 4px' }}>
        <Skeleton width="100%" height={18} radius={6} />
        <Skeleton width="80%" height={18} radius={6} />
      </div>
    )
  }
  if (loaded === 'failed' || !data) {
    return (
      <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 8 }}>
        <div style={note}>{t('project.run.loadFailed')}</div>
        <Button tone="gray" height={44} onClick={() => { setLoaded('loading'); setTries((n) => n + 1) }}>{t('project.retry')}</Button>
      </div>
    )
  }

  const busy = running !== null
  const runBtn = (command: string, label: string) =>
    running === command
      ? <IconButton type="button" label={t('project.run.stop')} title={t('project.run.stop')} size={36} color={C.del} lift={false} className="press icon-ghost hit-44" onClick={stop}><Square size={16} /></IconButton>
      : <IconButton type="button" label={`${t('project.run.run')} ${label}`} title={t('project.run.run')} size={36} color={C.tint} lift={false} className="press icon-ghost hit-44" disabled={busy} onClick={() => void run(command)}><Play size={16} /></IconButton>
  const row = { display: 'flex', alignItems: 'center', gap: 4, paddingLeft: 12, paddingRight: 6, minHeight: 48 } as const
  const textCol = { minWidth: 0, flex: 1, display: 'flex', flexDirection: 'column', gap: 2, padding: '6px 0' } as const

  const failed = result !== null && (result.exitCode !== 0 || result.timedOut) && !result.cancelled
  const full = data.saved.length >= 50

  return (
    <>
      <form className="flex items-center" style={{ gap: 8 }} onSubmit={(e) => { e.preventDefault(); if (!busy) void run(quick) }}>
        <input
          value={quick}
          onChange={(e) => setQuick(e.target.value)}
          maxLength={MAX_COMMAND_CHARS}
          placeholder={t('project.run.quickPlaceholder')}
          aria-label={t('project.run.quickPlaceholder')}
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
          style={{ ...input, ...mono }}
        />
        {busy && running === quick.trim()
          ? <Button type="button" tone="danger" height={40} onClick={stop}>{t('project.run.stop')}</Button>
          : <Button type="submit" tone="primary" height={40} disabled={busy || !quick.trim()}>{t('project.run.run')}</Button>}
      </form>

      {(busy || result) && (
        <section aria-label={t('project.run.run')} style={{ background: C.cell, borderRadius: R.field, padding: '10px 12px', display: 'flex', flexDirection: 'column', gap: 8 }}>
          <div className="flex items-center" style={{ gap: 8, minHeight: 28 }}>
            {busy ? (
              <>
                <Spinner size={16} thickness={2} />
                <span role="status" style={{ fontSize: 13, fontWeight: 600, color: C.label }}>{t('project.run.running')}</span>
                <Button tone="danger" height={32} fontSize={12.5} paddingX={12} style={{ marginLeft: 'auto' }} onClick={stop}>{t('project.run.stop')}</Button>
              </>
            ) : result && (
              <>
                <span style={{ fontSize: 13, fontWeight: 700, color: result.cancelled || result.timedOut ? C.attn : result.exitCode === 0 ? C.ok : C.del }}>
                  {result.cancelled ? t('project.run.cancelled') : result.timedOut ? t('project.run.timedOut') : result.exitCode === 0 ? t('project.run.ok') : t('project.run.failed', { code: result.exitCode ?? '-' })}
                </span>
                <span style={{ fontSize: 12, color: C.label3 }}>{formatDuration(result.durationMs)}</span>
                <IconButton type="button" label={t('project.run.copy')} title={t('project.run.copy')} size={36} color={C.label2} lift={false} className="press icon-ghost hit-44" style={{ marginLeft: 'auto' }} onClick={() => copy(stripAnsi(result.output))}>
                  <Copy size={16} />
                </IconButton>
              </>
            )}
          </div>
          <div className="truncate" style={{ ...mono, fontSize: 12, color: C.label2 }}>{busy ? running : result?.command}</div>
          {!busy && result && (
            <>
              <pre style={{ ...mono, margin: 0, maxHeight: 280, overflow: 'auto', fontSize: 12, lineHeight: 1.45, color: C.label, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
                {stripAnsi(result.output) || t('project.run.noOutput')}
              </pre>
              {result.truncated && <div style={{ ...note, fontSize: 12, color: C.label3 }}>{t('project.run.truncated')}</div>}
              {failed && <Button tone="primary" height={44} fullWidth disabled={!roomId} onClick={() => askAi(result)}>{t('project.run.askAi')}</Button>}
            </>
          )}
        </section>
      )}

      <section className="flex flex-col" style={{ gap: 8 }} aria-label={t('project.run.saved')}>
        <div className="flex items-center justify-between" style={{ minHeight: 28 }}>
          <span style={sectionTitle}>{t('project.run.saved')}</span>
          <button type="button" className="press flex items-center" style={{ ...linkBtn, gap: 4 }} aria-expanded={adding} disabled={full && !adding} onClick={() => setAdding((v) => !v)}>
            {adding ? <X size={14} aria-hidden /> : <Plus size={14} aria-hidden />}
            {adding ? t('project.run.addClose') : t('project.run.add')}
          </button>
        </div>
        {adding && (
          <form
            className="flex flex-col"
            style={{ gap: 8 }}
            onSubmit={(e) => {
              e.preventDefault()
              const next = addSavedCommand(data.saved, name, cmd)
              if (next === data.saved) return
              void saveList(next)
              setName(''); setCmd(''); setAdding(false)
            }}
          >
            <input value={name} onChange={(e) => setName(e.target.value)} maxLength={MAX_NAME_CHARS} placeholder={t('project.run.namePlaceholder')} aria-label={t('project.run.namePlaceholder')} style={input} />
            <div className="flex items-center" style={{ gap: 8 }}>
              <input value={cmd} onChange={(e) => setCmd(e.target.value)} maxLength={MAX_COMMAND_CHARS} placeholder={t('project.run.commandPlaceholder')} aria-label={t('project.run.commandPlaceholder')} autoCapitalize="off" autoCorrect="off" spellCheck={false} style={{ ...input, ...mono }} />
              <Button type="submit" tone="gray" height={40} disabled={!name.trim() || !cmd.trim() || /[\r\n]/.test(cmd) || isCommandSaved(data.saved, cmd)}>{t('project.run.saveItem')}</Button>
            </div>
          </form>
        )}
        {data.saved.length === 0 ? (
          <div style={{ ...note, color: C.label3, padding: '4px 4px' }}>{t('project.run.savedEmpty')}</div>
        ) : (
          <ul style={{ listStyle: 'none', margin: 0, padding: 0, background: C.cell, borderRadius: R.field, overflow: 'hidden' }}>
            {data.saved.map((x) => (
              <li key={x.id} style={row}>
                <div style={textCol}>
                  <span className="truncate" style={{ fontSize: 14, fontWeight: 600, color: C.label }}>{x.name}</span>
                  <span className="truncate" style={{ ...mono, fontSize: 12, color: C.label2 }}>{x.command}</span>
                </div>
                {runBtn(x.command, x.name)}
                <IconButton type="button" label={t('project.run.delete')} title={t('project.run.delete')} size={36} color={C.label2} lift={false} className="press icon-ghost hit-44" onClick={() => void saveList(removeSavedCommand(data.saved, x.id))}>
                  <Trash2 size={16} />
                </IconButton>
              </li>
            ))}
          </ul>
        )}
      </section>

      {data.suggested.length > 0 && (
        <section className="flex flex-col" style={{ gap: 8 }} aria-label={t('project.run.detected')}>
          <span style={{ ...sectionTitle, minHeight: 28, display: 'flex', alignItems: 'center' }}>{t('project.run.detected')}</span>
          <ul style={{ listStyle: 'none', margin: 0, padding: 0, background: C.cell, borderRadius: R.field, overflow: 'hidden' }}>
            {data.suggested.map((s) => (
              <li key={`${s.source}:${s.name}`} style={row}>
                <div style={textCol}>
                  <span className="flex items-center" style={{ gap: 6, minWidth: 0 }}>
                    <span className="truncate" style={{ fontSize: 14, fontWeight: 600, color: C.label }}>{s.name}</span>
                    <span style={{ flexShrink: 0, fontSize: 11, color: C.label2, background: C.fill, borderRadius: R.full, padding: '1px 8px' }}>{s.source}</span>
                  </span>
                  <span className="truncate" style={{ ...mono, fontSize: 12, color: C.label2 }}>{s.command}</span>
                </div>
                {runBtn(s.command, s.name)}
                {!isCommandSaved(data.saved, s.command) && !full && (
                  <IconButton type="button" label={`${t('project.run.saveItem')} ${s.name}`} title={t('project.run.saveItem')} size={36} color={C.label2} lift={false} className="press icon-ghost hit-44" onClick={() => void saveList(addSavedCommand(data.saved, s.name, s.command))}>
                    <Plus size={16} />
                  </IconButton>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  )
}
