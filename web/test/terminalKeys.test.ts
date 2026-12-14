/**
 * 터미널 폰 키 줄 바이트, Ctrl 조합, 화면이 아는 막힘 사유 시험. 실행: npx tsx web/test/terminalKeys.test.ts
 */
import { applyCtrl, specialKeyBytes } from '../src/lib/terminalKeys'
import { createHangulInput, createTouchScroll, presenceBlockReason } from '../src/lib/terminal'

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
  sw.start(50, 1)
  check('새로 손대면 쌓인 나머지를 버린다', sw.move(45, 1) === 0)
  check('다른 손가락(id 변경)으로 바뀌면 기준점을 새로 잡아 뛰지 않는다', sw.move(300, 2) === 0 && sw.move(288, 2) === 1)
  sw.end()
  check('터치 종료 뒤엔 scrolling 상태가 꺼진다', sw.scrolling() === false)
}

// Safari 한글: 조합 이벤트 없이 insertText·insertReplacementText만 온다
{
  const sent: string[] = []
  let shown = ''
  const h = createHangulInput((t) => sent.push(t), (t) => { shown = t })
  const type = (kind: string, data: string | null) => { const blocked = h.keydown(229); return blocked && h.input(kind, data) }
  type('insertText', 'ㅎ'); type('insertReplacementText', '하'); type('insertReplacementText', '한')
  check('조합 중엔 보내지 않고 미리 보여 준다', sent.length === 0 && shown === '한')
  type('insertText', 'ㄱ')
  check('다음 자모가 오면 앞 글자를 보낸다', sent.join('|') === '한' && shown === 'ㄱ')
  type('insertReplacementText', '그'); type('insertReplacementText', '글')
  check('Enter(일반 키)는 붙든 글자를 먼저 보내고 xterm에 넘긴다', h.keydown(13) === false && sent.join('|') === '한|글' && shown === '')
  type('insertText', 'ㅇ'); type('deleteContentBackward', null)
  check('조합 중 지우기는 붙든 자모만 버린다', sent.join('|') === '한|글' && shown === '')
  check('붙든 게 없으면 지우기는 DEL', type('deleteContentBackward', null) && sent.at(-1) === '\x7f')
  type('insertText', 'ㅇ'); type('insertReplacementText', '아'); type('insertText', '.')
  check('입력기가 처리한 기호는 앞 글자 뒤에 보낸다', sent.slice(-2).join('|') === '아|.')
  type('insertText', 'ㅎ'); type('insertReplacementText', '해')
  check('Shift는 붙든 글자를 보내지 않는다', h.keydown(16) === false && shown === '해')
  type('insertReplacementText', '했'); h.keydown(13)
  check('쌍자음 받침이 한 글자로 나간다', sent.at(-1) === '했' && !sent.includes('해'))
  type('insertText', '가')
  check('Safari 한글 모드에서 화살표·Esc가 keyCode 229로 와도 조합 글자를 보내고 xterm으로 넘긴다', h.keydown(229, 'ArrowLeft') === false && sent.at(-1) === '가' && h.keydown(229, 'Escape') === false)
  h.composition(true)
  check('표준 조합 이벤트가 오면 xterm에 맡긴다', h.keydown(229) === false && h.input('insertText', '가') === false)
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
