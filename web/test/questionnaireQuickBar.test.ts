/**
 * 질문지 퀵바 순수 로직 시험. 실행: cd server && npx tsx ../web/test/questionnaireQuickBar.test.ts
 * 다루는 것: 스냅샷 등록·갱신·해제, 전송 줄 보임 전환에 따른 퀵바 표시 판정, 관찰 하단 오프셋 계산.
 * 다루지 못하는 것(화면 확인 필요): IntersectionObserver 실제 동작, 깜빡임 여부.
 */
import { clearQnSnapshot, footerBottomOffset, setQnFooterVisible, setQnSnapshot, shouldShowQnQuickBar, type QnSnapshot } from '../src/lib/questionnaireQuickBar'

let pass = 0
let fail = 0
function eq(name: string, got: unknown, want: unknown) {
  if (JSON.stringify(got) === JSON.stringify(want)) pass++
  else {
    fail++
    console.log(`❌ ${name}: got ${JSON.stringify(got)} want ${JSON.stringify(want)}`)
  }
}

// 모듈 안의 값은 훅으로만 읽히므로 구독 없이 표시 판정 함수와 오프셋 계산만 직접 시험한다.
const snap: QnSnapshot = { done: 2, total: 5, statusText: '모두 추천', asIs: true, busy: false, failed: false, submit: () => {}, scrollToCard: () => {} }

eq('스냅샷이 없으면 퀵바를 숨긴다', shouldShowQnQuickBar(undefined, false), false)
eq('관찰 결과가 아직 없으면 퀵바를 숨긴다(초기 깜빡임 방지)', shouldShowQnQuickBar(snap, undefined), false)
eq('스냅샷이 있고 전송 줄이 안 보이면 퀵바를 보인다', shouldShowQnQuickBar(snap, false), true)
eq('전송 줄이 보이면 퀵바를 숨긴다', shouldShowQnQuickBar(snap, true), false)

// 등록·갱신·해제가 예외 없이 도는지(구독자 없이도) 확인한다.
setQnSnapshot('qn-1', snap)
setQnSnapshot('qn-1', { ...snap, done: 3 })
setQnFooterVisible('qn-1', true)
setQnFooterVisible('qn-1', false)
clearQnSnapshot('qn-1')
clearQnSnapshot('qn-1')
eq('등록·갱신·해제가 예외 없이 끝난다', true, true)

eq('입력창 알약 높이 + 14px 여백', footerBottomOffset(96.2, 150), 111)
eq('알약을 못 찾으면 --composer-h로 대신한다', footerBottomOffset(null, 150), 150)
eq('높이 0이면 --composer-h로 대신한다', footerBottomOffset(0, 150), 150)

console.log(`\n${fail === 0 ? '✅' : '❌'} questionnaireQuickBar: ${pass} PASS / ${fail} FAIL`)
process.exit(fail === 0 ? 0 : 1)
