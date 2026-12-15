import assert from 'node:assert/strict'
import * as ms from '../src/lib/modalStack'

const card = (n: string) => ({ n }) as unknown as HTMLElement
ms.push('a')
ms.setPhoneSheet('a', true, card('a'))
ms.setPhoneSheet('b', true, card('b')) // 항목이 없어도 만든다(자식 효과가 먼저 돈다)
ms.push('b') // 중복 push는 무시
ms.push('c') // 시트가 아닌 모달(확인창)
assert.equal(ms.getSnapshot().length, 3)
assert.equal(ms.phoneSheetCount(), 2)
assert.equal(ms.isTop('c'), true)
assert.equal(ms.isTop('b'), false)
assert.equal(ms.coveredBy('a'), 2)
assert.equal(ms.coveredBy('c'), 0)
assert.equal(ms.coveredBy('zz'), 0)
assert.equal((ms.sheetCardBelow('b') as unknown as { n: string }).n, 'a')
assert.equal((ms.sheetCardBelow('c') as unknown as { n: string }).n, 'b') // 시트 아닌 모달 아래의 시트도 찾는다
assert.equal(ms.sheetCardBelow('a'), null)

// 구독과 불변 스냅샷
let calls = 0
const un = ms.subscribe(() => { calls++ })
const before = ms.getSnapshot()
ms.remove('c')
assert.equal(calls, 1)
assert.notEqual(ms.getSnapshot(), before)
assert.equal(before.length, 3)
ms.remove('c') // 없는 항목 제거는 알리지 않는다
assert.equal(calls, 1)
un()

ms.setPhoneSheet('b', false, null)
assert.equal(ms.phoneSheetCount(), 1)
ms.remove('b'); ms.remove('a')
assert.equal(ms.getSnapshot().length, 0)
assert.equal(ms.isTop('a'), false)
console.log('modalStack ok')
