// 설정 > 알림의 외부 출구(웹훅·ntfy). 저장된 비밀값은 다시 받지 않고 저장 여부만 본다.
import { useEffect, useId, useState, type FormEvent, type ReactNode } from 'react'
import type { NotifyChannelName, NotifyChannelsInput, NotifyChannelsView } from '@shared/http'
import { api } from '../../lib/api'
import { errMsg } from '../../lib/errors'
import { useT } from '../../lib/i18n'
import { C, R } from '../../design/tokens'
import { Button, Switch } from '../ui'
import { Group, GroupNote, GroupTitle, LoadFailed, Sep, SkeletonRows } from './parts'
import { rowMin, useNarrow } from './settingsLayout'

type Secret = { value: string; remove: boolean }
const NO_SECRET: Secret = { value: '', remove: false }
type Form = { view: NotifyChannelsView; webhookSecret: Secret; ntfySecret: Secret }

const formOf = (view: NotifyChannelsView): Form => ({ view, webhookSecret: NO_SECRET, ntfySecret: NO_SECRET })
/** 새로 넣은 값, 지우기(''), 유지(undefined) 순. */
const secretOf = (s: Secret) => (s.remove ? '' : s.value || undefined)

export function NotifyChannelsPanel() {
  const t = useT()
  const narrow = useNarrow()
  const [saved, setSaved] = useState<NotifyChannelsView>()
  const [form, setForm] = useState<Form>()
  const [loadFailed, setLoadFailed] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const [busy, setBusy] = useState(false)
  const [status, setStatus] = useState<{ error: boolean; text: string }>()
  const [testing, setTesting] = useState<NotifyChannelName>()
  const [results, setResults] = useState<Partial<Record<NotifyChannelName, { ok: boolean; text: string }>>>({})

  useEffect(() => {
    let alive = true
    setLoadFailed(false)
    api.notifyChannels().then((v) => { if (alive) { setSaved(v); setForm(formOf(v)) } }, () => alive && setLoadFailed(true))
    return () => { alive = false }
  }, [attempt])

  const title = <div style={{ marginTop: 24 }}><GroupTitle>{t('settings.channels.title')}</GroupTitle></div>
  if (loadFailed) return <>{title}<LoadFailed text={t('settings.channels.unavailable')} retryLabel={t('settings.channels.retry')} onRetry={() => setAttempt((n) => n + 1)} /></>
  if (!saved || !form) return <>{title}<SkeletonRows count={3} /></>

  const { webhook, ntfy } = form.view
  const dirty = JSON.stringify(form) !== JSON.stringify(formOf(saved))
  const change = (next: Partial<Form>) => { setForm({ ...form, ...next }); setStatus(undefined); setResults({}) }
  const setWebhook = (patch: Partial<NotifyChannelsView['webhook']>) => change({ view: { ...form.view, webhook: { ...webhook, ...patch } } })
  const setNtfy = (patch: Partial<NotifyChannelsView['ntfy']>) => change({ view: { ...form.view, ntfy: { ...ntfy, ...patch } } })

  const save = async (ev: FormEvent) => {
    ev.preventDefault()
    if (busy || !dirty) return
    setBusy(true)
    setStatus(undefined)
    const { hasSecret: _w, ...w } = webhook
    const { hasSecret: _n, ...n } = ntfy
    const body: NotifyChannelsInput = {
      // 비밀 값을 지우면 짝인 헤더 이름도 함께 지운다.
      webhook: { ...w, secretHeaderName: form.webhookSecret.remove ? '' : w.secretHeaderName.trim(), secretHeaderValue: secretOf(form.webhookSecret) },
      ntfy: { ...n, token: secretOf(form.ntfySecret) },
    }
    try {
      const view = await api.putNotifyChannels(body)
      setSaved(view)
      setForm(formOf(view))
      setStatus({ error: false, text: t('settings.channels.savedDone') })
    } catch (e) {
      setStatus({ error: true, text: errMsg(e) })
    } finally {
      setBusy(false)
    }
  }

  const test = async (channel: NotifyChannelName) => {
    setTesting(channel)
    setResults((r) => ({ ...r, [channel]: undefined }))
    let result: { ok: boolean; text: string }
    try {
      const res = await api.testNotifyChannel(channel)
      result = { ok: res.ok, text: res.ok ? t('settings.channels.testOk') : (res.reason ?? '') }
    } catch (e) {
      result = { ok: false, text: errMsg(e) }
    }
    setResults((r) => ({ ...r, [channel]: result }))
    setTesting(undefined)
  }

  const switchRow = (label: string, on: boolean, onChange: () => void) => (
    <label style={{ display: 'flex', alignItems: 'center', gap: 12, minHeight: rowMin(narrow), padding: '0 16px', cursor: 'pointer' }}>
      <span aria-hidden style={{ flex: 1, minWidth: 0, fontSize: 15, color: C.label }}>{label}</span>
      <Switch className={narrow ? 'hit-44' : undefined} on={on} label={label} onChange={onChange} />
    </label>
  )

  /** 두 출구가 같이 쓰는 아래쪽: 내용 포함 스위치, 시험 전송. */
  const footer = (channel: NotifyChannelName, includeBody: boolean, toggle: () => void, configured: boolean) => {
    const name = t(`settings.channels.${channel}`)
    const why = dirty ? t('settings.channels.testDirty') : configured ? '' : t('settings.channels.testEmpty')
    const result = results[channel]
    return (
      <>
        <Sep />
        {switchRow(t('settings.channels.includeBody'), includeBody, toggle)}
        {includeBody && <p role="alert" style={{ margin: 0, padding: '0 16px 10px', fontSize: 13, lineHeight: 1.45, color: C.del }}>{t('settings.channels.includeBodyWarning')}</p>}
        <Sep />
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 8, padding: '10px 16px' }}>
          <Button type="button" height={narrow ? 44 : 36} disabled={!!why || !!testing} busy={testing === channel} onClick={() => void test(channel)}>
            {t('settings.channels.test', { name })}
          </Button>
          <div aria-live="polite" style={{ fontSize: 13, color: result && !result.ok ? C.del : C.label2, overflowWrap: 'anywhere' }}>{why || result?.text}</div>
        </div>
      </>
    )
  }

  const secretField = (label: string, stored: boolean, secret: Secret, onChange: (next: Secret) => void): ReactNode => (
    <>
      <Field label={label} type="password" value={secret.value} disabled={secret.remove} placeholder={stored ? t('settings.channels.saved') : undefined} onChange={(value) => onChange({ value, remove: false })} />
      {stored && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', padding: '0 16px 10px', fontSize: 13, color: C.label2 }}>
          <Button type="button" height={narrow ? 44 : 30} tone={secret.remove ? 'gray' : 'danger'} onClick={() => onChange({ value: '', remove: !secret.remove })}>
            {t(secret.remove ? 'settings.channels.keepSecret' : 'settings.channels.removeSecret')}
          </Button>
          <span aria-live="polite">{secret.remove ? t('settings.channels.willRemove') : ''}</span>
        </div>
      )}
    </>
  )

  return (
    <form onSubmit={save} noValidate>
      {title}
      <Group>
        {switchRow(t('settings.channels.enable', { name: t('settings.channels.webhook') }), webhook.enabled, () => setWebhook({ enabled: !webhook.enabled }))}
        <Sep />
        <Field label={t('settings.channels.url')} type="url" value={webhook.url} onChange={(url) => setWebhook({ url })} />
        <Field label={t('settings.channels.headerName')} value={webhook.secretHeaderName} onChange={(secretHeaderName) => setWebhook({ secretHeaderName })} />
        {secretField(t('settings.channels.headerValue'), webhook.hasSecret, form.webhookSecret, (webhookSecret) => change({ webhookSecret }))}
        {footer('webhook', webhook.includeBody, () => setWebhook({ includeBody: !webhook.includeBody }), !!saved.webhook.url)}
      </Group>
      <div style={{ marginTop: 16 }}>
        <Group>
          {switchRow(t('settings.channels.enable', { name: t('settings.channels.ntfy') }), ntfy.enabled, () => setNtfy({ enabled: !ntfy.enabled }))}
          <Sep />
          <Field label={t('settings.channels.serverUrl')} type="url" value={ntfy.serverUrl} onChange={(serverUrl) => setNtfy({ serverUrl })} />
          <Field label={t('settings.channels.topic')} value={ntfy.topic} onChange={(topic) => setNtfy({ topic })} />
          {secretField(t('settings.channels.token'), ntfy.hasSecret, form.ntfySecret, (ntfySecret) => change({ ntfySecret }))}
          {footer('ntfy', ntfy.includeBody, () => setNtfy({ includeBody: !ntfy.includeBody }), !!saved.ntfy.topic)}
        </Group>
      </div>
      <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 8, marginTop: 12 }}>
        <Button type="submit" tone="primary" height={narrow ? 44 : 36} disabled={!dirty} busy={busy}>{t('settings.channels.save')}</Button>
        <div role={status?.error ? 'alert' : 'status'} style={{ fontSize: 13, padding: '0 16px', color: status?.error ? C.del : C.label2 }}>{status?.text}</div>
      </div>
      <GroupNote>{t('settings.channels.note')}</GroupNote>
    </form>
  )
}

function Field({ label, value, onChange, type = 'text', disabled, placeholder }: { label: string; value: string; onChange: (v: string) => void; type?: 'text' | 'url' | 'password'; disabled?: boolean; placeholder?: string }) {
  const id = useId()
  const narrow = useNarrow()
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 4, padding: '8px 16px' }}>
      <label htmlFor={id} style={{ fontSize: 15, color: C.label }}>{label}</label>
      <input
        id={id}
        type={type}
        className="group-field"
        autoComplete="off"
        spellCheck={false}
        autoCapitalize="none"
        disabled={disabled}
        placeholder={placeholder}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        style={{ width: '100%', minWidth: 0, height: narrow ? 44 : 36, boxSizing: 'border-box', padding: '0 12px', border: `1px solid ${C.sep}`, borderRadius: R.field, background: C.cell2, fontSize: 15, fontFamily: 'inherit', color: C.label }}
      />
    </div>
  )
}
