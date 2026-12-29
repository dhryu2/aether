// 고위험 작업 전 비밀번호 재확인 창. lib/reauth.ts가 열고 닫는다.
//   Enter = 확인, Esc·막 클릭 = 취소. 틀리면 칸을 비우고 다시 초점을 준다.
import { useId, useRef, useState, useSyncExternalStore, type FormEvent, type RefObject } from 'react'
import { KeyRound } from 'lucide-react'
import { api } from '../../lib/api'
import { useT } from '../../lib/i18n'
import { useStoreSelector } from '../../lib/store'
import { isReauthOpen, resolveReauth, subscribeReauth } from '../../lib/reauth'
import { swallowEnter } from '../../lib/questionnaire'
import { usePasskeyAvailable } from '../../lib/usePasskeyAvailable'
import { getPasskey, isPasskeyCancel } from '../../lib/webauthn'
import { C, Z } from '../../design/tokens'
import { Button, ModalCard, ModalShell } from '../ui'
import { useModalFrame } from '../ui/useModalFrame'
import { fieldStyle } from '../newSession/fieldStyle'

export function ReauthModal() {
  const open = useSyncExternalStore(subscribeReauth, isReauthOpen)
  return open ? <ReauthWindow /> : null
}

function ReauthWindow() {
  const inputRef = useRef<HTMLInputElement>(null)
  const cancel = () => resolveReauth(false)
  return (
    <ModalShell onClose={cancel} zIndex={Z.root.reauth} initialFocusRef={inputRef}>
      <ModalCard variant="alert" data-window="reauth">
        <ReauthBody inputRef={inputRef} />
      </ModalCard>
    </ModalShell>
  )
}

function ReauthBody({ inputRef }: { inputRef: RefObject<HTMLInputElement | null> }) {
  const t = useT()
  const { titleId } = useModalFrame()
  const hintId = useId()
  const errId = useId()
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState<null | 'password' | 'passkey'>(null)
  const [error, setError] = useState('')
  const passkeyOk = usePasskeyAvailable()
  const remoteName = useStoreSelector((s) => s.remotes.find((r) => r.id === s.activeRemoteId)?.name)

  async function submit(e?: FormEvent) {
    e?.preventDefault()
    if (busy || !password) return
    setBusy('password')
    setError('')
    try {
      await api.reauth(password)
      resolveReauth(true)
      return
    } catch (err) {
      const { status, retryAfter } = err as { status?: number; retryAfter?: number }
      setError(
        status === 401 ? t('reauth.wrong')
          : status === 429 ? t('reauth.tooMany', { n: retryAfter ?? 60 })
            : t('reauth.failed'),
      )
      setPassword('')
    }
    setBusy(null)
    inputRef.current?.focus()
  }

  async function submitPasskey() {
    if (busy) return
    setBusy('passkey')
    setError('')
    try {
      const { challengeId, options } = await api.reauthPasskeyOptions()
      const credential = await getPasskey(options)
      await api.reauthPasskeyVerify({ challengeId, credential })
      resolveReauth(true)
      return
    } catch (err) {
      if (!isPasskeyCancel(err)) {
        const { status, retryAfter } = err as { status?: number; retryAfter?: number }
        setError(status === 429 ? t('reauth.tooMany', { n: retryAfter ?? 60 }) : t('reauth.passkeyFailed'))
      }
    }
    setBusy(null)
  }

  return (
    <form onSubmit={(e) => void submit(e)}>
      <h2 id={titleId} style={{ margin: 0, fontSize: 17, fontWeight: 600, letterSpacing: '-0.01em', lineHeight: 1.35, color: C.label }}>
        {t('reauth.title')}
      </h2>
      <p id={hintId} style={{ margin: '6px 0 0', fontSize: 14, lineHeight: 1.45, color: C.label2 }}>{remoteName && `${t('reauth.remote', { name: remoteName })} `}{t('reauth.body')}</p>
      <label style={{ display: 'block', marginTop: 14, fontSize: 13, color: C.label2 }}>
        {t('reauth.label')}
        <input
          ref={inputRef}
          className="sheet-field"
          type="password"
          autoComplete="current-password"
          value={password}
          disabled={!!busy}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? `${hintId} ${errId}` : hintId}
          onChange={(e) => setPassword(e.target.value)}
          // 한글 조합 중의 Enter는 글자를 확정하는 키라 제출로 읽지 않는다.
          onKeyDown={(e) => { if (swallowEnter({ key: e.key, isComposing: e.nativeEvent.isComposing, keyCode: e.keyCode })) { e.preventDefault(); void submit() } }}
          style={{ ...fieldStyle(), height: 44, padding: '0 16px', marginTop: 6 }}
        />
      </label>
      {error && <p id={errId} role="alert" className="setup-reveal" style={{ margin: '8px 0 0', fontSize: 13, lineHeight: 1.4, color: C.del }}>{error}</p>}
      {passkeyOk && (
        <Button type="button" tone="tintSoft" fullWidth height={44} fontSize={15} disabled={!!busy} busy={busy === 'passkey'} style={{ marginTop: 14 }} onClick={() => void submitPasskey()}>
          <KeyRound size={16} />
          {t('reauth.passkeyConfirm')}
        </Button>
      )}
      <div className="flex" style={{ gap: 10, marginTop: 18 }}>
        <Button type="button" tone="gray" grow height={44} fontSize={15} onClick={() => resolveReauth(false)}>{t('common.cancel')}</Button>
        <Button type="submit" tone="primary" grow height={44} fontSize={15} disabled={!!busy || !password} busy={busy === 'password'}>
          {t('common.confirm')}
        </Button>
      </div>
    </form>
  )
}
