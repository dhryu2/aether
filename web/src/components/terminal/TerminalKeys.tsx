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
  // 터치 기기에서는 pointerdown 시점에 포커스 이동이 먼저 일어나므로 pointerdown·mousedown 둘 다 막아 가상 키보드를 유지한다.
  const keepFocus = (e: { preventDefault(): void }) => e.preventDefault()
  const key = (
    label: ReactNode,
    name: string,
    onClick: () => void,
    opts?: { on?: boolean; accent?: boolean; aria?: string },
  ) => (
    <button
      key={name}
      type="button"
      data-term-key={name}
      aria-label={opts?.aria}
      aria-pressed={opts?.on}
      onPointerDown={keepFocus}
      onMouseDown={keepFocus}
      onClick={onClick}
      className="press inline-flex items-center justify-center"
      style={{
        flexShrink: 0,
        minWidth: 44,
        height: 44,
        gap: 4,
        padding: '0 10px',
        border: 'none',
        borderRadius: R.chip,
        background: opts?.on ? C.tintFill : opts?.accent ? C.tintSoft : C.fill,
        color: opts?.on ? C.onTint : opts?.accent ? C.tint : C.label,
        fontSize: 14,
        fontWeight: 500,
        whiteSpace: 'nowrap',
        cursor: 'pointer',
      }}
    >
      {label}
    </button>
  )
  const arrow = (k: 'left' | 'up' | 'down' | 'right', Icon: typeof ArrowUp) =>
    key(<Icon size={18} aria-hidden />, k, () => onKey(k), { aria: t(`session.terminal.keys.${k}`) })
  return (
    <div style={{ position: 'relative', flexShrink: 0, marginTop: 4, borderTop: `0.5px solid ${C.sep}` }}>
      <div
        role="toolbar"
        aria-label={t('session.terminal.keys.group')}
        className="no-scrollbar flex items-center"
        style={{ gap: 6, overflowX: 'auto', padding: '4px 20px 4px 0' }}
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
        {key(<CornerDownLeft size={18} aria-hidden />, 'enter', () => onKey('enter'), { accent: true, aria: t('session.terminal.keys.enter') })}
        {key(
          <>
            <ClipboardPaste size={16} aria-hidden />
            <span>{t('session.terminal.keys.paste')}</span>
          </>,
          'paste',
          onPaste,
        )}
      </div>
      {/* 키 줄이 좁은 화면에서 오른쪽으로 더 이어짐을 알리는 옅은 페이드 */}
      <div
        aria-hidden
        style={{
          position: 'absolute',
          top: 1,
          right: 0,
          bottom: 0,
          width: 22,
          pointerEvents: 'none',
          background: `linear-gradient(to right, transparent, ${C.cell})`,
        }}
      />
    </div>
  )
}
