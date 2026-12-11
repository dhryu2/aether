// 폰 가상 키보드에 없는 키를 보내는 가로 줄. 넘치면 옆으로 민다.
//   버튼을 눌러도 터미널의 포커스(와 가상 키보드)를 뺏지 않도록 누르는 순간의 포커스 이동을 막는다.
import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp, ClipboardPaste, CornerDownLeft } from 'lucide-react'
import type { ReactNode } from 'react'
import { useT } from '../../lib/i18n'
import type { SpecialKey } from '../../lib/terminalKeys'
import { C, R } from '../../design/tokens'

type Props = {
  ctrlOn: boolean
  onKey(key: SpecialKey): void
  onCtrl(): void
  onPaste(): void
}

export function TerminalKeys({ ctrlOn, onKey, onCtrl, onPaste }: Props) {
  const t = useT()
  const key = (label: ReactNode, name: string, onClick: () => void, opts?: { on?: boolean; aria?: string }) => (
    <button
      key={name}
      type="button"
      data-term-key={name}
      aria-label={opts?.aria}
      aria-pressed={opts?.on}
      onMouseDown={(e) => e.preventDefault()}
      onClick={onClick}
      className="press inline-flex items-center justify-center"
      style={{
        flexShrink: 0,
        minWidth: 44,
        height: 44,
        padding: '0 8px',
        border: 'none',
        borderRadius: R.field,
        background: opts?.on ? C.tintFill : C.fill,
        color: opts?.on ? C.tint : C.label,
        fontSize: 13,
        fontWeight: 600,
        cursor: 'pointer',
      }}
    >
      {label}
    </button>
  )
  const arrow = (k: 'left' | 'up' | 'down' | 'right', Icon: typeof ArrowUp) =>
    key(<Icon size={18} aria-hidden />, k, () => onKey(k), { aria: t(`session.terminal.keys.${k}`) })
  return (
    <div
      role="group"
      aria-label={t('session.terminal.keys.group')}
      className="flex items-center"
      style={{ flexShrink: 0, gap: 6, overflowX: 'auto', padding: '6px 0 0' }}
    >
      {key(t('session.terminal.keys.esc'), 'esc', () => onKey('esc'))}
      {key(t('session.terminal.keys.tab'), 'tab', () => onKey('tab'))}
      {key(t('session.terminal.keys.shiftTab'), 'shiftTab', () => onKey('shiftTab'))}
      {key(t('session.terminal.keys.ctrl'), 'ctrl', onCtrl, { on: ctrlOn })}
      <span className="inline-flex" style={{ gap: 2, flexShrink: 0 }}>
        {arrow('left', ArrowLeft)}
        {arrow('up', ArrowUp)}
        {arrow('down', ArrowDown)}
        {arrow('right', ArrowRight)}
      </span>
      {key(<CornerDownLeft size={18} aria-hidden />, 'enter', () => onKey('enter'), { aria: t('session.terminal.keys.enter') })}
      {key(<ClipboardPaste size={18} aria-hidden />, 'paste', onPaste, { aria: t('session.terminal.keys.paste') })}
    </div>
  )
}
