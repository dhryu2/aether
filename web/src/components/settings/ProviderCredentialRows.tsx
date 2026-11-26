// 설정 > AI 서비스에서 provider 줄 아래에 그리는 인증 방식 선택(구독 | API 키).
// 서버가 알려 준 지원 방식 목록만 보고 그린다. provider 이름으로 나누지 않는다.
import { useId, useState, type FormEvent } from 'react'
import type { CredentialMode, CredentialState } from '@shared/http'
import { api } from '../../lib/api'
import { useT } from '../../lib/i18n'
import { actions } from '../../lib/store'
import { errMsg } from '../../lib/errors'
import { C, R } from '../../design/tokens'
import { Button, SegmentedControl } from '../ui'
import { Sep, ValueRow } from './parts'
import { rowMin, useNarrow } from './settingsLayout'

export function ProviderCredentialRows({ providerId, state, onChange }: { providerId: string; state: CredentialState; onChange: (next: CredentialState) => void }) {
  const t = useT()
  const narrow = useNarrow()
  const id = useId()
  const [open, setOpen] = useState(false) // 키 입력칸이 펼쳐졌는가
  const [value, setValue] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const hasKey = !!state.apiKeyHint

  const pick = (mode: CredentialMode) => {
    if (mode === state.current && !open) return
    // 저장된 키가 없으면 방식은 그대로 두고 입력칸만 연다. 키를 저장하는 순간 방식이 바뀐다.
    if (mode === 'api_key' && !hasKey) { setOpen(true); return }
    setOpen(false)
    setError('')
    void api.putCredentialMode(providerId, mode).then(onChange, (e) => actions.showError(errMsg(e)))
  }
  const save = async (ev: FormEvent) => {
    ev.preventDefault()
    if (!value || busy) return
    setBusy(true)
    setError('')
    try {
      onChange(await api.putCredentialKey(providerId, value.trim()))
      setValue('')
      setOpen(false)
    } catch (e) {
      setError(errMsg(e))
    } finally {
      setBusy(false)
    }
  }
  const remove = () =>
    actions.showConfirm({
      title: t('settings.cred.deleteTitle'),
      message: t('settings.cred.deleteMessage'),
      confirmLabel: t('settings.cred.delete'),
      onConfirm: () => void api.deleteCredentialKey(providerId).then(onChange, (e) => actions.showError(errMsg(e))),
    })

  return (
    <>
      <Sep />
      <div style={{ display: 'flex', alignItems: 'center', gap: 12, minHeight: rowMin(narrow), padding: '6px 16px' }}>
        <span id={`${id}-mode`} style={{ flexShrink: 0, fontSize: 15, color: C.label }}>{t('settings.cred.mode')}</span>
        <div role="group" aria-labelledby={`${id}-mode`} style={{ flex: 1, minWidth: 0 }}>
          <SegmentedControl<CredentialMode>
            fullWidth
            size="compact"
            itemHeight={narrow ? 44 : undefined}
            items={state.modes.map((m) => ({ value: m, label: t(m === 'api_key' ? 'settings.cred.apiKey' : 'settings.cred.subscription') }))}
            value={state.current}
            onChange={pick}
            style={{ width: '100%' }}
          />
        </div>
      </div>
      {hasKey && !open && (
        <>
          <Sep />
          <ValueRow label={t('settings.cred.keyLabel')} value={`…${state.apiKeyHint}`} />
          <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', padding: '0 16px 10px' }}>
            <Button height={narrow ? 44 : 34} onClick={() => setOpen(true)}>{t('settings.cred.replace')}</Button>
            <Button tone="danger" height={narrow ? 44 : 34} onClick={remove}>{t('settings.cred.delete')}</Button>
          </div>
        </>
      )}
      {open && (
        <>
          <Sep />
          <form onSubmit={save} noValidate style={{ padding: '10px 16px 12px' }}>
            <label htmlFor={`${id}-key`} style={{ display: 'block', fontSize: 15, color: C.label, marginBottom: 6 }}>{t('settings.cred.keyLabel')}</label>
            <input
              id={`${id}-key`}
              type="password"
              name="provider-api-key"
              autoComplete="off"
              spellCheck={false}
              value={value}
              placeholder={t('settings.cred.keyHint')}
              onChange={(ev) => setValue(ev.target.value)}
              aria-invalid={!!error || undefined}
              aria-describedby={error ? `${id}-err` : undefined}
              className={narrow ? 'hit-44' : undefined}
              style={{ width: '100%', boxSizing: 'border-box', height: narrow ? 44 : 36, padding: '0 12px', border: `1px solid ${error ? C.del : C.sep}`, borderRadius: R.field, background: 'transparent', fontSize: 15, fontFamily: 'inherit', color: C.label }}
            />
            {error && <p id={`${id}-err`} role="alert" style={{ margin: '6px 0 0', fontSize: 13, color: C.del }}>{error}</p>}
            <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', marginTop: 10 }}>
              <Button type="button" height={narrow ? 44 : 34} onClick={() => { setOpen(false); setValue(''); setError('') }}>{t('settings.cred.cancel')}</Button>
              <Button type="submit" tone="primary" height={narrow ? 44 : 34} disabled={!value || busy}>{busy ? t('settings.cred.saving') : t('settings.cred.save')}</Button>
            </div>
          </form>
        </>
      )}
    </>
  )
}
