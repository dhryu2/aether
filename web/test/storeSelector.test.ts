/**
 * 선택 구독(useStoreSelector의 바탕인 createStoreSelector)과 얕은 비교 시험. 앱을 띄우지 않는다.
 *
 * 왜 검사하나: 대화 칸은 자기 세션 조각만 구독해서, 다른 칸에 응답이 흘러들 때 다시 그리지 않아야 한다.
 * 선택 결과의 참조가 매번 바뀌면 구독을 나눈 의미가 사라지고, 반대로 바뀐 것을 놓치면 화면이 굳는다.
 *
 * 실행: npx tsx web/test/storeSelector.test.ts
 */
import { __setStateForTest, actions, createStoreSelector, getState, shallowEqual, showLoadMask, type State } from '../src/lib/store'

let pass = 0
let fail = 0
function check(ok: boolean, label: string) {
  if (ok) { pass++; console.log(`  ✅ ${label}`) }
  else { fail++; console.log(`  ❌ ${label}`) }
}

console.log('──────── 얕은 비교 ────────')
const shared = [1]
check(shallowEqual({ a: 1, b: shared }, { a: 1, b: shared }), '칸마다 같은 참조면 같다')
check(!shallowEqual({ a: 1, b: [1] }, { a: 1, b: [1] }), '안쪽 배열이 새 참조면 다르다(한 단계만 본다)')
check(!shallowEqual({ a: 1 }, { a: 1, b: undefined }), '칸 수가 다르면 다르다')
check(!shallowEqual({ a: 1, c: 2 }, { a: 1, b: 2 }), '칸 이름이 다르면 다르다')
check(shallowEqual(NaN, NaN) && !shallowEqual(0, -0), '원시값은 Object.is로 본다')
check(!shallowEqual([1, 2], { 0: 1, 1: 2 }), '배열과 객체는 다르다')
check(!shallowEqual<unknown>(null, {}), 'null과 객체는 다르다')

console.log('\n──────── 관계없는 상태가 바뀌면 같은 참조 ────────')
__setStateForTest({ convos: { a: [], b: [] } })
const pick = (s: State) => ({ items: s.convos.a, narrow: s.isNarrow })
const select = createStoreSelector<ReturnType<typeof pick>>()
const first = select(pick, shallowEqual)
check(select(pick, shallowEqual) === first, '상태가 그대로면 다시 계산하지 않고 같은 참조')
actions.openShortcuts()
check(select(pick, shallowEqual) === first, '★ 관계없는 값(단축키 창)이 바뀌어도 같은 참조 — 다시 그리지 않는다')
__setStateForTest({ convos: { ...getState().convos, b: [] } })
check(select(pick, shallowEqual) === first, '★ 다른 세션(b)의 대화가 바뀌어도 같은 참조')
actions.closeShortcuts()

console.log('\n──────── 관계있는 상태가 바뀌면 새 값 ────────')
__setStateForTest({ convos: { ...getState().convos, a: [] } })
const second = select(pick, shallowEqual)
check(second !== first && second.items === getState().convos.a, '★ 이 세션(a)의 대화가 바뀌면 새 값을 준다')

console.log('\n──────── eq 없이 쓰면 Object.is ────────')
const selectMask = createStoreSelector<boolean>()
__setStateForTest({ booting: true, reconnectMask: false })
check(selectMask(showLoadMask) === true, '덮개 켜짐')
__setStateForTest({ booting: false })
check(selectMask(showLoadMask) === false, '덮개 꺼짐을 놓치지 않는다')

console.log('\n──────── 선택 함수가 바뀌면 다시 계산 ────────')
// 칸의 세션 id가 바뀌면 선택 함수도 바뀐다. 상태가 그대로라고 옛 세션의 결과를 돌려주면 안 된다.
const selectId = createStoreSelector<string>()
const selA = () => 'a'
const selB = () => 'b'
check(selectId(selA) === 'a' && selectId(selB) === 'b', '★ 상태가 그대로여도 선택 함수가 바뀌면 새로 고른다')

console.log(`\n${fail === 0 ? '✅' : '❌'} storeSelector: ${pass} PASS / ${fail} FAIL`)
process.exit(fail === 0 ? 0 : 1)
