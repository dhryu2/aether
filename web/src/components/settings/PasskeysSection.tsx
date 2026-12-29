// 설정 > 계정과 보안의 「패스키」 묶음. 비밀번호 로그인 모드일 때만 보인다(DevicesSection과 같은 판단).
// 패스키는 비밀번호를 대신하지 않고 함께 쓴다. 등록·삭제는 서버가 재확인을 요구하면 api.ts가 창을 띄운다.
import { useEffect, useState } from 'react'
import type { PasskeyItem, PasskeyStatusResponse } from '@shared/http'
import { api } from '../../lib/api'
import { fmtMonthDay, relTime } from '../../lib/format'
import { useT } from '../../lib/i18n'
import { actions, useStoreSelector } from '../../lib/store'
import { createPasskey, isPasskeyCancel, passkeySupported } from '../../lib/webauthn'
import { C } from '../../design/tokens'
import { KeyRound } from 'lucide-react'
import { Button, Notice, NOTICE_TONE } from '../ui'
import { fieldStyle } from '../newSession/fieldStyle'
import { Group, GroupNote, GroupTitle, LoadFailed, Sep, SkeletonRows } from './parts'
import { rowMin, useNarrow } from './settingsLayout'

const NAME_MAX = 60

type View =
  | { phase: 'loading' }
  | { phase: 'hidden' }
  | { phase: 'failed' }
  | { phase: 'ready'; passkeys: PasskeyItem[]; status: PasskeyStatusResponse }

export function PasskeysSection() {
  const t = useT()
  const narrow = useNarrow()
  const [view, setView] = useState<View>({ phase: 'loading' })
  const [attempt, setAttempt] = useState(0)
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const remote = useStoreSelector((s) => !!s.activeRemoteId)

  useEffect(() => {
    if (remote) return
    let alive = true
    api.systemInfo()
      .then((r) => (r.authMode === 'password'
        ? Promise.all([api.passkeys(), api.passkeyStatus()]).then(([l, status]) => ({ phase: 'ready', passkeys: l.passkeys, status }) as View)
        : ({ phase: 'hidden' }) as View))
      .then((v) => alive && setView(v), () => alive && setView({ phase: 'failed' }))
    return () => { alive = false }
  }, [attempt, remote])

  // 패스키는 접속 주소에 묶여 있어 중계로는 등록할 수 없다.
  if (remote) {
    return (
      <section style={{ marginTop: 24 }}>
        <GroupTitle>{t('settings.passkeys.title')}</GroupTitle>
        <GroupNote>{t('settings.passkeys.remote')}</GroupNote>
      </section>
    )
  }
  if (view.phase === 'hidden') return null
  if (view.phase === 'loading') {
    return (
      <section style={{ marginTop: 24 }}>
        <GroupTitle>{t('settings.passkeys.title')}</GroupTitle>
        <SkeletonRows count={2} />
      </section>
    )
  }
  if (view.phase === 'failed') {
    return (
      <section style={{ marginTop: 24 }}>
        <GroupTitle>{t('settings.passkeys.title')}</GroupTitle>
        <LoadFailed text={t('settings.passkeys.failed')} retryLabel={t('settings.passkeys.retry')} onRetry={() => { setView({ phase: 'loading' }); setAttempt((n) => n + 1) }} />
      </section>
    )
  }

  const { passkeys, status } = view
  const canAdd = passkeySupported() && status.supportedOrigin
  const reload = () => api.passkeys().then((r) => setView({ ...view, passkeys: r.passkeys }), () => setView({ phase: 'failed' }))

  const remove = (p: PasskeyItem) => actions.showConfirm({
    tone: 'danger',
    title: p.name,
    message: t('settings.passkeys.confirm.body', { name: p.name }),
    confirmLabel: t('settings.passkeys.delete'),
    onConfirm: async () => {
      await api.deletePasskey(p.id)
      await reload()
    },
  })

  async function add() {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      const { challengeId, options } = await api.passkeyRegisterOptions(name.trim() || undefined)
      const credential = await createPasskey(options)
      await api.passkeyRegisterVerify({ challengeId, credential })
      setName('')
      await reload()
    } catch (e) {
      if (!isPasskeyCancel(e)) {
        const code = (e as { code?: string } | null)?.code
        setError(code === 'passkey_limit' ? t('settings.passkeys.limit')
          : code === 'passkey_unsupported_origin' ? t('settings.passkeys.unsupported')
            : t('settings.passkeys.addFailed'))
      }
    } finally {
      setBusy(false)
    }
  }

  return (
    <section style={{ marginTop: 24 }}>
      <GroupTitle>{t('settings.passkeys.title')}</GroupTitle>
      {passkeys.length > 0 && (
        <Group>
          {passkeys.map((p, i) => (
            <div key={p.id}>
              {i > 0 && <Sep />}
              <div style={{ display: 'flex', alignItems: 'center', gap: 12, minHeight: rowMin(narrow), padding: '8px 16px' }}>
                <KeyRound size={16} aria-hidden style={{ color: C.label2, flexShrink: 0 }} />
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontSize: 15, color: C.label, overflowWrap: 'anywhere' }}>{p.name}</div>
                  <div style={{ marginTop: 2, fontSize: 13, color: C.label2 }}>
                    {p.lastUsedAt
                      ? t('settings.passkeys.meta', { day: fmtMonthDay(p.createdAt), seen: relTime(p.lastUsedAt) })
                      : t('settings.passkeys.metaNoUse', { day: fmtMonthDay(p.createdAt) })}
                  </div>
                </div>
                <Button type="button" tone="gray" height={narrow ? 44 : 32} paddingX={14} fontSize={14} onClick={() => remove(p)}>{t('settings.passkeys.delete')}</Button>
              </div>
            </div>
          ))}
        </Group>
      )}
      <GroupNote>{passkeys.length === 0 ? t('settings.passkeys.empty') : t('settings.passkeys.note')}</GroupNote>
      {canAdd ? (
        <div style={{ padding: '16px 16px 0', display: 'flex', flexDirection: 'column', gap: 8 }}>
          <label style={{ display: 'block', fontSize: 13, color: C.label2 }}>
            {t('settings.passkeys.nameLabel')}
            <input
              className="sheet-field"
              type="text"
              value={name}
              maxLength={NAME_MAX}
              disabled={busy}
              placeholder={t('settings.passkeys.namePlaceholder')}
              onChange={(e) => setName(e.target.value)}
              style={{ ...fieldStyle(), height: 44, padding: '0 16px', marginTop: 6 }}
            />
          </label>
          {error && <p role="alert" style={{ margin: 0, fontSize: 13, color: C.del }}>{error}</p>}
          <Button type="button" tone="primary" fullWidth height={44} busy={busy} onClick={() => void add()}>
            <KeyRound size={16} />
            {t('settings.passkeys.add')}
          </Button>
        </div>
      ) : (
        <div style={{ padding: '16px 16px 0' }}>
          <Notice {...NOTICE_TONE.warn} fontSize={13}>{t('settings.passkeys.unsupported')}</Notice>
        </div>
      )}
    </section>
  )
}
