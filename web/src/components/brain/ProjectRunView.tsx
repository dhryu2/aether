// 프로젝트 패널 「실행」 탭: 한 번만 쓸 명령 입력, 저장한 명령, 프로젝트 설정 파일에서 찾은 후보를 실행하고 출력을 실시간으로 보여 준다.
//   실패하면 출력 꼬리를 입력창에 채워 AI에게 고쳐 달라고 할 수 있다. 명령은 서버가 세션 작업 폴더에서 돌리고 한 번에 하나만 돈다.
//   화면을 닫아도 실행은 계속되고, 다시 열면 지금까지의 출력부터 이어 보인다.
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Copy, Play, Plus, Square, Trash2, X } from 'lucide-react'
import type { ProjectCommandItem, ProjectCommandRunResult, ProjectCommandsResponse } from '@shared/project'
import { C, R } from '../../design/tokens'
import { projectTargetApi, targetKey, type ProjectTarget } from '../../lib/projectTarget'
import { useT } from '../../lib/i18n'
import { addSavedCommand, applyRunEvent, buildErrorFixPrompt, formatDuration, isCommandSaved, MAX_COMMAND_CHARS, MAX_NAME_CHARS, removeSavedCommand, stripAnsi, type RunView } from '../../lib/projectCommands'
import { openCommandStream } from '../../lib/sse'
import { actions, getState } from '../../lib/store'
import { writeClipboard } from '../../lib/hooks'
import { errMsg } from '../../lib/errors'
import { Button, IconButton, Spinner } from '../ui'
import { PanelFailed, PanelNoSession, RowsSkeleton } from './Bits'
import { useBrainChrome } from './useBrainChrome'
import type { ProjectChanges } from './useProjectChanges'

const note = { fontSize: 13, lineHeight: 1.45, color: C.label2 } as const
const sectionTitle = { fontSize: 13, fontWeight: 700, color: C.label2, letterSpacing: '0.01em' } as const
const linkBtn = { minHeight: 44, padding: '0 4px', border: 'none', background: 'transparent', color: C.tint, fontSize: 13, cursor: 'pointer' } as const
const input = { flex: 1, minWidth: 0, height: 40, padding: '0 12px', border: 'none', borderRadius: R.field, background: C.fill, color: C.label, fontSize: 14, fontFamily: 'inherit' } as const
const mono = { fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace' } as const

export function ProjectRunView({ pc, docked, onSendToChat }: { pc: ProjectChanges; docked: boolean; onSendToChat: (text: string, noticeTitle?: string, noticeMsg?: string) => void }) {
  const t = useT()
  const { registerScroller } = useBrainChrome()
  return (
    <div
      ref={registerScroller}
      className="flex flex-col"
      style={{ flex: 1, minHeight: 0, overflowY: 'auto', gap: 16, paddingBottom: docked ? 4 : 96 }}
    >
      {pc.target
        ? <Runner target={pc.target} onSendToChat={onSendToChat} />
        : <PanelNoSession Icon={Play} desc={t('project.run.empty.noSession')} />}
    </div>
  )
}

function Runner({ target, onSendToChat }: { target: ProjectTarget; onSendToChat: (text: string, noticeTitle?: string, noticeMsg?: string) => void }) {
  const t = useT()
  const tKey = targetKey(target)
  const [data, setData] = useState<ProjectCommandsResponse | null>(null)
  const [loaded, setLoaded] = useState<'loading' | 'ok' | 'failed'>('loading')
  const [tries, setTries] = useState(0)
  // starting: 실행을 눌렀지만 스트림이 아직 알려 주지 않은 명령.
  const [starting, setStarting] = useState<string | null>(null)
  const [view, setView] = useState<RunView>({ running: null, result: null })
  const outputRef = useRef<HTMLPreElement>(null)
  const atBottom = useRef(true)
  const [quick, setQuick] = useState('')
  const [adding, setAdding] = useState(false)
  const [name, setName] = useState('')
  const [cmd, setCmd] = useState('')
  const [stopping, setStopping] = useState(false)
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    let live = true
    projectTargetApi.commands(target)
      .then((r) => {
        if (!live) return
        setData(r)
        setLoaded('ok')
      })
      .catch(() => live && setLoaded('failed'))
    return () => { live = false }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tKey, tries])

  useEffect(() => {
    let latest: RunView = { running: null, result: null }
    let timer: number | undefined
    setView(latest)
    setStarting(null)
    const stream = openCommandStream(projectTargetApi.commandStreamUrl(target), (e) => {
      latest = applyRunEvent(latest, e)
      if (e.type !== 'chunk') setStarting(null)
      // 청크가 몰려와도 화면은 0.1초에 한 번만 다시 그린다.
      timer ??= window.setTimeout(() => { timer = undefined; setView(latest) }, e.type === 'chunk' ? 100 : 0)
    })
    return () => { stream.close(); window.clearTimeout(timer) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tKey])

  const result = view.result
  const running = view.running?.command ?? starting
  const output = stripAnsi(view.running?.output ?? result?.output ?? '')

  // 실행이 끝나면 중지 중 표시를 푼다(렌더 중 동기화).
  if (stopping && running === null) setStopping(false)

  // 사용자가 맨 아래를 보고 있을 때만 새 출력을 따라 내려간다.
  useLayoutEffect(() => {
    const el = outputRef.current
    if (el && atBottom.current) el.scrollTop = el.scrollHeight
  }, [output])

  const notice = (title: string, message?: string) => actions.showNotice({ title, message })

  const run = useCallback(async (command: string) => {
    const c = command.trim()
    if (!c) return
    setStarting(c)
    atBottom.current = true
    try {
      await projectTargetApi.runCommand(target, c)
    } catch (e) {
      setStarting(null)
      notice((e as { status?: number }).status === 409 ? t('project.run.busy') : t('project.run.requestFailed'), (e as Error).message)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tKey])

  const stop = () => {
    if (stopping) return
    setStopping(true)
    void projectTargetApi.cancelCommand(target).catch((e) => {
      setStopping(false)
      notice(t('project.run.stopFailed'), errMsg(e))
    })
  }

  const saveList = async (saved: ProjectCommandItem[]): Promise<boolean> => {
    if (saving) return false
    setSaving(true)
    const before = data
    setData((d) => (d ? { ...d, saved } : d))
    try {
      setData(await projectTargetApi.saveCommands(target, { saved }))
      return true
    } catch {
      setData(before)
      notice(t('project.run.saveFailed'))
      return false
    } finally {
      setSaving(false)
    }
  }

  const copy = (text: string) => {
    void writeClipboard(text).then((ok) => (ok ? notice(t('project.run.copied')) : actions.showError(t('common.copyFailed'))))
  }

  const askAi = (r: ProjectCommandRunResult) => {
    onSendToChat(buildErrorFixPrompt(r, getState().locale), t('project.run.sent'))
  }

  if (loaded === 'loading') {
    return <RowsSkeleton field rows={3} />
  }
  if (loaded === 'failed' || !data) {
    return <PanelFailed title={t('project.run.loadFailed')} onRetry={() => { setLoaded('loading'); setTries((n) => n + 1) }} />
  }

  const busy = running !== null
  const runBtn = (command: string, label: string) =>
    running === command
      ? <IconButton type="button" label={t('project.run.stop')} title={t('project.run.stop')} size={36} color={C.del} lift={false} className="press icon-ghost hit-44" busy={stopping} disabled={stopping} onClick={stop}><Square size={16} /></IconButton>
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
          ? <Button type="button" tone="danger" height={40} busy={stopping} disabled={stopping} onClick={stop}>{t('project.run.stop')}</Button>
          : <Button type="submit" tone="primary" height={40} disabled={busy || !quick.trim()}>{t('project.run.run')}</Button>}
      </form>

      {(busy || result) && (
        <section aria-label={t('project.run.run')} style={{ background: C.cell, borderRadius: R.field, padding: '10px 12px', display: 'flex', flexDirection: 'column', gap: 8 }}>
          <div className="flex items-center" style={{ gap: 8, minHeight: 28 }}>
            {busy ? (
              <>
                <Spinner size={16} thickness={2} />
                <span role="status" style={{ fontSize: 13, fontWeight: 600, color: C.label }}>{t('project.run.running')}</span>
                <Button tone="danger" height={32} fontSize={12.5} paddingX={12} style={{ marginLeft: 'auto' }} busy={stopping} disabled={stopping} onClick={stop}>{t('project.run.stop')}</Button>
              </>
            ) : result && (
              <>
                <span role="status" style={{ fontSize: 13, fontWeight: 700, color: result.cancelled || result.timedOut ? C.attn : result.exitCode === 0 ? C.ok : C.del }}>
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
          {(output || (!busy && result)) && (
            <pre
              ref={outputRef}
              tabIndex={0}
              aria-label={t('project.run.output')}
              onScroll={(e) => { const el = e.currentTarget; atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24 }}
              style={{ ...mono, margin: 0, maxHeight: 280, overflow: 'auto', fontSize: 12, lineHeight: 1.45, color: C.label, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}
            >
              {output || t('project.run.noOutput')}
            </pre>
          )}
          {(busy ? view.running?.truncated : result?.truncated) && <div style={{ ...note, fontSize: 12, color: C.label3 }}>{t('project.run.truncated')}</div>}
          {!busy && result && failed && <Button tone="primary" height={44} fullWidth onClick={() => askAi(result)}>{t('project.run.askAi')}</Button>}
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
              void saveList(next).then((ok) => { if (ok) { setName(''); setCmd(''); setAdding(false) } })
            }}
          >
            <input value={name} readOnly={saving} onChange={(e) => setName(e.target.value)} maxLength={MAX_NAME_CHARS} placeholder={t('project.run.namePlaceholder')} aria-label={t('project.run.namePlaceholder')} style={input} />
            <div className="flex items-center" style={{ gap: 8 }}>
              <input value={cmd} readOnly={saving} onChange={(e) => setCmd(e.target.value)} maxLength={MAX_COMMAND_CHARS} placeholder={t('project.run.commandPlaceholder')} aria-label={t('project.run.commandPlaceholder')} autoCapitalize="off" autoCorrect="off" spellCheck={false} style={{ ...input, ...mono }} />
              <Button type="submit" tone="gray" height={40} busy={saving} disabled={!name.trim() || !cmd.trim() || /[\r\n]/.test(cmd) || isCommandSaved(data.saved, cmd)}>{t('project.run.saveItem')}</Button>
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
                <IconButton type="button" label={t('project.run.delete')} title={t('project.run.delete')} size={36} color={C.label2} lift={false} className="press icon-ghost hit-44" disabled={saving} onClick={() => void saveList(removeSavedCommand(data.saved, x.id))}>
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
                  <IconButton type="button" label={`${t('project.run.saveItem')} ${s.name}`} title={t('project.run.saveItem')} size={36} color={C.label2} lift={false} className="press icon-ghost hit-44" disabled={saving} onClick={() => void saveList(addSavedCommand(data.saved, s.name, s.command))}>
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
