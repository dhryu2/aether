// 터미널 폰 키 줄과 한글 조합 처리의 순수 로직(React 없음). 시험은 test/terminalKeys.test.ts.

export type SpecialKey = 'esc' | 'tab' | 'shiftTab' | 'enter' | 'up' | 'down' | 'right' | 'left'

const ARROW: Record<'up' | 'down' | 'right' | 'left', string> = { up: 'A', down: 'B', right: 'C', left: 'D' }

/**
 * 키 줄 버튼이 보낼 바이트. 방향키는 프로그램이 앱 커서 모드를 켰으면 `ESC O x`, 아니면 `ESC [ x`다.
 */
export function specialKeyBytes(key: SpecialKey, appCursor: boolean): string {
  switch (key) {
    case 'esc': return '\x1b'
    case 'tab': return '\t'
    case 'shiftTab': return '\x1b[Z'
    case 'enter': return '\r'
    default: return `\x1b${appCursor ? 'O' : '['}${ARROW[key]}`
  }
}

/** Ctrl을 켜고 친 글자를 제어 문자로 바꾼다. 바꿀 수 없는 입력(여러 글자, 한글 등)은 그대로 둔다. */
export function applyCtrl(data: string): string {
  if (data.length !== 1) return data
  if (data === ' ') return '\x00'
  if (data === '?') return '\x7f'
  const c = data.toUpperCase().charCodeAt(0)
  return c >= 0x40 && c <= 0x5f ? String.fromCharCode(c & 0x1f) : data
}
