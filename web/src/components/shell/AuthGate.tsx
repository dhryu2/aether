/**
 * 인증 게이트. ready 뒤에만 자식을 그리고 actions.init()을 한 번 부른다.
 * 비번 칸은 health.auth==="password" 이고 보호 REST가 401일 때만.
 */
import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { ArrowBigUp, Check, Copy, Eye, EyeOff, KeyRound, Lock, Network } from 'lucide-react'
import { api, classifyTransportError, reportApiResponseError } from '../../lib/api'
import { reportClientError } from '../../lib/errorReporting'
import { nextAuthPhase, type AuthPhase } from '../../lib/authGate'
import { authHeaders } from '../../lib/clientAuth'
import { onAuthExpired, refreshSessionOnce } from '../../lib/sessionRefresh'
import { usePasskeyAvailable } from '../../lib/usePasskeyAvailable'
import { getPasskey, isPasskeyCancel } from '../../lib/webauthn'
import { t } from '../../lib/i18n'
import { useCopy, useDelayedFlag, useMediaQuery } from '../../lib/hooks'
import { bcp47 } from '../../lib/format'
import { actions } from '../../lib/store'
import { C, FONT, R } from '../../design/tokens'
import { ChamdingMascot } from '../ChamdingMascot'
import { chamdingWidth } from '../chamdingWidth'
import { Button, Collapse, IconButton, IconSwap } from '../ui'
import { SetupScreen } from '../setup/SetupScreen'

type Props = { children: ReactNode }

// 비밀번호 재설정 명령. 설치 위치가 고정이라 번역하지 않는다.
const RESET_MAC = '/Applications/Aether.app/Contents/Resources/core/node/bin/node /Applications/Aether.app/Contents/Resources/core/server/index.mjs --reset-password'
const RESET_WINDOWS = '%LOCALAPPDATA%\\Programs\\Aether\\bin\\reset-password.cmd'

/** 남은 초를 "14분 32초"처럼 읽기 쉬운 글로 바꾼다. */
export function fmtLeft(sec: number): string {
  const m = Math.floor(sec / 60)
  const s = sec % 60
  return m > 0 ? t('nav.auth.minSec', { m, s }) : t('nav.auth.sec', { s })
}

/** 운영체제 하나의 재설정 명령. 제목, 안내, 명령 상자, 복사 버튼. */
function ResetCommand({ os, hint, command, height }: { os: string; hint: string; command: string; height: number }) {
  const [failed, setFailed] = useState(false)
  const { copied, copy } = useCopy(1500, () => setFailed(true))
  const canCopy = typeof navigator !== 'undefined' && !!navigator.clipboard
  return (
    <section style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
      <div className="flex items-center" style={{ justifyContent: 'space-between', gap: 8 }}>
        <h2 style={{ margin: 0, fontSize: 14, fontWeight: 600, color: C.label }}>{os}</h2>
        {canCopy && (
          <Button
            type="button"
            tone="gray"
            height={height}
            fontSize={13}
            aria-label={t('nav.auth.copyCommandLabel', { os })}
            onClick={() => { setFailed(false); copy(command) }}
            style={{ minWidth: 72, gap: 4, color: copied ? C.ok : undefined }}
          >
            <IconSwap on={copied} off={<Copy size={14} />}><Check size={14} strokeWidth={2.25} /></IconSwap>
            <span aria-live="polite">{copied ? t('nav.auth.copied') : t('nav.auth.copyCommand')}</span>
          </Button>
        )}
      </div>
      <p style={{ margin: 0, fontSize: 13, lineHeight: 1.5, color: C.label2 }}>{hint}</p>
      <code
        style={{
          display: 'block',
          padding: '10px 12px',
          borderRadius: R.field,
          background: C.fill,
          color: C.label,
          fontFamily: FONT.mono,
          fontSize: 12.5,
          lineHeight: 1.55,
          overflowWrap: 'anywhere',
          userSelect: 'all',
        }}
      >
        {command}
      </code>
      {failed && <p role="alert" style={{ margin: 0, fontSize: 13, lineHeight: 1.5, color: C.del }}>{t('common.copyFailed')}</p>}
    </section>
  )
}

function originHost(): string {
  try {
    return window.location.hostname || '127.0.0.1'
  } catch {
    // 화면 밖 렌더링에서는 브라우저 출처가 없으므로 기본 호스트를 쓴다.
    return '127.0.0.1'
  }
}

function GateScreen({ phase, children }: { phase: string; children: ReactNode }) {
  return (
    <main
      data-auth-phase={phase}
      style={{
        height: '100%',
        background: C.bg,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '24px 20px',
      }}
    >
      <div style={{ width: '100%', maxWidth: 360, display: 'flex', flexDirection: 'column', alignItems: 'center' }}>
        {children}
      </div>
    </main>
  )
}

export function AuthGate({ children }: Props) {
  const [phase, setPhase] = useState<AuthPhase | 'booting'>('booting')
  const [password, setPassword] = useState('')
  const [shown, setShown] = useState(false)
  const [loginError, setLoginError] = useState('')
  // Caps Lock 안내는 브라우저 대신 앱이 칸 아래에 직접 띄운다(index.css .auth-password 주석).
  const [capsOn, setCapsOn] = useState(false)
  const [busy, setBusy] = useState<null | 'password' | 'passkey'>(null)
  // 로그인이 잠겼다 풀리는 시각(ms). 0이면 잠기지 않았다. 1초마다 now를 새로 읽어 남은 시간을 줄인다.
  const [lockUntil, setLockUntil] = useState(0)
  const [now, setNow] = useState(() => Date.now())
  const initOnce = useRef(false)
  const healthAuthRef = useRef<'off' | 'tailscale' | 'password' | undefined>(undefined)
  const passwordId = useId()
  const errorId = useId()
  const capsId = useId()
  const desktop = useMediaQuery('(min-width: 760px)')
  // 부팅이 0.7초 안에 끝나면 참딩은 안 띄운다. 자리는 미리 비워 둔다.
  const bootReady = useDelayedFlag(phase === 'booting', 700)
  const bootH = 88
  const passkeyOk = usePasskeyAvailable(phase === 'login', true)

  useEffect(() => {
    if (!lockUntil) return
    const id = setInterval(() => {
      const n = Date.now()
      setNow(n)
      if (n >= lockUntil) setLockUntil(0)
    }, 1000)
    return () => clearInterval(id)
  }, [lockUntil])
  const lockLeft = lockUntil ? Math.max(0, Math.ceil((lockUntil - now) / 1000)) : 0

  // 429면 서버가 준 대기 초로 잠금을 건다. 1초짜리는 다른 기기의 확인이 겹친 것이라 잠금 대신 안내만 한다.
  function showLoginError(err: unknown, fallbackKey: string) {
    const e = err as { status?: number; retryAfter?: number } | null
    if (e?.status !== 429) return setLoginError(t(fallbackKey))
    const wait = e.retryAfter ?? 60
    if (wait <= 1) return setLoginError(t('nav.auth.busyElsewhere'))
    const n = Date.now()
    setNow(n)
    setLockUntil(n + wait * 1000)
    setLoginError('')
  }

  useEffect(() => {
    let cancelled = false
    ;(async () => {
      let healthAuth: 'off' | 'tailscale' | 'password' | undefined
      let healthSetup = false
      try {
        const h = await api.health()
        healthAuth = h.auth
        healthAuthRef.current = h.auth
        healthSetup = h.setup === true
      } catch (error) {
        // API 실패는 공통 호출기가 이미 판정했다. 응답 처리 결함만 warning으로 남기고 인증 방식 탐지는 계속한다.
        reportClientError(error, { component: 'auth', operation: 'web.auth.health', severity: 'warning' })
        healthAuth = undefined
      }
      if (cancelled) return

      const host = originHost()
      // 첫 설정 서버면 보호 REST를 부르지 않는다(그 서버에는 없다).
      if (nextAuthPhase({ sessionsStatus: null, healthAuth, healthSetup, originHost: host }) === 'setup') {
        setPhase('setup')
        return
      }
      // need-tailnet이면 보호 REST를 치지 않는다
      const early = nextAuthPhase({ sessionsStatus: null, healthAuth, originHost: host })
      if (healthAuth === 'tailscale' && early === 'need-tailnet') {
        setPhase('need-tailnet')
        return
      }

      const probe = async (): Promise<number | null> => {
        try {
          const res = await fetch('/api/sessions', {
            credentials: 'same-origin',
            headers: { ...authHeaders() },
          })
          if (res.status >= 500) reportApiResponseError(new Error(`${res.status} ${res.statusText}`), res)
          return res.status
        } catch (error) {
          reportClientError(classifyTransportError(error), { component: 'auth', operation: 'web.auth.probe' })
          return null
        }
      }
      let sessionsStatus = await probe()
      // 액세스 쿠키만 만료됐다면 30일 리프레시 쿠키로 비밀번호 없이 이어 간다(password 모드만).
      if (sessionsStatus === 401 && healthAuth === 'password' && !cancelled && (await refreshSessionOnce()) === 'ok') {
        sessionsStatus = await probe()
      }
      if (cancelled) return
      setPhase(nextAuthPhase({ sessionsStatus, healthAuth, originHost: host }))
    })()
    return () => {
      cancelled = true
    }
  }, [])

  // 쓰는 도중 액세스 쿠키를 갱신하지 못하면(password 모드) 로그인 화면으로 돌아간다.
  useEffect(() => onAuthExpired(() => {
    if (healthAuthRef.current === 'password') setPhase('login')
  }), [])

  useEffect(() => {
    if (phase !== 'ready') return
    if (initOnce.current) return
    initOnce.current = true
    void actions.init()
  }, [phase])

  // 로그인 호출이 쿠키를 받은 뒤 공통으로: 보호 REST를 다시 확인하고 ready로 간다.
  async function finishLogin() {
    const res = await fetch('/api/sessions', {
      credentials: 'same-origin',
      headers: { ...authHeaders() },
    })
    if (res.status >= 200 && res.status < 300) {
      setPhase('ready')
    } else {
      reportApiResponseError(new Error(`${res.status} ${res.statusText}`), res)
      setLoginError(t('nav.auth.loginCheckFailed'))
    }
  }

  async function onSubmit(e: FormEvent) {
    e.preventDefault()
    if (busy || !password || lockLeft) return
    setBusy('password')
    setLoginError('')
    try {
      await api.login(password)
      await finishLogin()
    } catch (err) {
      reportClientError(classifyTransportError(err), { component: 'auth', operation: 'web.auth.login' })
      showLoginError(err, 'nav.auth.loginFailed')
      // 확인하는 동안 칸이 비활성이라 빠진 초점을 돌려준다. 폰은 키보드가 저절로 올라오지 않게 둔다.
      if (desktop) requestAnimationFrame(() => document.getElementById(passwordId)?.focus())
    } finally {
      setBusy(null)
    }
  }

  async function onPasskey() {
    if (busy || lockLeft) return
    setBusy('passkey')
    setLoginError('')
    try {
      const { challengeId, options } = await api.passkeyLoginOptions()
      const credential = await getPasskey(options)
      await api.passkeyLoginVerify({ challengeId, credential })
      await finishLogin()
    } catch (err) {
      if (!isPasskeyCancel(err)) {
        reportClientError(classifyTransportError(err), { component: 'auth', operation: 'web.auth.passkey' })
        showLoginError(err, 'nav.auth.passkeyFailed')
      }
    } finally {
      setBusy(null)
    }
  }

  if (phase === 'booting') {
    return (
      <GateScreen phase="booting">
        {/* LoadMask는 700ms 뒤에 뜨는 덮개라 이 화면에서 그대로 쓰면 안 된다. 참딩과 문구 모양만 같다.
            0.7초 전에는 같은 크기 빈 상자만 둔다. 글이 위로 튀지 않게. */}
        {bootReady ? (
          <div className="chamding-enter">
            <ChamdingMascot state="loading" size={bootH} />
          </div>
        ) : (
          <div style={{ width: chamdingWidth(bootH), height: bootH }} aria-hidden />
        )}
        <h1 style={{ margin: '14px 0 0', fontSize: 13.5, fontWeight: 400, color: C.label2, textAlign: 'center' }}>
          {t('nav.app.loadMask.loadingText')}
        </h1>
      </GateScreen>
    )
  }

  if (phase === 'setup') return <SetupScreen />

  if (phase === 'need-tailnet' || phase === 'blocked') {
    const blocked = phase === 'blocked'
    return (
      <GateScreen phase={phase}>
        {blocked ? (
          <Lock size={48} aria-hidden style={{ color: C.label3 }} />
        ) : (
          <Network size={48} aria-hidden style={{ color: C.label3 }} />
        )}
        <h1 style={{ margin: '16px 0 0', fontSize: 22, fontWeight: 700, color: C.label, textAlign: 'center' }}>
          {t(blocked ? 'nav.auth.blockedTitle' : 'nav.auth.needTailnetTitle')}
        </h1>
        <p
          style={{
            margin: '8px 0 0',
            maxWidth: 'min(34ch, 100%)',
            fontSize: 15,
            lineHeight: 1.45,
            color: C.label2,
            textAlign: 'center',
          }}
        >
          {t(blocked ? 'nav.auth.blockedBody' : 'nav.auth.needTailnetBody')}
        </p>
        <Button
          type="button"
          tone="gray"
          height={desktop ? 44 : 50}
          paddingX={22}
          fontSize={15}
          style={{ marginTop: 20 }}
          onClick={() => window.location.reload()}
        >
          {t('nav.auth.retry')}
        </Button>
      </GateScreen>
    )
  }

  if (phase === 'login') {
    const fieldH = desktop ? 44 : 50
    return (
      <GateScreen phase="login">
        <ChamdingMascot state={loginError || lockLeft ? 'error' : 'idle'} size={88} />
        <h1 style={{ margin: '16px 0 0', fontSize: 28, fontWeight: 700, color: C.label, textAlign: 'center' }}>Aether</h1>
        <p style={{ margin: '8px 0 0', width: '100%', fontSize: 15, lineHeight: 1.45, color: C.label2, textAlign: 'center' }}>
          {t('nav.auth.loginBody')}
        </p>
        <form
          onSubmit={onSubmit}
          style={{ width: '100%', marginTop: 22, display: 'flex', flexDirection: 'column', gap: 10 }}
        >
          <label htmlFor={passwordId} style={{ fontSize: 13, fontWeight: 600, color: C.label }}>
            {t('nav.auth.passwordLabel')}
          </label>
          <div className="auth-password" style={{ position: 'relative', width: '100%', borderRadius: R.field, border: `1px solid ${C.sep}`, background: C.cell, boxSizing: 'border-box' }}>
            <input
              id={passwordId}
              type={shown ? 'text' : 'password'}
              name="password"
              autoComplete="current-password"
              data-auth-password
              disabled={!!busy}
              value={password}
              // 폰에서는 화면이 뜨자마자 키보드가 올라오지 않게, 컴퓨터에서만 초점을 준다.
              autoFocus={desktop}
              aria-describedby={[capsOn && capsId, (loginError || lockLeft) && errorId].filter(Boolean).join(' ') || undefined}
              onChange={(ev) => setPassword(ev.target.value)}
              // 키를 누르고 뗄 때마다 Caps Lock 상태를 다시 읽는다. 칸을 떠나면 안내를 거둔다.
              onKeyDown={(ev) => setCapsOn(ev.getModifierState('CapsLock'))}
              onKeyUp={(ev) => setCapsOn(ev.getModifierState('CapsLock'))}
              onBlur={() => setCapsOn(false)}
              style={{
                width: '100%',
                boxSizing: 'border-box',
                height: fieldH,
                border: 'none',
                borderRadius: R.field,
                background: 'transparent',
                padding: '0 48px 0 14px',
                fontSize: 15,
                fontFamily: 'inherit',
                color: C.label,
              }}
            />
            <IconButton
              type="button"
              label={shown ? t('nav.auth.hidePassword') : t('nav.auth.showPassword')}
              aria-pressed={shown}
              size={44}
              color={C.label2}
              lift={false}
              onClick={() => setShown((v) => !v)}
              style={{ position: 'absolute', right: 0, top: '50%', transform: 'translateY(-50%)' }}
            >
              <IconSwap on={shown} off={<Eye size={18} />}><EyeOff size={18} /></IconSwap>
            </IconButton>
          </div>
          {capsOn && (
            <p id={capsId} role="status" className="flex items-center" style={{ margin: 0, gap: 4, fontSize: 13, color: C.attn }}>
              <ArrowBigUp size={15} aria-hidden />
              {t('nav.auth.capsLock')}
            </p>
          )}
          {/* 가운데 놓인 화면이라 오류 줄이 한 번에 끼어들면 전체가 튄다. 줄 간격까지 함께 펼친다. */}
          <div style={{ marginTop: -10 }}>
            <Collapse open={lockLeft > 0 || !!loginError}>
              <div style={{ paddingTop: 10 }}>
                {lockLeft > 0 ? (
                  <div id={errorId} data-auth-error style={{ display: 'flex', flexDirection: 'column', gap: 2, fontSize: 13, lineHeight: 1.5, color: C.del }}>
                    {/* 화면 낭독기는 잠긴 사실을 한 번만 읽는다. 줄어드는 숫자는 매초 다시 읽지 않는다. */}
                    <p role="alert" style={{ margin: 0 }}>
                      {t('nav.auth.locked', { clock: new Date(lockUntil).toLocaleTimeString(bcp47(), { hour: 'numeric', minute: '2-digit' }) })}
                    </p>
                    <p data-auth-lock-left style={{ margin: 0, fontWeight: 600, fontVariantNumeric: 'tabular-nums' }}>
                      {t('nav.auth.lockedLeft', { left: fmtLeft(lockLeft) })}
                    </p>
                  </div>
                ) : loginError && (
                  <p id={errorId} role="alert" data-auth-error style={{ margin: 0, fontSize: 13, lineHeight: 1.5, color: C.del }}>
                    {loginError}
                  </p>
                )}
              </div>
            </Collapse>
          </div>
          <Button
            type="submit"
            tone="primary"
            fullWidth
            height={fieldH}
            fontSize={15}
            data-auth-submit
            busy={busy === 'password'}
            disabled={!password || !!busy || lockLeft > 0}
          >
            {lockLeft > 0 ? t('nav.auth.loginLocked') : t('nav.auth.loginSubmit')}
          </Button>
          {passkeyOk && (
            <Button type="button" tone="tintSoft" fullWidth height={fieldH} fontSize={15} disabled={!!busy || lockLeft > 0} busy={busy === 'passkey'} onClick={() => void onPasskey()}>
              <KeyRound size={16} />
              {t('nav.auth.passkeyLogin')}
            </Button>
          )}
        </form>
        <details style={{ width: '100%', marginTop: 12, fontSize: 13, color: C.label2 }}>
          <summary style={{ minHeight: 44, display: 'flex', alignItems: 'center', cursor: 'pointer', color: C.tint }}>{t('nav.auth.forgot')}</summary>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 16, paddingTop: 4 }}>
            <p style={{ margin: 0, fontSize: 14, lineHeight: 1.5, color: C.label }}>{t('nav.auth.forgotIntro')}</p>
            <ResetCommand os="macOS" hint={t('nav.auth.forgotMacHint')} command={RESET_MAC} height={desktop ? 32 : 44} />
            <ResetCommand os="Windows" hint={t('nav.auth.forgotWindowsHint')} command={RESET_WINDOWS} height={desktop ? 32 : 44} />
          </div>
        </details>
      </GateScreen>
    )
  }

  return <>{children}</>
}
