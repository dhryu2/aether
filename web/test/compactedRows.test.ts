/**
 * 정리된 세션 목록 규칙 — 방에 있는 것 제외, 제목·폴더 이름 검색, 최근 활동 순, 제목 대체.
 *   실행: npx tsx web/test/compactedRows.test.ts
 */
import { compactedAsListItem, compactedRows, compactedTitle } from '../src/lib/sessionGroups'

let pass = 0
let fail = 0
function eq(name: string, got: unknown, want: unknown) {
  const ok = JSON.stringify(got) === JSON.stringify(want)
  if (ok) pass++
  else fail++
  console.log(`${ok ? '✅' : '❌'} ${name}${ok ? '' : ` — ${JSON.stringify({ got, want })}`}`)
}

const c = (id: string, displayName: string | null, cwd: string | null, lastActivityAt: number) => ({ id, displayName, cwd, model: null, createdAt: 10, lastActivityAt })
const list = [c('a', 'Alpha 작업', '/repo/alpha', 100), c('b', null, '/repo/Beta', 300), c('c', '세 번째', null, 200), c('d', 'dup', '/repo/dup', 400)]

eq('방에 있는 id는 뺀다', compactedRows(list, [{ id: 'dm:d', sourceSessionId: 'd' }], '').map((x) => x.id), ['b', 'c', 'a'])
eq('최근 활동 내림차순', compactedRows(list, [], '').map((x) => x.id), ['d', 'b', 'c', 'a'])
eq('제목은 대소문자 무시로 찾는다', compactedRows(list, [], 'ALPHA').map((x) => x.id), ['a'])
eq('폴더 이름으로도 찾는다', compactedRows(list, [], 'beta').map((x) => x.id), ['b'])
eq('제목과 폴더 이름이 둘 다 비어도 안 깨진다', compactedRows([c('e', null, null, 1)], [], 'x'), [])
eq('원본 배열은 그대로', list.map((x) => x.id), ['a', 'b', 'c', 'd'])
eq('제목이 있으면 제목', compactedTitle(list[0], '없음'), 'Alpha 작업')
eq('제목이 없으면 폴더 이름', compactedTitle(list[1], '없음'), 'Beta')
eq('둘 다 없으면 대체 문구', compactedTitle(c('e', ' ', null, 1), '없음'), '없음')
eq('삭제 확인용 항목', compactedAsListItem(list[0]), {
  id: 'a', cwd: '/repo/alpha', displayName: 'Alpha 작업', provider: '', model: '', permissionMode: 'manual', status: 'ended', createdAt: 10, lastActivityAt: 100,
})

console.log(`\n${pass} passed, ${fail} failed`)
if (fail) process.exit(1)
