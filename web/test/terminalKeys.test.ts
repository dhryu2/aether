/**
 * 터미널 폰 키 줄 바이트, Ctrl 조합, 화면이 아는 막힘 사유 시험. 실행: npx tsx web/test/terminalKeys.test.ts
 */
import { applyCtrl, specialKeyBytes } from '../src/lib/terminalKeys'
import { createTouchScroll, presenceBlockReason } from '../src/lib/terminal'

let fail = 0
const check = (name: string, ok: boolean) => {
  console.log(`${ok ? 'PASS' : 'FAIL'}: ${name}`)
  if (!ok) fail++
}

// 특수키 바이트
check('Esc', specialKeyBytes('esc', false) === '\x1b')
check('Tab·⇧Tab·Enter', specialKeyBytes('tab', false) === '\t' && specialKeyBytes('shiftTab', false) === '\x1b[Z' && specialKeyBytes('enter', false) === '\r')
check('방향키 기본 모드는 ESC [', specialKeyBytes('up', false) === '\x1b[A' && specialKeyBytes('left', false) === '\x1b[D')
check('앱 커서 모드는 ESC O', specialKeyBytes('up', true) === '\x1bOA' && specialKeyBytes('down', true) === '\x1bOB' && specialKeyBytes('right', true) === '\x1bOC' && specialKeyBytes('left', true) === '\x1bOD')
check('앱 커서 모드가 Esc·Tab에는 영향 없음', specialKeyBytes('esc', true) === '\x1b' && specialKeyBytes('tab', true) === '\t')

// 손가락 끌기 → 줄 수(줄 높이 10)
{
  const sw = createTouchScroll(() => 10)
  sw.start(100)
  check('줄 높이 미만은 0줄, 나머지는 쌓인다', sw.move(95) === 0 && sw.move(88) === 1)
  check('아래로 끌면 위(지난 내용)로 간다', sw.move(118) === -2)
  sw.start(50)
  check('새로 손대면 쌓인 나머지를 버린다', sw.move(45) === 0)
}

// Ctrl 조합
check('Ctrl+c = 0x03, 대문자도 같음', applyCtrl('c') === '\x03' && applyCtrl('C') === '\x03')
check('Ctrl+a·z', applyCtrl('a') === '\x01' && applyCtrl('z') === '\x1a')
check('Ctrl+[ = Esc, Ctrl+Space = NUL', applyCtrl('[') === '\x1b' && applyCtrl(' ') === '\x00')
check('바꿀 수 없는 입력은 그대로', applyCtrl('한') === '한' && applyCtrl('1') === '1' && applyCtrl('abc') === 'abc')

// 키 줄의 키는 Ctrl이 켜져 있어도 원래 바이트 그대로다(Ctrl만 꺼진다)
check('Ctrl 조합 뜻이 없는 키 줄 바이트는 그대로', (['esc', 'tab', 'shiftTab', 'enter', 'up', 'down', 'left', 'right'] as const).every((k) => applyCtrl(specialKeyBytes(k, false)) === specialKeyBytes(k, false) && applyCtrl(specialKeyBytes(k, true)) === specialKeyBytes(k, true)))

// 화면이 아는 막힘 사유
const base = { attention: 'idle' as const }
check('막힘 없음', presenceBlockReason({ ...base }) === undefined && presenceBlockReason(undefined) === undefined)
check('보관', presenceBlockReason({ ...base, archivedAt: 1 }) === 'archived')
check('카드 대기', presenceBlockReason({ attention: 'waiting', attentionKind: 'permission' }) === 'waiting')
check('한도 대기는 카드가 아니다', presenceBlockReason({ attention: 'waiting', attentionKind: 'rate_limit' }) === undefined)
check('일하는 중', presenceBlockReason({ attention: 'running' }) === 'busy')
check('뒤 작업', presenceBlockReason({ attention: 'background', backgroundTasks: [{ id: 'b', label: 'x' } as never] }) === 'background')
check('자동 재개 예약', presenceBlockReason({ ...base, autoResume: { at: 5 } as never }) === 'auto_resume')
check('포기한 예약은 막지 않는다', presenceBlockReason({ ...base, autoResume: { gaveUp: true } as never }) === undefined)
check('넘기기 작성 중', presenceBlockReason({ ...base, handoffState: 'writing' }) === 'handoff')
check('한도 대기 넘기기는 예약 취소로 안내', presenceBlockReason({ ...base, handoffState: 'waiting_limit', autoResume: { at: 5 } as never }) === 'auto_resume')

if (fail) {
  console.log(`\n${fail}건 실패`)
  process.exit(1)
}
console.log('\n통과')
