/**
 * 터미널 색 만들기와 임시 측정의 백분위 계산 시험. 실행: npx tsx web/test/terminalTheme.test.ts
 */
import { buildTerminalTheme } from '../src/lib/terminalTheme'
import { percentile, summarize } from '../src/lib/terminalMeasure'

let fail = 0
const check = (name: string, ok: boolean) => {
  console.log(`${ok ? 'PASS' : 'FAIL'}: ${name}`)
  if (!ok) fail++
}

// 변수 이름을 그대로 값으로 돌려주는 가짜 읽기 함수 — 어느 토큰에서 왔는지 바로 보인다.
const read = (name: string) => ` ${name} `
const light = buildTerminalTheme(read, 'light')
const dark = buildTerminalTheme(read, 'dark')

check('바탕·글자·커서가 앱 토큰에서 온다(공백은 잘린다)', light.background === '--c-cell' && light.foreground === '--c-label' && light.cursor === '--c-tint')
check('밝음: 검정은 글자색, 흰색은 label3', light.black === '--c-label' && light.white === '--c-label3')
check('어두움: 검정은 label4, 흰색은 label2', dark.black === '--c-label4' && dark.white === '--c-label2')
check('회색 넷이 단계로 나뉜다(밝음)', light.brightBlack === '--c-label2' && light.brightWhite === '--c-label4')
check('회색 넷이 단계로 나뉜다(어두움)', dark.brightBlack === '--c-label3' && dark.brightWhite === '--c-label')
check('bright 색은 기본 색과 같다', (['Red', 'Green', 'Yellow', 'Blue', 'Magenta', 'Cyan'] as const).every((c) => {
  const k = c.toLowerCase() as 'red'
  return light[`bright${c}` as 'brightRed'] === light[k] && dark[`bright${c}` as 'brightRed'] === dark[k]
}))
check('자홍·청록은 두 모드에서 다른 상수', light.magenta === '#a626a4' && dark.magenta === '#c678dd' && light.cyan === '#0184bc' && dark.cyan === '#56b6c2')
check('스크롤바 색이 두 모드 모두 있다', !!light.scrollbarSliderBackground && !!dark.scrollbarSliderHoverBackground && light.scrollbarSliderActiveBackground !== dark.scrollbarSliderActiveBackground)
check('선택 바탕 상수', light.selectionBackground === '#c7def5' && dark.selectionBackground === '#153a74')

check('빈 표본의 백분위는 0', percentile([], 95) === 0)
const s = summarize([5, 1, 3, 2, 4, 10, 9, 8, 7, 6])
check('p50·p95·최대(정렬 없이 넣어도)', s.n === 10 && s.p50 === 5 && s.p95 === 10 && s.max === 10)
check('표본 하나', JSON.stringify(summarize([7])) === JSON.stringify({ n: 1, p50: 7, p95: 7, max: 7 }))

process.exit(fail ? 1 : 0)
