/**
 * 턴 결과 카드 자리(withTurnReceipts)와 결정 메모 줄(appendDecisions) 시험.
 *   실행: npx tsx web/test/turnReceipt.test.ts
 */
import type { ConvoItem } from '../src/lib/store'
import { appendDecisions } from '../src/lib/projectNotes'
import { buildStreamSegments, withTurnReceipts } from '../src/lib/streamSegments'

let pass = 0
let fail = 0
function eq(name: string, actual: unknown, expected: unknown) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected)
  if (ok) pass++
  else fail++
  console.log(`${ok ? '✅' : '❌'} ${name}${ok ? '' : ` — ${JSON.stringify({ actual, expected })}`}`)
}

let seq = 0
const at = (e: object) => ({ seq: ++seq, ts: seq, ...e }) as unknown as ConvoItem
const user = (text: string) => at({ kind: 'user_msg', text })
/** provider 표시는 결과에 영향을 주지 않는다. */
const wire = (provider: string, ...parts: object[]) => at({ kind: 'wire', events: parts.map((p, part) => ({ provider, seq: seq + 1, part, ts: 1, ...p })) })
const call = (toolId: string, toolKind: string, extra: object = {}) => ({ type: 'tool_call', toolId, name: 'x', toolKind, input: {}, ...extra })
const res = (toolId: string, isError = false) => ({ type: 'tool_result', toolId, output: 'o', isError })
const plan = (...status: string[]) => ({ type: 'plan_update', items: status.map((s, i) => ({ text: `${i}`, status: s })) })
const done = { type: 'turn_completed', status: 'ok' }

const receipts = (items: ConvoItem[]) => {
  const built = buildStreamSegments({ items, turn: 'idle', providerName: 'x', answers: {}, t: (k) => k })
  return withTurnReceipts(built.segs, items)
}
const cards = (items: ConvoItem[]) => receipts(items).flatMap((s) => (s.kind === 'receipt' ? [[s.turnSeq, s.endSeq, s.hint.files, s.hint.failed, s.hint.todos]] : []))

for (const p of ['claude', 'codex', 'grok', 'ollama', 'antigravity']) {
  seq = 0
  eq(`${p}: 턴마다 바뀐 파일과 마지막 실패를 센다`, cards([
    user('하나'),
    wire(p, call('a', 'file_change', { paths: ['a.ts', 'b.ts'] }), res('a')), wire(p, call('b', 'file_change', { paths: ['c.ts'] }), res('b', true)),
    wire(p, call('c', 'bash', { target: 'x' }), res('c', true)), wire(p, call('d', 'bash', { target: 'y' }), res('d')), wire(p, done),
    user('둘'), wire(p, call('e', 'bash', { target: 'z' }), res('e', true)), wire(p, done),
  ]), [[1, 6, 2, 0, 0], [7, 9, 0, 1, 0]])
}
seq = 0
eq('읽기만 한 턴과 대화만 한 턴에는 카드가 없다', cards([user('하나'), wire('x', call('a', 'file_read'), res('a')), wire('x', done), user('둘'), wire('x', { type: 'text', text: '답' }), wire('x', done)]), [])
seq = 0
eq('남은 할 일은 다음 턴에도 센다', cards([user('하나'), wire('x', plan('pending', 'completed')), wire('x', done), user('둘'), wire('x', done), user('셋'), wire('x', plan('completed')), wire('x', done)]), [[1, 3, 0, 0, 1], [4, 5, 0, 0, 1]])
seq = 0
eq('도는 턴과, 턴을 연 말이 아직 없는 위쪽 턴에는 없다', cards([wire('x', call('a', 'bash'), res('a')), wire('x', done), user('둘'), wire('x', call('b', 'bash'), res('b'))]), [])
seq = 0
const twice = [user('하나'), wire('x', call('a', 'bash'), res('a')), wire('x', done), wire('x', call('b', 'bash'), res('b')), wire('x', done)]
eq('한 턴에 결과가 둘이면 마지막 뒤에 하나만', receipts(twice).filter((s) => s.kind === 'result' || s.kind === 'receipt').map((s) => [s.kind, s.seq]), [['result', 3], ['result', 5], ['receipt', 5]])

const one = [{ question: ' 저장소는\n무엇? ', answer: 'SQLite' }]
eq('빈 메모', appendDecisions('', one, '2026-01-02'), '- 2026-01-02 저장소는 무엇? → SQLite\n')
eq('글 뒤에는 빈 줄을 둔다', appendDecisions('# 메모\n본문\n\n', one, '2026-01-02'), '# 메모\n본문\n\n- 2026-01-02 저장소는 무엇? → SQLite\n')
const once = appendDecisions('', one, '2026-01-02')
eq('목록 뒤에는 이어 붙인다', appendDecisions(once, [{ question: '색', answer: '파랑' }], '2026-01-03'), `${once}- 2026-01-03 색 → 파랑\n`)
eq('같은 결정은 다른 날 눌러도 다시 적지 않는다', appendDecisions(once, one, '2026-01-09') === once, true)
eq('답이 바뀌면 새 줄로 남는다', appendDecisions(once, [{ question: '저장소는 무엇?', answer: '파일' }], '2026-01-09').split('\n').length, 3)

console.log(`\n${fail === 0 ? '✅' : '❌'} turnReceipt: ${pass} pass / ${fail} fail`)
process.exit(fail === 0 ? 0 : 1)
