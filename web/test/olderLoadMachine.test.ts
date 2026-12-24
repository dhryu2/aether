import { canApplyPrependAnchor, canFetchOlder, isOlderStalled, OLDER_IDLE, olderLoadNext, type OlderLoadEvent, type OlderLoadState } from '../src/components/stream/olderLoadMachine'

let pass = 0
let fail = 0
function check(cond: boolean, name: string, detail?: unknown) {
  console.log(`  ${cond ? '✅' : '❌'} ${name}${cond || detail === undefined ? '' : ` — ${JSON.stringify(detail)}`}`)
  if (cond) pass++; else fail++
}
const run = (evs: OlderLoadEvent[], from: OlderLoadState = OLDER_IDLE) => evs.reduce(olderLoadNext, from)

check(run([{ type: 'fetch', cursor: 10 }]).phase === 'fetching', 'idle → fetching')
check(run([{ type: 'fetch', cursor: 10 }, { type: 'fetched', cursor: 10, changed: true, anchored: true }]).phase === 'settling', '성공 + 앵커 → settling')
check(run([{ type: 'fetch', cursor: 10 }, { type: 'fetched', cursor: 10, changed: true, anchored: false }]).phase === 'idle', '성공 + 앵커 없음(빈 대화 탐색) → idle')
check(run([{ type: 'fetch', cursor: 10 }, { type: 'fetched', cursor: 10, changed: true, anchored: true }, { type: 'settled' }]).phase === 'idle', 'settling → settled → idle')
{
  const s = run([{ type: 'fetch', cursor: 10 }, { type: 'fetched', cursor: 10, changed: false, anchored: true }])
  check(s.phase === 'idle' && s.failedAt === 10, '실패·빈 페이지 → idle + 실패 지점 기록', s)
}
check(run([{ type: 'expand' }]).phase === 'settling', '로컬 창 확장 → settling')
check(run([{ type: 'expand' }, { type: 'fetch', cursor: 10 }]).phase === 'settling', 'settling 중에는 새 불러오기를 시작하지 않는다')
check(run([{ type: 'fetch', cursor: 10 }, { type: 'expand' }]).phase === 'fetching', 'fetching 중에는 창 확장을 시작하지 않는다')
check(run([{ type: 'fetch', cursor: 10 }, { type: 'fetch', cursor: 20 }]).cursor === 10, '진행 중 요청은 덮어쓰지 않는다')
{
  const s = run([{ type: 'fetch', cursor: 10 }, { type: 'reset' }, { type: 'fetched', cursor: 10, changed: false, anchored: true }])
  check(s.phase === 'idle' && s.failedAt === null, '리셋 뒤 늦게 온 옛 응답은 무시')
}
{
  const s = run([{ type: 'fetch', cursor: 10 }, { type: 'fetched', cursor: 99, changed: false, anchored: true }])
  check(s.phase === 'fetching', '다른 지점의 응답은 무시')
}
check(run([{ type: 'settled' }]).phase === 'idle', 'idle에서 settled는 무시')
check(run([{ type: 'fetch', cursor: 10 }, { type: 'settled' }]).phase === 'fetching', 'fetching 중 settled는 무시')

const older = { oldestSeq: 10, hasOlder: true, loading: false }
check(canFetchOlder(OLDER_IDLE, older, false), 'idle + 과거 있음 → 허용')
check(!canFetchOlder(OLDER_IDLE, { ...older, hasOlder: false }, false), '과거 없음 → 거절')
check(!canFetchOlder(OLDER_IDLE, { ...older, loading: true }, false), '스토어가 로딩 중 → 거절')
check(!canFetchOlder(run([{ type: 'expand' }]), older, false), 'settling 중 → 거절')
{
  const failed = run([{ type: 'fetch', cursor: 10 }, { type: 'fetched', cursor: 10, changed: false, anchored: true }])
  check(!canFetchOlder(failed, older, true), '자동 경로는 실패 지점을 다시 시도하지 않는다')
  check(canFetchOlder(failed, older, false), '사용자 스크롤은 실패 지점도 다시 시도할 수 있다')
  check(canFetchOlder(failed, { ...older, oldestSeq: 5 }, true), '지점이 바뀌면 자동 경로도 다시 허용')
  check(isOlderStalled(failed, older), '실패 지점에 멈춰 있으면 재시도 UI를 보인다')
  check(!isOlderStalled(failed, { ...older, oldestSeq: 5 }), '경계가 앞으로 이동했으면 멈춤 상태가 아니다')
  check(!isOlderStalled(failed, { ...older, loading: true }), '로딩 중에는 멈춤 상태가 아니다')
  check(!isOlderStalled(failed, { ...older, hasOlder: false }), '더 이상 과거가 없으면 멈춤 상태가 아니다')
  const retried = run([{ type: 'fetch', cursor: 10 }], failed)
  check(retried.phase === 'fetching' && retried.failedAt === null && !isOlderStalled(retried, older), '재시도 시작 시 실패 지점을 비우고 로딩 상태로 돌아간다', retried)
  const recovered = run([{ type: 'fetched', cursor: 10, changed: true, anchored: true }], retried)
  check(recovered.phase === 'settling' && recovered.failedAt === null, '재시도 성공 시 실패 지점이 남지 않는다', recovered)
}
check(!canFetchOlder(OLDER_IDLE, undefined, false), '페이징 정보 없음 → 거절')
check(!canApplyPrependAnchor(true, true), '서버 응답 대기 중(olderLoading=true)에는 라이브 이벤트로 앵커를 소비하지 않는다')
check(canApplyPrependAnchor(false, true), '응답 반영 커밋(olderLoading=false)에서 보류 앵커를 소비한다')
check(!canApplyPrependAnchor(false, false), '앵커가 없으면 소비하지 않는다')
check(run([{ type: 'fetch', cursor: 10 }, { type: 'fetched', cursor: 10, changed: true, anchored: false }]).phase === 'idle', '앵커가 이미 정리된 뒤 도착한 성공 응답은 settling에 갇히지 않고 idle로 간다')

console.log(`\n${fail === 0 ? '✅' : '❌'} olderLoadMachine: ${pass} PASS / ${fail} FAIL`)
process.exit(fail === 0 ? 0 : 1)
