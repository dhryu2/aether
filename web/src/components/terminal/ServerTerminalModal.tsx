// 서버 터미널 모달 — 서버 컴퓨터의 단일 OS 기본 셸을 연다.
// Esc와 바깥 클릭으로 닫히지 않아 셸 안의 Esc·Tab 입력이 방해받지 않는다.
// 「닫기」는 셸을 유지한 채 창만 닫고, 「셸 종료」는 프로세스를 끝낸다.
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { Check, Copy, Power, SquareTerminal, X } from 'lucide-react'
import { api } from '../../lib/api'
import { errMsg } from '../../lib/errors'
import { useBodyScrollLock } from '../../lib/hooks'
import { useT } from '../../lib/i18n'
import * as modalStack from '../../lib/modalStack'
import { actions, useStore } from '../../lib/store'
import { newClientId } from '../../lib/terminal'
import { C, FONT, R, SH, Z, alpha } from '../../design/tokens'
import { Button, IconButton, Spinner } from '../ui'
import { SCRIM_ALPHA } from '../ui/useSheetSwipe'
import TerminalPane from './TerminalPane'

const SERVER_TERMINAL_BASE = '/api/server-terminal'

function guessSize() {
  const clamp = (n: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, Math.floor(n)))
  return { cols: clamp(Math.min(window.innerWidth, 940) / 8, 20, 500), rows: clamp((window.innerHeight - 180) / 16, 5, 200) }
}

type Phase = 'starting' | 'running' | 'exited' | 'error'

export function ServerTerminalModal() {
  const s = useStore()
  const hint = s.serverTerminal
  const t = useT()
  const narrow = s.isNarrow
  const titleId = useId()
  const [phase, setPhase] = useState<Phase>('starting')
  const [error, setError] = useState('')
  const [meta, setMeta] = useState<{ hostname: string; username: string } | null>(null)
  const [clientId, setClientId] = useState(() => newClientId())
  const [stopping, setStopping] = useState(false)
  const [copied, setCopied] = useState(false)
  const copyTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)

  useBodyScrollLock(true)
  useLayoutEffect(() => {
    modalStack.push(titleId)
    return () => modalStack.remove(titleId)
  }, [titleId])
  useEffect(() => () => clearTimeout(copyTimer.current), [])

  const boot = useCallback(async () => {
    const cid = newClientId()
    setClientId(cid)
    setPhase('starting')
    setError('')
    try {
      const { cols, rows } = guessSize()
      const res = await api.startServerTerminal(cid, cols, rows)
      setMeta({ hostname: res.hostname, username: res.username })
      setPhase('running')
    } catch (e) {
      setError(errMsg(e))
      setPhase('error')
    }
  }, [])

  useEffect(() => {
    void boot()
  }, [boot])

  const closeWindow = () => {
    actions.closeServerTerminal()
  }

  const terminateShell = async () => {
    if (stopping) return
    setStopping(true)
    try {
      await api.stopServerTerminal()
      actions.closeServerTerminal()
    } catch (e) {
      actions.showError(errMsg(e))
      setStopping(false)
    }
  }

  const copyCommand = async () => {
    if (!hint?.loginCommand) return
    try {
      await navigator.clipboard.writeText(hint.loginCommand)
      setCopied(true)
      clearTimeout(copyTimer.current)
      copyTimer.current = setTimeout(() => setCopied(false), 2000)
    } catch {
      actions.showError(t('session.terminal.pasteDenied'))
    }
  }

  const identity = meta ? [meta.hostname, meta.username].filter(Boolean).join(' · ') : ''

  return (
    <div
      className="scrim-in"
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: Z.root.serverTerminal,
        background: alpha.ink(SCRIM_ALPHA),
        display: 'flex',
        alignItems: narrow ? 'stretch' : 'center',
        justifyContent: 'center',
        padding: narrow ? 0 : 20,
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        data-window="server-terminal"
        style={{
          display: 'flex',
          flexDirection: 'column',
          width: narrow ? '100%' : 'min(960px, 100%)',
          height: narrow ? '100%' : 'min(76vh, 720px)',
          background: C.bg2,
          borderRadius: narrow ? 0 : R.modal,
          boxShadow: narrow ? undefined : `${SH.modal}, ${SH.edge}`,
          overflow: 'hidden',
          paddingTop: narrow ? 'var(--safe-top, env(safe-area-inset-top))' : 0,
          paddingBottom: narrow ? 'var(--safe-bottom, env(safe-area-inset-bottom))' : 0,
        }}
      >
        {/* 머리 */}
        <div
          className="flex items-center"
          style={{
            flexShrink: 0,
            gap: 8,
            minHeight: narrow ? 54 : 50,
            padding: narrow ? '6px 10px 6px 14px' : '6px 12px 6px 16px',
            borderBottom: `0.5px solid ${C.sep}`,
            background: C.bg2,
          }}
        >
          <SquareTerminal size={17} aria-hidden style={{ color: C.label2, flexShrink: 0 }} />
          <div className="min-w-0 flex-1">
            <div id={titleId} className="truncate" style={{ fontSize: 15, fontWeight: 600, color: C.label, lineHeight: 1.3 }}>
              {t('settings.serverTerminal.title')}
            </div>
            {identity && (
              <div className="truncate" style={{ fontSize: 12, color: C.label2, lineHeight: 1.3 }}>
                {identity}
              </div>
            )}
          </div>
          {phase === 'running' && (
            <Button
              type="button"
              tone="gray"
              height={narrow ? 36 : 30}
              paddingX={10}
              fontSize={13}
              busy={stopping}
              onClick={() => void terminateShell()}
            >
              <Power size={14} aria-hidden />
              {t('settings.serverTerminal.terminate')}
            </Button>
          )}
          <IconButton
            type="button"
            data-server-terminal-close=""
            size={narrow ? 38 : 32}
            label={t('settings.serverTerminal.close')}
            onClick={closeWindow}
          >
            <X size={18} aria-hidden />
          </IconButton>
        </div>

        {/* 상황별 로그인 명령 안내(복사 전용, 자동 입력 안 함) */}
        {hint?.loginCommand && (
          <div
            className="flex flex-wrap items-center"
            style={{
              flexShrink: 0,
              gap: 8,
              padding: narrow ? '8px 12px' : '8px 16px',
              background: C.bg,
              borderBottom: `0.5px solid ${C.sep}`,
              fontSize: 13,
              color: C.label2,
            }}
          >
            <span>{t('settings.serverTerminal.loginHint', { provider: hint.providerName ?? '' })}</span>
            <code
              style={{
                fontFamily: FONT.mono,
                fontSize: 12.5,
                color: C.label,
                background: C.fill,
                padding: '2px 8px',
                borderRadius: R.chip,
                userSelect: 'all',
              }}
            >
              {hint.loginCommand}
            </code>
            <Button
              type="button"
              tone="gray"
              height={narrow ? 34 : 26}
              paddingX={10}
              fontSize={12.5}
              onClick={() => void copyCommand()}
            >
              {copied ? <Check size={13} aria-hidden /> : <Copy size={13} aria-hidden />}
              {t(copied ? 'settings.serverTerminal.copied' : 'settings.serverTerminal.copyCommand')}
            </Button>
          </div>
        )}

        {/* 본문 */}
        <div className="flex min-h-0 flex-1 flex-col" style={{ background: C.cell }}>
          {phase === 'starting' && (
            <div className="flex flex-1 flex-col items-center justify-center" style={{ gap: 10, padding: 24, color: C.label2, fontSize: 14 }}>
              <Spinner size={20} thickness={2} />
              <span>{t('settings.serverTerminal.starting')}</span>
            </div>
          )}
          {phase === 'running' && (
            <TerminalPane
              basePath={SERVER_TERMINAL_BASE}
              clientId={clientId}
              flush
              onJoin={(cid, cols, rows) => api.startServerTerminal(cid, cols, rows)}
              onExit={() => {
                setPhase('exited')
                actions.bumpProviderAuth()
              }}
            />
          )}
          {phase === 'exited' && (
            <div className="flex flex-1 flex-col items-center justify-center" style={{ gap: 12, padding: 24, textAlign: 'center' }}>
              <p style={{ margin: 0, fontSize: 14, color: C.label2 }}>{t('settings.serverTerminal.exited')}</p>
              <div className="flex items-center" style={{ gap: 8 }}>
                <Button type="button" tone="primary" height={narrow ? 44 : 34} paddingX={16} fontSize={14} onClick={() => void boot()}>
                  {t('settings.serverTerminal.retry')}
                </Button>
                <Button type="button" tone="gray" height={narrow ? 44 : 34} paddingX={16} fontSize={14} onClick={closeWindow}>
                  {t('settings.serverTerminal.close')}
                </Button>
              </div>
            </div>
          )}
          {phase === 'error' && (
            <div className="flex flex-1 flex-col items-center justify-center" style={{ gap: 12, padding: 24, textAlign: 'center' }}>
              <p role="alert" style={{ margin: 0, maxWidth: 420, fontSize: 14, color: C.del, lineHeight: 1.5 }}>{error}</p>
              <div className="flex items-center" style={{ gap: 8 }}>
                <Button type="button" tone="primary" height={narrow ? 44 : 34} paddingX={16} fontSize={14} onClick={() => void boot()}>
                  {t('settings.serverTerminal.retry')}
                </Button>
                <Button type="button" tone="gray" height={narrow ? 44 : 34} paddingX={16} fontSize={14} onClick={closeWindow}>
                  {t('settings.serverTerminal.close')}
                </Button>
              </div>
            </div>
          )}
        </div>

        {/* 바닥 안내 */}
        <div
          style={{
            flexShrink: 0,
            padding: narrow ? '6px 12px' : '6px 16px',
            borderTop: `0.5px solid ${C.sep}`,
            background: C.bg2,
            fontSize: 12,
            color: C.label3,
            lineHeight: 1.4,
          }}
        >
          {t('settings.serverTerminal.hint')}
        </div>
      </div>
    </div>
  )
}
