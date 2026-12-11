// 터미널(xterm) 색 — CSS 변수를 못 읽는 xterm에 넘길 값을 앱 색 토큰에서 만든다. React와 xterm 본체를 모른다.
//   자홍·청록·선택 바탕은 design/tokens.ts의 TERM 상수다. bright 색은 기본과 같게 두고 회색 넷만 단계를 나눈다.
//   대비가 모자란 칸은 xterm의 minimumContrastRatio가 그릴 때 보정한다.
import type { ITheme } from '@xterm/xterm'
import { TERM } from '../design/tokens'

type Mode = 'light' | 'dark'

/** read는 `--c-label` 같은 변수 이름을 받아 현재 값을 돌려준다. */
export function buildTerminalTheme(read: (name: string) => string, mode: Mode): ITheme {
  const v = (name: string) => read(name).trim()
  const light = mode === 'light'
  const red = v('--c-del')
  const green = v('--c-ok')
  const yellow = v('--c-attn')
  const blue = v('--c-tint')
  const black = light ? v('--c-label') : v('--c-label4')
  const white = light ? v('--c-label3') : v('--c-label2')
  const brightBlack = light ? v('--c-label2') : v('--c-label3')
  const brightWhite = light ? v('--c-label4') : v('--c-label')
  return {
    background: v('--c-cell'),
    foreground: v('--c-label'),
    cursor: blue,
    cursorAccent: v('--c-cell'),
    selectionBackground: TERM.selection[mode],
    // xterm 기본 스크롤바는 바탕과 거의 같아 안 보인다. 글자색 계열 반투명으로 둔다.
    scrollbarSliderBackground: light ? 'rgba(0,0,0,0.28)' : 'rgba(255,255,255,0.28)',
    scrollbarSliderHoverBackground: light ? 'rgba(0,0,0,0.42)' : 'rgba(255,255,255,0.42)',
    scrollbarSliderActiveBackground: light ? 'rgba(0,0,0,0.55)' : 'rgba(255,255,255,0.55)',
    black, red, green, yellow, blue, magenta: TERM.magenta[mode], cyan: TERM.cyan[mode], white,
    brightBlack, brightRed: red, brightGreen: green, brightYellow: yellow, brightBlue: blue,
    brightMagenta: TERM.magenta[mode], brightCyan: TERM.cyan[mode], brightWhite,
  }
}
