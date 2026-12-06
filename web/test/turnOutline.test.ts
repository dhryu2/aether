/**
 * 대화 내 턴 목차(Turn Outline) 생성 단위 테스트.
 * 실행: npx tsx web/test/turnOutline.test.ts
 */
import assert from 'node:assert/strict'
import { buildTurnOutline } from '../src/lib/turnOutline'
import type { ConvoItem } from '../src/lib/store'

const items: ConvoItem[] = [
  { seq: 1, ts: 1000, kind: 'user_msg', text: '첫 번째 작업 요청입니다' },
  { seq: 2, ts: 1100, kind: 'agent', events: [{ type: 'tool_call', callId: 'c0', name: 'edit', toolKind: 'file_change', paths: ['src/a.ts', 'src/b.ts'] }] },
  { seq: 3, ts: 1200, kind: 'agent', events: [{ type: 'turn_completed', status: 'ok' }] },
  { seq: 4, ts: 2000, kind: 'user_msg', text: '   두 번째 요청\n줄바꿈 포함   ' },
  { seq: 5, ts: 2100, kind: 'agent', events: [{ type: 'tool_result', callId: 'c1', output: 'fail', isError: true }] },
  { seq: 6, ts: 2200, kind: 'agent', events: [{ type: 'turn_completed', status: 'failed' }] },
]

const outline = buildTurnOutline(items)
assert.equal(outline.length, 2)
assert.equal(outline[0].turnNo, 1)
assert.equal(outline[0].seq, 1)
assert.equal(outline[0].fileEdits, 2)
assert.equal(outline[0].hasError, false)

assert.equal(outline[1].turnNo, 2)
assert.equal(outline[1].seq, 4)
assert.equal(outline[1].preview, '두 번째 요청 줄바꿈 포함')
assert.equal(outline[1].hasError, true)

assert.deepEqual(buildTurnOutline([]), [])
console.log('✅ turnOutline: 3/3 통과')
