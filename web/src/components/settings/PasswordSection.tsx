// 설정 > 계정과 보안의 「보안」 묶음. 비밀번호 로그인 모드일 때만 보인다(서버가 알려 준 로그인 방식으로 판단).
import { useEffect, useId, useRef, useState, type FormEvent } from 'react'
import { api } from '../../lib/api'
import { useT } from '../../lib/i18n'
import { validatePasswordForm, type PasswordField, type PasswordFormError } from '../../lib/passwordForm'
import { C, R } from '../../design/tokens'
import { Button, EmptyState } from '../ui'
import { actions, getState } from '../../lib/store'
import { Group, GroupNote, GroupTitle, LoadFailed, Sep, SkeletonRows, TextRow } from './parts'
import { rowMin, useNarrow } from './settingsLayout'

const FIELDS: readonly { field: PasswordField; label: string; autoComplete: string }[] = [
  { field: 'current', label: 'settings.password.current', autoComplete: 'current-password' },
  { field: 'next', label: 'settings.password.next', autoComplete: 'new-password' },
  { field: 'confirm', label: 'settings.password.confirm', autoComplete: 'new-password' },
]

export function PasswordSection() {
  const t = useT()
  const narrow = useNarrow()
  const id = useId()
  const [mode, setMode] = useState<'loading' | 'hidden' | 'password' | 'failed'>('loading')
  const [values, setValues] = useState<Record<PasswordField, string>>({ current: '', next: '', confirm: '' })
  const [error, setError] = useState<{ field: PasswordField; text: string } | null>(null)
  const [busy, setBusy] = useState(false)
  const [done, setDone] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const refs = useRef<Record<PasswordField, HTMLInputElement | null>>({ current: null, next: null, confirm: null })

  useEffect(() => {
    let alive = true
    api.systemInfo().then((r) => alive && setMode(r.authMode === 'password' ? 'password' : 'hidden'), () => alive && setMode('failed'))
    return () => { alive = false }
  }, [attempt])
  // 비밀번호 로그인이 아니면 칸이 텅 비므로 안내 한 줄을 둔다.
  if (mode === 'hidden') return <EmptyState title={t('settings.account.empty')} color={C.label2} />
  if (mode === 'loading') {
    return (
      <section>
        <GroupTitle>{t('settings.section.security')}</GroupTitle>
        <SkeletonRows count={3} />
      </section>
    )
  }
  if (mode === 'failed') {
    return (
      <section>
        <GroupTitle>{t('settings.section.security')}</GroupTitle>
        <LoadFailed text={t('settings.info.failed')} retryLabel={t('settings.devices.retry')} onRetry={() => { setMode('loading'); setAttempt((n) => n + 1) }} />
      </section>
    )
  }

  const fail = (field: PasswordField, text: string) => {
    setError({ field, text })
    refs.current[field]?.focus()
  }

  const requestLogout = () => actions.showConfirm({
    tone: 'neutral',
    title: t('settings.logout.confirm.title'),
    message: t('settings.logout.confirm.body'),
    confirmLabel: t('settings.logout.action'),
    onConfirm: async () => {
      // 로그아웃한 기기로 알림이 계속 가지 않게, 로그인이 살아 있을 때 구독부터 지운다.
      if (getState().pushEnabled) await actions.disablePush()
      await api.logout()
      window.location.reload()
    },
  })

  async function onSubmit(e: FormEvent) {
    e.preventDefault()
    if (busy) return
    setDone(false)
    const bad: PasswordFormError | null = validatePasswordForm(values)
    if (bad) return fail(bad.field, t(`settings.password.err.${bad.code}`))
    setError(null)
    setBusy(true)
    try {
      await api.changePassword(values.current, values.next)
      void actions.refreshPushState() // 새 로그인 자격으로 이 기기의 알림 구독을 다시 등록
      setValues({ current: '', next: '', confirm: '' })
      setDone(true)
    } catch (err) {
      const status = (err as { status?: number } | null)?.status
      if (status === 403) fail('current', t('settings.password.err.wrong'))
      else if (status === 429) fail('current', t('settings.password.err.locked'))
      else fail('current', t('settings.password.err.failed'))
    } finally {
      setBusy(false)
    }
  }

  return (
    <section>
      <GroupTitle>{t('settings.section.security')}</GroupTitle>
      <form onSubmit={onSubmit} noValidate>
        <Group>
          {FIELDS.map(({ field, label, autoComplete }, i) => {
            const invalid = error?.field === field
            return (
              <div key={field}>
                {i > 0 && <Sep />}
                <label style={{ display: 'flex', alignItems: 'center', gap: 12, minHeight: rowMin(narrow), padding: '0 16px' }}>
                  <span style={{ flexShrink: 0, width: narrow ? 120 : 140, fontSize: 15, color: C.label }}>{t(label)}</span>
                  <input
                    ref={(el) => { refs.current[field] = el }}
                    className="group-field"
                    type="password"
                    name={field === 'current' ? 'current-password' : 'new-password'}
                    autoComplete={autoComplete}
                    value={values[field]}
                    onChange={(ev) => setValues((v) => ({ ...v, [field]: ev.target.value }))}
                    aria-invalid={invalid || undefined}
                    aria-describedby={[field === 'next' && `${id}-note`, invalid && `${id}-error`].filter(Boolean).join(' ') || undefined}
                    style={{ flex: 1, minWidth: 0, height: 36, boxSizing: 'border-box', padding: '0 10px', border: `1px solid ${invalid ? C.del : C.sep}`, borderRadius: R.field, background: C.cell2, fontSize: 15, fontFamily: 'inherit', color: C.label, textAlign: 'right' }}
                  />
                </label>
              </div>
            )
          })}
        </Group>
        {error && (
          <p id={`${id}-error`} role="alert" style={{ margin: '8px 0 0', padding: '0 16px', fontSize: 13, color: C.del }}>{error.text}</p>
        )}
        <p role="status" style={{ margin: done ? '8px 0 0' : 0, padding: '0 16px', fontSize: 13, color: C.label2 }}>{done ? t('settings.password.done') : ''}</p>
        <div style={{ padding: '12px 16px 0' }}>
          <Button type="submit" tone="primary" fullWidth busy={busy}>
            {t('settings.password.submit')}
          </Button>
        </div>
      </form>
      <p id={`${id}-note`} style={{ fontSize: 13, color: C.label2, lineHeight: 1.45, margin: '8px 0 0', padding: '0 16px' }}>{t('settings.password.note')}</p>
      <GroupNote><span style={{ whiteSpace: 'pre-line', overflowWrap: 'anywhere' }}>{t('settings.password.forgot')}</span></GroupNote>
      {/* 이 버튼은 주 서버에서 로그아웃한다. 원격 서버의 설정에서는 뜻이 달라 보이므로 그리지 않는다. */}
      {!getState().activeRemoteId && <div style={{ marginTop: 24 }}>
        <Group>
          <TextRow onClick={requestLogout}>{t('settings.logout.action')}</TextRow>
        </Group>
        <GroupNote>{t('settings.logout.note')}</GroupNote>
      </div>}
    </section>
  )
}
