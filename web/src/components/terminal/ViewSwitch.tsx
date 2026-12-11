// "대화 | 터미널" 보기 전환. 같은 세션을 대화 화면과 터미널 화면 사이에서 오간다.
// 눌린 칸은 서버 응답을 기다리지 않고 먼저 옮기고, 실패하면 되돌리고 사유를 말풍선으로 보인다.
import { useEffect, useRef, useState } from 'react'
import { api } from '../../lib/api'
import { newClientId } from '../../lib/terminal'
import { actions, useStore } from '../../lib/store'
import { useT } from '../../lib/i18n'
import { C } from '../../design/tokens'
import { PopoverSurface, SegmentedControl, Spinner } from '../ui'
import type { TerminalPhase } from '../../../../shared/http'

type View = 'chat' | 'terminal'

// 문구가 있는 서버 사유 코드. 그 밖의 오류는 일반 문구를 보인다.
const BLOCKED_CODES = new Set<string>([
  'busy', 'waiting', 'background', 'no_resume_key', 'archived', 'isolated', 'handoff', 'auto_resume', 'transitioning',
  'limit', 'unavailable', 'history_unavailable', 'launch_failed', 'terminal_active', 'terminal_inactive',
])

/** 터미널을 여는 순간의 크기 추정. 터미널 창이 뜨면 실제 크기로 곧 맞춘다. */
function guessSize() {
  const clamp = (n: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, Math.floor(n)))
  return { cols: clamp(window.innerWidth / 8, 20, 500), rows: clamp((window.innerHeight - 140) / 16, 5, 200) }
}

export function ViewSwitch({ sessionId, phase, placement }: { sessionId: string; phase?: TerminalPhase; placement: 'island' | 'pane' }) {
  const s = useStore()
  const t = useT()
  // 누른 칸. 눌렀을 때의 presence 단계(from)가 바뀌면 presence가 따라온 것이므로 더는 쓰지 않는다.
  const [held, setPending] = useState<{ view: View; from?: TerminalPhase } | null>(null)
  const pending = held && held.from === phase ? held.view : null
  const [error, setError] = useState<string | null>(null)
  const errTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const holdTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  useEffect(() => () => { clearTimeout(errTimer.current); clearTimeout(holdTimer.current) }, [])

  const transitioning = phase === 'starting' || phase === 'stopping'
  const busy = transitioning || pending !== null
  // 진행 중에도 알약은 가는 쪽에 이미 가 있다.
  const current: View = pending ?? (phase === 'starting' || phase === 'running' ? 'terminal' : 'chat')
  const phone = s.isNarrow

  const fail = (e: unknown) => {
    const code = (e as { code?: string }).code
    setError(t(`session.terminal.blocked.${code && BLOCKED_CODES.has(code) ? code : 'failed'}`))
    clearTimeout(errTimer.current)
    errTimer.current = setTimeout(() => setError(null), 8000)
  }

  const change = async (next: View) => {
    if (next === current || busy) return
    setError(null)
    setPending({ view: next, from: phase })
    try {
      if (next === 'terminal') {
        const { cols, rows } = guessSize()
        await api.startTerminal(sessionId, newClientId(), cols, rows)
      } else {
        const r = await api.stopTerminal(sessionId)
        if (r.importFailed) actions.showNotice({ title: t('session.terminal.importFailed') })
      }
      clearTimeout(holdTimer.current)
      holdTimer.current = setTimeout(() => setPending(null), 5000)
    } catch (e) {
      fail(e)
      setPending(null)
    }
  }

  const spinner = <Spinner size={12} thickness={2} style={{ display: 'inline-block', marginRight: 6, verticalAlign: -2 }} />
  const label = (v: View) => (
    <>
      {transitioning && current === v && spinner}
      {t(`session.terminal.switch.${v}`)}
    </>
  )
  const height = placement === 'island' ? 28 : phone ? 32 : 24
  return (
    <span
      data-view-switch={sessionId}
      role="group"
      aria-label={t('session.terminal.switch.group')}
      className={phone ? 'hit-44' : undefined}
      style={{ position: 'relative', display: 'inline-flex', flexShrink: 0 }}
    >
      <SegmentedControl<View>
        size="compact"
        value={current}
        onChange={(v) => void change(v)}
        itemHeight={height}
        itemMinWidth={placement === 'island' ? 56 : 52}
        items={[
          { value: 'chat', label: label('chat'), disabled: busy },
          { value: 'terminal', label: label('terminal'), disabled: busy },
        ]}
      />
      {error && (
        <PopoverSurface role="alert" direction="down" align="right" style={{ width: 280, padding: '10px 12px', fontSize: 13, lineHeight: 1.4, color: C.label2 }}>
          {error}
        </PopoverSurface>
      )}
    </span>
  )
}
