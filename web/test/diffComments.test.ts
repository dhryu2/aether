/**
 * diff 줄 지적 모으기(lib/diffComments) 시험.
 *   실행: npx tsx web/test/diffComments.test.ts
 */
import { clearDiffComments, diffComments, formatDiffComments, removeDiffComment, sameLine, saveDiffComment, subscribeDiffComments, type DiffLine } from '../src/lib/diffComments'
import { stream } from '../src/lib/i18n/stream'
import { appendMention } from '../src/lib/projectFiles'

let pass = 0
let fail = 0
function eq(name: string, actual: unknown, expected: unknown) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected)
  if (ok) pass++
  else fail++
  console.log(`${ok ? '✅' : '❌'} ${name}${ok ? '' : ` — ${JSON.stringify({ actual, expected })}`}`)
}
const tr = (locale: 'ko' | 'en') => (key: string) => stream[key][locale]
const line = (path: string, n: number | null, extra: Partial<DiffLine> = {}): DiffLine => ({ path, part: 'turn:0', side: 'add', line: n, row: n ?? 0, code: `const x${n} = 1`, ...extra })
const texts = (scope: string) => diffComments(scope).map((c) => [c.path, c.line, c.text])

let calls = 0
const off = subscribeDiffComments(() => calls++)

saveDiffComment('a', line('src/b.ts', 12), '  이름을 바꿔 주세요 ')
saveDiffComment('a', line('src/a.ts', 3), '여긴 왜 지웠나요?')
saveDiffComment('a', line('src/b.ts', 4), '첫 줄\n둘째 줄')
eq('여러 파일과 줄의 지적이 쌓인다. 앞뒤 공백은 뗀다', texts('a'), [['src/b.ts', 12, '이름을 바꿔 주세요'], ['src/a.ts', 3, '여긴 왜 지웠나요?'], ['src/b.ts', 4, '첫 줄\n둘째 줄']])
eq('다른 자리와 섞이지 않는다', diffComments('b'), [])
eq('빈 자리는 늘 같은 배열이다(다시 그리기 방지)', diffComments('b') === diffComments('c'), true)

saveDiffComment('a', line('src/a.ts', 3), '되살려 주세요')
eq('같은 줄에 다시 쓰면 고친다', texts('a')[1], ['src/a.ts', 3, '되살려 주세요'])
eq('건수는 그대로다', diffComments('a').length, 3)
const before = calls
saveDiffComment('a', line('src/a.ts', 3), '되살려 주세요')
saveDiffComment('a', line('src/z.ts', 9), '   ')
eq('같은 글이나 빈 글은 아무것도 바꾸지 않는다', [calls - before, diffComments('a').length], [0, 3])

saveDiffComment('a', line('src/a.ts', 3, { side: 'del' }), '지운 줄')
saveDiffComment('a', line('src/a.ts', 3, { part: 'turn:1' }), '다른 조각')
eq('줄 번호가 같아도 지운 줄과 다른 조각은 따로다', diffComments('a').length, 5)
saveDiffComment('a', line('src/a.ts', 3, { part: 'turn:1' }), '')
eq('빈 글로 저장하면 지워진다', diffComments('a').length, 4)
removeDiffComment('a', diffComments('a')[3].id)
eq('하나만 지운다', texts('a').map((x) => x[2]), ['이름을 바꿔 주세요', '되살려 주세요', '첫 줄\n둘째 줄'])

eq('줄 번호가 있으면 순서가 밀려도 같은 줄, 내용이 바뀌면 다른 줄', [sameLine(line('p', 5), line('p', 5, { row: 99 })), sameLine(line('p', 5), line('p', 5, { code: '다름' }))], [true, false])
eq('줄 번호를 모르면 순서로 가른다', [sameLine(line('p', null, { row: 1 }), line('p', null, { row: 2 })), sameLine(line('p', null, { row: 1 }), line('p', null, { row: 1 }))], [false, true])

saveDiffComment('a', line('src/b.ts', 2, { side: 'del', code: '\tconst `old` = 1' }), '이건 남겨요')
saveDiffComment('a', line('src/c.ts', null, { side: 'ctx', code: '' }), '빈 줄')
eq('입력창 글: 파일은 지적한 순서, 그 안은 줄 순서', formatDiffComments(diffComments('a'), tr('ko')), `아래 지적을 반영해 주세요.

1. src/b.ts:2 (지운 줄)
   - const \`old\` = 1
   지적: 이건 남겨요

2. src/b.ts:4
   + const x4 = 1
   지적: 첫 줄
   둘째 줄

3. src/b.ts:12
   + const x12 = 1
   지적: 이름을 바꿔 주세요

4. src/a.ts:3
   + const x3 = 1
   지적: 되살려 주세요

5. src/c.ts
   지적: 빈 줄`)
eq('영어 글', formatDiffComments(diffComments('a').slice(0, 1), tr('en')), 'Please address these comments.\n\n1. src/b.ts:12\n   + const x12 = 1\n   Comment: 이름을 바꿔 주세요')
saveDiffComment('long', line('l.ts', 1, { code: 'y'.repeat(500) }), 'x')
eq('긴 코드 줄은 줄인다', formatDiffComments(diffComments('long'), tr('ko')).length < 300, true)

const kept = diffComments('a')
clearDiffComments('a')
eq('비워도 이미 받은 목록은 그대로다', [diffComments('a').length, kept.length], [0, 5])
eq('여러 줄 글은 쓰던 글과 빈 줄로 나눠 붙는다', appendMention('쓰던 글 ', '가\n나'), '쓰던 글\n\n가\n나')
off()
const last = calls
clearDiffComments('long')
eq('구독을 끊으면 알리지 않는다', calls, last)

console.log(`\n${fail === 0 ? '✅' : '❌'} diffComments: ${pass} pass / ${fail} fail`)
process.exit(fail === 0 ? 0 : 1)
