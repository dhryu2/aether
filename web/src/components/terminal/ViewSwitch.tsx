// "대화 | 터미널" 보기 전환. 같은 세션을 대화 화면과 터미널 화면 사이에서 오간다.
// 눌린 칸은 서버 응답을 기다리지 않고 먼저 옮기고, 실패하면 되돌리고 사유를 말풍선으로 보인다.
import { useEffect, useRef, useState } from 'react'
import { MessageSquare, SquareTerminal } from 'lucide-react'
import { api } from '../../lib/api'
import { newClientId, presenceBlockReason, type PresenceBlock } from '../../lib/terminal'
import { actions, oldestPendingCardSeq, useStore } from '../../lib/store'
import { useDismiss } from '../../lib/hooks'
import { useT } from '../../lib/i18n'
import { C } from '../../design/tokens'
import { Button, PopoverSurface, SegmentedControl, Spinner } from '../ui'
import type { TerminalPhase } from '../../../../shared/http'

type View = 'chat' | 'terminal'

// 문구가 있는 서버 사유 코드. 그 밖의 오류는 일반 문구를 보인다.
const BLOCKED_CODES = new Set<string>([
  'busy', 'waiting', 'background', 'no_resume_key', 'archived', 'isolated', 'handoff', 'auto_resume', 'transitioning',
  'limit', 'unavailable', 'history_unavailable', 'launch_failed', 'terminal_active', 'terminal_inactive', 'unsupported',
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
  // 말풍선. 서버가 거절한 사유나, 미리 흐리게 한 칸을 눌렀을 때의 사유와 그것을 푸는 버튼 하나.
  const [bubble, setBubble] = useState<{ text: string; action?: { label: string; run: () => void | Promise<unknown> } } | null>(null)
  // 말풍선의 동작이 서버를 기다리는 중. 말풍선을 다시 열어도 두 번 보내지 않는다.
  const [canceling, setCanceling] = useState(false)
  const wrapRef = useRef<HTMLSpanElement>(null)
  const errTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const holdTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  useEffect(() => () => { clearTimeout(errTimer.current); clearTimeout(holdTimer.current) }, [])
  useDismiss(wrapRef, () => setBubble(null), !!bubble)

  const transitioning = phase === 'starting' || phase === 'stopping'
  const busy = transitioning || pending !== null
  // 진행 중에도 알약은 가는 쪽에 이미 가 있다.
  const current: View = pending ?? (phase === 'starting' || phase === 'running' ? 'terminal' : 'chat')
  const phone = s.isNarrow
  const room = s.rooms.find((r) => r.sourceSessionId === sessionId)
  const block = phase ? undefined : presenceBlockReason(room)

  const fail = (e: unknown) => {
    const code = (e as { code?: string }).code
    const action = code === 'auto_resume' ? unblockAction('auto_resume') : undefined
    showBubble({ text: t(`session.terminal.blocked.${code && BLOCKED_CODES.has(code) ? code : 'failed'}`), action })
  }

  const showBubble = (b: NonNullable<typeof bubble>) => {
    setBubble(b)
    clearTimeout(errTimer.current)
    errTimer.current = setTimeout(() => setBubble(null), 8000)
  }

  // 이미 있는 동작을 부르는 버튼 하나. 사유가 "누르면 풀리는" 경우에만 둔다.
  const unblockAction = (b: PresenceBlock) => {
    if (b === 'archived') return { label: t('nav.session.unarchive'), run: () => void actions.unarchiveSession(sessionId) }
    if (b === 'auto_resume') return { label: t('session.terminal.action.cancelAutoResume'), run: () => api.cancelAutoResume(sessionId) }
    if (b === 'waiting') {
      const seq = oldestPendingCardSeq(s.convos[sessionId])
      if (seq != null) return { label: t('stream.runningOrb.goAnswer'), run: () => actions.jumpInSession(seq, sessionId) }
    }
    return undefined
  }
  const runAction = (run: () => void | Promise<unknown>) => {
    if (canceling) return
    const result = run()
    if (!result) return setBubble(null)
    setCanceling(true)
    clearTimeout(errTimer.current)
    void result.then(() => setBubble(null), fail).finally(() => setCanceling(false))
  }
  const explainBlock = () => {
    if (!block) return
    showBubble({ text: t(`session.terminal.blocked.${block}`), action: unblockAction(block) })
  }

  // 터미널에서 돌아갈 때는 진행 중인 작업이 끊기므로 매번 묻는다.
  const askChange = (next: View) => {
    if (next === 'chat' && current === 'terminal') {
      actions.showConfirm({ tone: 'warn', title: t('session.terminal.exit.title'), message: t('session.terminal.exit.message'), confirmLabel: t('session.terminal.exit.confirm'), onConfirm: () => change(next) })
    } else void change(next)
  }

  const change = async (next: View) => {
    if (next === current || busy) return
    setBubble(null)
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

  const label = (v: View) => {
    const spin = busy && current === v
    const text = t(`session.terminal.switch.${v}`)
    if (!phone) return <>{spin && <Spinner size={12} thickness={2} style={{ display: 'inline-block', marginRight: 6, verticalAlign: -2 }} />}{text}</>
    // 폰은 제목과 한 줄을 나눠 쓰므로 아이콘만 보인다. 이름은 낭독기에 남긴다.
    const Icon = v === 'chat' ? MessageSquare : SquareTerminal
    return (
      <span className="inline-flex align-middle">
        {spin ? <Spinner size={15} thickness={2} /> : <Icon size={17} aria-hidden />}
        <span className="sr-only">{text}</span>
      </span>
    )
  }
  const height = phone ? 32 : placement === 'island' ? 28 : 24
  return (
    <span
      ref={wrapRef}
      data-view-switch={sessionId}
      role="group"
      aria-label={t('session.terminal.switch.group')}
      className={phone ? 'hit-44-in' : undefined}
      style={{ position: 'relative', display: 'inline-flex', flexShrink: 0 }}
    >
      <SegmentedControl<View>
        size="compact"
        value={current}
        onChange={askChange}
        itemHeight={height}
        itemMinWidth={phone ? 40 : placement === 'island' ? 56 : 52}
        itemPadding={phone ? '0' : undefined}
        items={[
          { value: 'chat', label: label('chat'), disabled: busy },
          {
            value: 'terminal',
            label: label('terminal'),
            disabled: busy || !!block,
            onDisabledClick: busy ? undefined : explainBlock,
            onDisabledHint: busy ? undefined : explainBlock,
          },
        ]}
      />
      {bubble && (
        <PopoverSurface role="alert" direction="down" align="right" style={{ width: 280, padding: '10px 12px', fontSize: 13, lineHeight: 1.4, color: C.label2 }}>
          {bubble.text}
          {bubble.action && (
            <div style={{ marginTop: 8 }}>
              <Button tone="gray" height={phone ? 44 : 32} paddingX={14} busy={canceling} onClick={() => bubble.action && runAction(bubble.action.run)}>{bubble.action.label}</Button>
            </div>
          )}
        </PopoverSurface>
      )}
    </span>
  )
}
