/** ctxStateOf·ctxOf 단위 테스트 — 새 세션 / 측정값 / 압축 후 재측정 대기(0/0) 구분. */
import { ctxOf, ctxStateOf } from '../src/components/ctxOf'
import type { ConvoItem } from '../src/lib/store'
import type { AetherEvent } from '../src/lib/types'

let pass = 0
let fail = 0
function check(cond: boolean, name: string, detail?: unknown) {
  console.log(`  ${cond ? '✅' : '❌'} ${name}${cond || detail === undefined ? '' : ` — ${JSON.stringify(detail)}`}`)
  if (cond) pass++; else fail++
}

const ctxEv = (seq: number, totalTokens: number, maxTokens: number): AetherEvent => ({
  seq,
  ts: seq * 1000,
  kind: 'ctx',
  totalTokens,
  maxTokens,
  events: [{ type: 'usage_update', seq, part: 0, ts: seq * 1000, provider: 'antigravity', totalTokens, maxTokens }],
})

const localUser: ConvoItem = { seq: -1, ts: 1, kind: 'local_user', text: '안녕' }

{
  const s = ctxStateOf(undefined)
  check(s.known === false && s.pct === null && ctxOf(undefined) === null, '빈 목록은 미관측(known:false, pct:null)', s)
}
{
  const s = ctxStateOf([localUser])
  check(s.known === false && s.pct === null, '사용량 이벤트 없는 새 세션은 미관측(known:false)', s)
}
{
  const items: ConvoItem[] = [ctxEv(1, 300_000, 1_000_000)]
  const s = ctxStateOf(items)
  check(s.known === true && s.pct === 30 && ctxOf(items) === 30, '일반 사용량은 known:true와 반올림 백분율(30%)을 돌려준다', s)
}
{
  const items: ConvoItem[] = [ctxEv(1, 300_000, 1_000_000), ctxEv(2, 0, 0)]
  const s = ctxStateOf(items)
  check(s.known === true && s.pct === null && ctxOf(items) === null, '압축 뒤 0/0 초기화는 known:true, pct:null(재측정 대기)을 돌려준다', s)
}
{
  const items: ConvoItem[] = [ctxEv(1, 300_000, 1_000_000), ctxEv(2, 0, 0), ctxEv(3, 20_000, 1_000_000)]
  const s = ctxStateOf(items)
  check(s.known === true && s.pct === 2 && ctxOf(items) === 2, '다음 턴 새 사용량이 오면 즉시 2%로 갱신된다', s)
}

console.log(`\n${fail ? '❌' : '✅'} ctxState: ${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
