// 설정 > AI 서비스의 「외부 ACP 에이전트」. 등록된 목록, 추가 폼, 삭제.
// 오류는 서버가 알려 준 칸 바로 아래에 띄우고, 추가·삭제 뒤에는 서비스 목록을 다시 받아 새 세션 창에 바로 나오게 한다.
import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { Plus } from 'lucide-react'
import type { CustomAcpAgent } from '@shared/http'
import { api } from '../../lib/api'
import { errMsg } from '../../lib/errors'
import { useT } from '../../lib/i18n'
import { actions } from '../../lib/store'
import { C, FONT, R } from '../../design/tokens'
import { Button, Collapse } from '../ui'
import { Group, GroupNote, GroupTitle, LoadFailed, Sep, SkeletonRows, TextRow } from './parts'
import { rowMin, useNarrow } from './settingsLayout'

type Key = 'name' | 'id' | 'command' | 'args' | 'terminalArgs'
const EMPTY: Record<Key, string> = { name: '', id: '', command: '', args: '', terminalArgs: '' }
// 서버 오류 코드 → 고칠 칸. 여기 없는 오류는 폼 아래에 보인다.
const FIELD_OF: Record<string, Key> = { nameInvalid: 'name', idInvalid: 'id', duplicate: 'id', commandInvalid: 'command', argsInvalid: 'args' }
// 글꼴이 '--'를 한 글자로 합치면 앞의 띄어쓰기가 사라져 보인다.
const MONO = { fontFamily: FONT.mono, fontVariantLigatures: 'none' } as const
const ID_PREFIX = 'acp:'
const lines = (text: string) => text.split('\n').map((l) => l.trim()).filter(Boolean)

export function CustomAcpPanel({ onChanged }: { onChanged: () => void }) {
  const t = useT()
  const narrow = useNarrow()
  const formId = useId()
  const [agents, setAgents] = useState<CustomAcpAgent[] | 'loading' | 'failed'>('loading')
  const [attempt, setAttempt] = useState(0)
  const [open, setOpen] = useState(false)
  const [status, setStatus] = useState('')
  useEffect(() => {
    let alive = true
    api.customAcpAgents().then((r) => alive && setAgents(r.agents), () => alive && setAgents('failed'))
    return () => { alive = false }
  }, [attempt])

  // 목록을 다시 받을 때까지 기다려야 창과 폼의 진행 표시가 목록과 함께 끝난다.
  const changed = async (text: string) => {
    void actions.loadProviders()
    onChanged()
    try { setAgents((await api.customAcpAgents()).agents) } catch { setAgents('failed') }
    setStatus(text)
  }
  const remove = (a: CustomAcpAgent) =>
    actions.showConfirm({
      title: t('settings.acp.deleteTitle'),
      message: t('settings.acp.deleteMessage', { name: a.displayName }),
      confirmLabel: t('settings.acp.delete'),
      onConfirm: async () => {
        await api.deleteCustomAcpAgent(a.id)
        await changed(t('settings.acp.removed', { name: a.displayName }))
      },
    })

  return (
    <div style={{ marginTop: 24 }}>
      <GroupTitle>{t('settings.acp.title')}</GroupTitle>
      {agents === 'loading' ? <SkeletonRows count={1} /> : agents === 'failed' ? (
        <LoadFailed text={t('settings.acp.failed')} retryLabel={t('settings.devices.retry')} onRetry={() => { setAgents('loading'); setAttempt((n) => n + 1) }} />
      ) : (
        <Group>
          {agents.map((a) => (
            <div key={a.id}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 12, minHeight: rowMin(narrow), padding: '8px 16px', boxSizing: 'border-box' }}>
                <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 2 }}>
                  <span style={{ fontSize: 15, color: C.label, overflowWrap: 'anywhere' }}>{a.displayName}</span>
                  <span style={{ ...MONO, fontSize: 13, color: C.label2, overflowWrap: 'anywhere', userSelect: 'text' }}>{a.id}</span>
                  <span style={{ ...MONO, fontSize: 13, color: C.label2, overflowWrap: 'anywhere', userSelect: 'text' }}>{[a.command, ...a.args].join(' ')}</span>
                </div>
                <Button tone="danger" height={narrow ? 44 : 30} aria-label={t('settings.acp.deleteLabel', { name: a.displayName })} onClick={() => remove(a)}>{t('settings.acp.delete')}</Button>
              </div>
              <Sep />
            </div>
          ))}
          {!open && (
            <TextRow color={C.tint} expanded={false} onClick={() => { setStatus(''); setOpen(true) }}>
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}><Plus size={16} aria-hidden />{t('settings.acp.add')}</span>
            </TextRow>
          )}
          <Collapse open={open} id={formId}>
            <AddForm onCancel={() => setOpen(false)} onAdded={async (a) => { await changed(t('settings.acp.added', { name: a.displayName })); setOpen(false) }} />
          </Collapse>
        </Group>
      )}
      <p role="status" style={{ margin: status ? '8px 0 0' : 0, padding: '0 16px', fontSize: 13, color: C.label2 }}>{status}</p>
      <GroupNote>{t('settings.acp.note')}</GroupNote>
    </div>
  )
}

function AddForm({ onCancel, onAdded }: { onCancel: () => void; onAdded: (a: CustomAcpAgent) => Promise<void> }) {
  const t = useT()
  const narrow = useNarrow()
  const [v, setV] = useState(EMPTY)
  const [error, setError] = useState<{ field?: Key; text: string } | null>(null)
  const [busy, setBusy] = useState(false)
  const form = useRef<HTMLFormElement>(null)
  const ready = !!(v.name.trim() && v.id.trim() && v.command.trim())
  const field = (key: Key) => ({
    name: key,
    value: v[key],
    error: error?.field === key ? error.text : undefined,
    onChange: (value: string) => { setV((prev) => ({ ...prev, [key]: value })); if (error?.field === key) setError(null) },
  })
  const submit = async (ev: FormEvent) => {
    ev.preventDefault()
    if (!ready || busy) return
    setBusy(true)
    setError(null)
    try {
      const terminalArgs = lines(v.terminalArgs)
      await onAdded(await api.addCustomAcpAgent({
        id: ID_PREFIX + v.id.trim(),
        displayName: v.name.trim(),
        command: v.command.trim(),
        args: lines(v.args),
        ...(terminalArgs.length ? { terminalArgs } : {}),
      }))
    } catch (e) {
      const at = FIELD_OF[(e as { code?: string })?.code ?? '']
      setError({ field: at, text: errMsg(e) })
      if (at) form.current?.querySelector<HTMLElement>(`[name="${at}"]`)?.focus()
    } finally {
      setBusy(false)
    }
  }
  const h = narrow ? 44 : 36
  return (
    <form ref={form} onSubmit={submit} noValidate style={{ padding: '8px 0 12px' }} onKeyDown={(ev) => { if (ev.key === 'Escape') { ev.stopPropagation(); if (!busy) onCancel() } }}>
      <Field label={t('settings.acp.name')} autoFocus {...field('name')} />
      <Field label={t('settings.acp.id')} hint={t('settings.acp.idHint')} prefix={ID_PREFIX} mono {...field('id')} />
      <Field label={t('settings.acp.command')} hint={t('settings.acp.commandHint')} mono {...field('command')} />
      <Field label={t('settings.acp.args')} hint={t('settings.acp.argsHint')} mono rows={3} {...field('args')} />
      <Field label={t('settings.acp.terminalArgs')} hint={t('settings.acp.terminalArgsHint', { token: '{sessionId}' })} mono rows={2} {...field('terminalArgs')} />
      {error && !error.field && <p role="alert" style={{ margin: '4px 0 0', padding: '0 16px', fontSize: 13, color: C.del }}>{error.text}</p>}
      <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, padding: '8px 16px 0' }}>
        <Button type="button" height={h} disabled={busy} onClick={onCancel}>{t('settings.acp.cancel')}</Button>
        <Button type="submit" tone="primary" height={h} disabled={!ready} busy={busy}>{t('settings.acp.add')}</Button>
      </div>
    </form>
  )
}

function Field({ label, hint, error, name, value, onChange, prefix, mono, rows, autoFocus }: { label: string; hint?: string; error?: string; name: string; value: string; onChange: (v: string) => void; prefix?: ReactNode; mono?: boolean; rows?: number; autoFocus?: boolean }) {
  const id = useId()
  const narrow = useNarrow()
  const props = {
    id, name, value, autoFocus,
    className: 'group-field',
    autoComplete: 'off',
    autoCapitalize: 'none',
    spellCheck: false,
    'aria-invalid': !!error || undefined,
    'aria-describedby': error ? `${id}-err` : hint ? `${id}-hint` : undefined,
    onChange: (e: { target: { value: string } }) => onChange(e.target.value),
    style: { flex: 1, width: '100%', minWidth: 0, boxSizing: 'border-box', border: `1px solid ${C.sep}`, borderRadius: R.field, background: C.cell2, fontSize: 15, color: C.label, ...(mono ? MONO : { fontFamily: 'inherit' }) } as const,
  }
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 4, padding: '8px 16px' }}>
      <label htmlFor={id} style={{ fontSize: 15, color: C.label }}>{label}</label>
      {rows
        ? <textarea {...props} rows={rows} style={{ ...props.style, padding: '8px 12px', lineHeight: 1.45, resize: 'vertical' }} />
        : (
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            {prefix && <span style={{ ...MONO, fontSize: 15, color: C.label2 }}>{prefix}</span>}
            <input {...props} type="text" style={{ ...props.style, height: narrow ? 44 : 36, padding: '0 12px' }} />
          </div>
        )}
      {error && <p id={`${id}-err`} role="alert" style={{ margin: 0, fontSize: 13, color: C.del }}>{error}</p>}
      {hint && !error && <p id={`${id}-hint`} style={{ margin: 0, fontSize: 13, lineHeight: 1.45, color: C.label2 }}>{hint}</p>}
    </div>
  )
}
