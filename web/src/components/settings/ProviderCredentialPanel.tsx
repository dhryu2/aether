// 설정 > AI 서비스에서 서비스 줄을 펼치면 그 아래에 그리는 인증 방식 선택(구독 | API 키).
// 서버가 알려 준 지원 방식 목록만 보고 그린다. provider 이름으로 나누지 않는다.
import { useId, useState, type FormEvent } from 'react'
import { Check } from 'lucide-react'
import type { CredentialMode, CredentialState } from '@shared/http'
import { api } from '../../lib/api'
import { useT } from '../../lib/i18n'
import { actions } from '../../lib/store'
import { errMsg } from '../../lib/errors'
import { C, R } from '../../design/tokens'
import { Button, Spinner } from '../ui'
import { rowMin, useNarrow } from './settingsLayout'

export function ProviderCredentialPanel({ providerId, name, state, onChange }: { providerId: string; name: string; state: CredentialState; onChange: (next: CredentialState) => void }) {
  const t = useT()
  const narrow = useNarrow()
  const id = useId()
  // 키 없이 API 키를 고르면 선택 표시는 바로 옮기되, 서버 방식은 키를 저장할 때 바뀐다.
  const [pending, setPending] = useState<CredentialMode | null>(null)
  const [editing, setEditing] = useState(false) // 저장된 키를 바꾸는 중
  const [value, setValue] = useState('')
  const [busy, setBusy] = useState(false)
  const [switchingMode, setSwitchingMode] = useState<CredentialMode | null>(null)
  const [error, setError] = useState('')
  const hasKey = !!state.apiKeyHint
  const shown = pending ?? state.current
  const showForm = shown === 'api_key' && (!hasKey || editing)

  const reset = () => { setPending(null); setEditing(false); setValue(''); setError('') }
  const pick = async (mode: CredentialMode) => {
    if (mode === shown || switchingMode) return
    reset()
    if (mode === 'api_key' && !hasKey) { setPending('api_key'); return }
    if (mode === state.current) return // 저장 전 선택을 되돌린 것뿐이다.
    setSwitchingMode(mode)
    try {
      onChange(await api.putCredentialMode(providerId, mode))
    } catch (e) {
      actions.showError(errMsg(e))
    } finally {
      setSwitchingMode(null)
    }
  }
  const save = async (ev: FormEvent) => {
    ev.preventDefault()
    if (!value.trim() || busy) return
    setBusy(true)
    setError('')
    try {
      onChange(await api.putCredentialKey(providerId, value.trim()))
      reset()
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
      onConfirm: async () => {
        onChange(await api.deleteCredentialKey(providerId))
      },
    })

  const btnH = narrow ? 44 : 30
  return (
    <div>
      <Sep />
      <div role="radiogroup" aria-label={t('settings.cred.groupTitle', { name })}>
        {state.modes.map((m, i) => (
          <div key={m}>
            {i > 0 && <Sep />}
            <button
              type="button"
              role="radio"
              aria-checked={shown === m}
              aria-busy={switchingMode === m || undefined}
              disabled={!!switchingMode}
              onClick={() => void pick(m)}
              className="press-row"
              style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, width: '100%', minHeight: rowMin(narrow), padding: `0 16px 0 ${INDENT}px`, border: 'none', background: 'transparent', cursor: switchingMode ? 'progress' : 'pointer', opacity: switchingMode && switchingMode !== m ? 0.55 : undefined, textAlign: 'left', font: 'inherit', fontSize: 15, color: C.label }}
            >
              <span>{t(m === 'api_key' ? 'settings.cred.apiKey' : 'settings.cred.subscription')}</span>
              {switchingMode === m ? (
                <Spinner size={15} thickness={2} style={{ flexShrink: 0 }} />
              ) : (
                shown === m && <Check aria-hidden size={17} strokeWidth={2.5} style={{ color: C.tint, flexShrink: 0 }} />
              )}
            </button>
          </div>
        ))}
      </div>
      {shown === 'api_key' && hasKey && !editing && (
        <>
          <Sep />
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, minHeight: rowMin(narrow), padding: `6px 16px 6px ${INDENT}px`, fontSize: 15 }}>
            <span style={{ flex: 1, minWidth: 0, color: C.label2 }}>
              {t('settings.cred.saved')} <span className="tabular-nums" style={{ color: C.label }}>…{state.apiKeyHint}</span>
            </span>
            <Button height={btnH} onClick={() => setEditing(true)}>{t('settings.cred.replace')}</Button>
            <Button tone="danger" height={btnH} onClick={remove}>{t('settings.cred.delete')}</Button>
          </div>
        </>
      )}
      {showForm && (
        <>
          <Sep />
          <form onSubmit={save} noValidate style={{ padding: `8px 16px 10px ${INDENT}px` }}>
            <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
              <input
                type="password"
                className="sheet-field"
                name="provider-api-key"
                autoComplete="off"
                spellCheck={false}
                autoFocus
                value={value}
                aria-label={t('settings.cred.keyLabel')}
                placeholder={t('settings.cred.keyHint')}
                onChange={(ev) => setValue(ev.target.value)}
                onKeyDown={(ev) => { if (ev.key === 'Escape' && editing) { ev.stopPropagation(); reset() } }}
                aria-invalid={!!error || undefined}
                aria-describedby={error ? `${id}-err` : undefined}
                style={{ flex: 1, minWidth: 0, boxSizing: 'border-box', height: btnH + 2, padding: '0 10px', border: `1px solid ${error ? C.del : C.sep}`, borderRadius: R.field, background: 'transparent', fontSize: 15, fontFamily: 'inherit', color: C.label }}
              />
              {editing && <Button type="button" height={btnH} onClick={reset}>{t('settings.cred.cancel')}</Button>}
              <Button type="submit" tone="primary" height={btnH} disabled={!value.trim()} busy={busy}>{t('settings.cred.save')}</Button>
            </div>
            {error && <p id={`${id}-err`} role="alert" style={{ margin: '6px 0 0', fontSize: 13, color: C.del }}>{error}</p>}
          </form>
        </>
      )}
      <p style={{ margin: 0, padding: `4px 16px 12px ${INDENT}px`, fontSize: 13, lineHeight: 1.45, color: C.label2 }}>{t('settings.cred.note')}</p>
    </div>
  )
}

// 펼친 내용은 서비스 줄보다 한 단 들여 써서 그 서비스에 속한 설정으로 보이게 한다.
const INDENT = 32
const Sep = () => <div aria-hidden style={{ height: 1, marginLeft: INDENT, background: C.sepSoft }} />
