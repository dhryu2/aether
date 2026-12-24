import { api } from '../src/lib/api'
import { __ingestForTest, __setOlderForTest, actions, getState } from '../src/lib/store'
import { canApplyPrependAnchor, canExpandWindow, canFetchOlder, isOlderStalled, OLDER_IDLE, olderLoadNext, type OlderLoadEvent, type OlderLoadState } from '../src/components/stream/olderLoadMachine'

let pass = 0
let fail = 0
function check(cond: boolean, name: string, detail?: unknown) {
  console.log(`  ${cond ? '✅' : '❌'} ${name}${cond || detail === undefined ? '' : ` — ${JSON.stringify(detail)}`}`)
  if (cond) pass++; else fail++
}
const run = (evs: OlderLoadEvent[], from: OlderLoadState = OLDER_IDLE) => evs.reduce(olderLoadNext, from)

async function main() {
  check(run([{ type: 'fetch', cursor: 10, prependRev: 0 }]).phase === 'fetching', 'idle → fetching')
  check(run([{ type: 'fetch', cursor: 10, prependRev: 0 }, { type: 'fetched', cursor: 10, changed: true, anchored: true }]).phase === 'settling', '성공 + 앵커 → settling')
  check(run([{ type: 'fetch', cursor: 10, prependRev: 0 }, { type: 'fetched', cursor: 10, changed: true, anchored: false }]).phase === 'idle', '성공 + 앵커 없음(빈 대화 탐색) → idle')
  check(run([{ type: 'fetch', cursor: 10, prependRev: 0 }, { type: 'fetched', cursor: 10, changed: true, anchored: true }, { type: 'settled' }]).phase === 'idle', 'settling → settled → idle')
  {
    const s = run([{ type: 'fetch', cursor: 10, prependRev: 2 }, { type: 'fetched', cursor: 10, changed: false, anchored: true }])
    check(s.phase === 'idle' && s.failedAt === 10 && s.anchorAfterRev === null, '실패·빈 페이지 → idle + 실패 지점 기록 + 앵커 기준 초기화', s)
  }
  check(run([{ type: 'expand' }]).phase === 'settling', '로컬 창 확장 → settling')
  check(run([{ type: 'expand' }, { type: 'fetch', cursor: 10, prependRev: 0 }]).phase === 'settling', 'settling 중에는 새 불러오기를 시작하지 않는다')
  check(run([{ type: 'fetch', cursor: 10, prependRev: 0 }, { type: 'expand' }]).phase === 'fetching', 'fetching 중에는 창 확장을 시작하지 않는다')
  check(run([{ type: 'fetch', cursor: 10, prependRev: 0 }, { type: 'fetch', cursor: 20, prependRev: 0 }]).cursor === 10, '진행 중 요청은 덮어쓰지 않는다')
  {
    const s = run([{ type: 'fetch', cursor: 10, prependRev: 0 }, { type: 'reset' }, { type: 'fetched', cursor: 10, changed: false, anchored: true }])
    check(s.phase === 'idle' && s.failedAt === null && s.anchorAfterRev === null, '리셋 뒤 늦게 온 옛 응답은 무시')
  }
  {
    const s = run([{ type: 'fetch', cursor: 10, prependRev: 0 }, { type: 'fetched', cursor: 99, changed: false, anchored: true }])
    check(s.phase === 'fetching', '다른 지점의 응답은 무시')
  }
  check(run([{ type: 'settled' }]).phase === 'idle', 'idle에서 settled는 무시')
  check(run([{ type: 'fetch', cursor: 10, prependRev: 0 }, { type: 'settled' }]).phase === 'fetching', 'fetching 중 settled는 무시')

  const older = { oldestSeq: 10, hasOlder: true, loading: false }
  check(canFetchOlder(OLDER_IDLE, older, false), 'idle + 과거 있음 → 허용')
  check(!canFetchOlder(OLDER_IDLE, { ...older, hasOlder: false }, false), '과거 없음 → 거절')
  check(!canFetchOlder(OLDER_IDLE, { ...older, loading: true }, false), '스토어가 로딩 중 → 거절')
  check(!canFetchOlder(run([{ type: 'expand' }]), older, false), 'settling 중 → 거절')
  {
    const failed = run([{ type: 'fetch', cursor: 10, prependRev: 0 }, { type: 'fetched', cursor: 10, changed: false, anchored: true }])
    check(!canFetchOlder(failed, older, true), '자동 경로는 실패 지점을 다시 시도하지 않는다')
    check(canFetchOlder(failed, older, false), '사용자 스크롤은 실패 지점도 다시 시도할 수 있다')
    check(canFetchOlder(failed, { ...older, oldestSeq: 5 }, true), '지점이 바뀌면 자동 경로도 다시 허용')
    check(isOlderStalled(failed, older), '실패 지점에 멈춰 있으면 재시도 UI를 보인다')
    check(!isOlderStalled(failed, { ...older, oldestSeq: 5 }), '경계가 앞으로 이동했으면 멈춤 상태가 아니다')
    check(!isOlderStalled(failed, { ...older, loading: true }), '로딩 중에는 멈춤 상태가 아니다')
    check(!isOlderStalled(failed, { ...older, hasOlder: false }), '더 이상 과거가 없으면 멈춤 상태가 아니다')
    const retried = run([{ type: 'fetch', cursor: 10, prependRev: 0 }], failed)
    check(retried.phase === 'fetching' && retried.failedAt === null && !isOlderStalled(retried, older), '재시도 시작 시 실패 지점을 비우고 로딩 상태로 돌아간다', retried)
    const recovered = run([{ type: 'fetched', cursor: 10, changed: true, anchored: true }], retried)
    check(recovered.phase === 'settling' && recovered.failedAt === null, '재시도 성공 시 실패 지점이 남지 않는다', recovered)
  }
  check(!canFetchOlder(OLDER_IDLE, undefined, false), '페이징 정보 없음 → 거절')

  // ── 앵커 소비 조건: fetchOlder는 prependRev 증가 시에만 소비, 실패/빈 페이지/라이브에서는 미소비 ──
  {
    const fetching = run([{ type: 'fetch', cursor: 10, prependRev: 3 }])
    check(!canApplyPrependAnchor(fetching, 3, true), 'fetchOlder 진행 중 prependRev 불변(라이브 이벤트·실패 커밋) → 앵커 미소비')
    check(!canApplyPrependAnchor(fetching, undefined, true), 'prependRev 없음 → 앵커 미소비')
    check(canApplyPrependAnchor(fetching, 4, true), 'fetchOlder 성공으로 prependRev 증가(커밋이 콜백보다 먼저) → 앵커 소비')
    check(!canApplyPrependAnchor(fetching, 4, false), '앵커가 없으면 prependRev가 늘어도 소비하지 않는다')

    const settlingFromFetch = run([{ type: 'fetched', cursor: 10, changed: true, anchored: true }], fetching)
    check(!canApplyPrependAnchor(settlingFromFetch, 3, true), '콜백이 커밋보다 먼저 지나간 settling 상태라도 prependRev 미증가면 미소비')
    check(canApplyPrependAnchor(settlingFromFetch, 4, true), '콜백이 커밋보다 먼저 지나간 settling 상태에서 prependRev 증가 시 앵커 소비')
  }
  check(run([{ type: 'fetch', cursor: 10, prependRev: 0 }, { type: 'fetched', cursor: 10, changed: true, anchored: false }]).phase === 'idle', '앵커가 이미 정리된 뒤 도착한 성공 응답은 settling에 갇히지 않고 idle로 간다')

  // ── 로컬 창 확장과 서버 과거 로드(olderLoading) 경합 방지 ──
  check(canExpandWindow(OLDER_IDLE, undefined), '서버 페이징 정보 없으면 로컬 창 확장 허용')
  check(canExpandWindow(OLDER_IDLE, older), '서버 로딩 중이 아니면 로컬 창 확장 허용')
  check(!canExpandWindow(OLDER_IDLE, { ...older, loading: true }), '서버 과거 로드(olderLoading=true) 중에는 로컬 창 확장을 건너뛴다')
  check(!canExpandWindow(run([{ type: 'expand' }]), older), '이미 settling 중에는 로컬 창 확장을 중복 시작하지 않는다')
  {
    const expanded = run([{ type: 'expand' }])
    check(expanded.anchorAfterRev === null && canApplyPrependAnchor(expanded, 0, true), '로컬 창 확장으로 잡은 앵커는 prependRev 변화·서버 olderLoading과 무관하게 소비한다', expanded)
  }

  // ── 스토어 연동: prependEvents / loadOlder의 prependRev 증가·불변 검증 ──
  const origGetEvents = api.getEvents
  try {
    const sid = 'older-prepend-rev-test'
    __ingestForTest(sid, { seq: 100, ts: 100, kind: 'user_msg', text: '현재 꼬리' })
    __setOlderForTest(sid, { oldestSeq: 100, hasOlder: true })
    check(getState().older[sid]?.prependRev === 0, '초기 backlog_info 설정 시 prependRev는 0')

    const fetchBeforeFail = run([{ type: 'fetch', cursor: 100, prependRev: getState().older[sid]?.prependRev ?? 0 }])
    api.getEvents = async () => {
      throw new Error('network failed')
    }
    const failChanged = await actions.loadOlder(sid)
    const afterFail = getState().older[sid]
    check(!failChanged && afterFail?.loading === false && afterFail?.prependRev === 0, '로드 실패 시 olderLoading만 내려가고 prependRev는 불변', afterFail)
    check(!canApplyPrependAnchor(fetchBeforeFail, afterFail?.prependRev, true), '실패 직후 커밋에서는 앵커가 소비되지 않는다')

    // 빈 페이지 / 이미 본 이벤트만 온 경우에도 prependRev 불변
    const fetchBeforeEmpty = run([{ type: 'fetch', cursor: 100, prependRev: afterFail?.prependRev ?? 0 }])
    api.getEvents = async () => ({
      events: [{ seq: 100, ts: 100, kind: 'user_msg', text: '중복' }],
      hasOlder: true,
      oldestSeq: 80,
    })
    const emptyChanged = await actions.loadOlder(sid)
    const afterEmpty = getState().older[sid]
    check(!emptyChanged && afterEmpty?.oldestSeq === 80 && afterEmpty?.prependRev === 0, 'fresh가 0개인 빈·중복 페이지에서는 경계만 이동하고 prependRev는 불변', afterEmpty)
    check(!canApplyPrependAnchor(fetchBeforeEmpty, afterEmpty?.prependRev, true), '빈 페이지 직후 커밋에서도 앵커가 소비되지 않는다')

    // 실제 새 과거 이벤트가 앞에 붙으면 prependRev 1 증가 → 앵커 소비 가능
    const fetchBeforeOk = run([{ type: 'fetch', cursor: 80, prependRev: afterEmpty?.prependRev ?? 0 }])
    api.getEvents = async () => ({
      events: [{ seq: 50, ts: 50, kind: 'user_msg', text: '과거 메시지' }],
      hasOlder: false,
      oldestSeq: 50,
    })
    const okChanged = await actions.loadOlder(sid)
    const afterOk = getState().older[sid]
    check(okChanged && afterOk?.loading === false && afterOk?.prependRev === 1, 'fresh > 0 prepend 성공 시 prependRev가 1 증가', afterOk)
    check(canApplyPrependAnchor(fetchBeforeOk, afterOk?.prependRev, true), 'prepend 성공 커밋에서는 앵커를 소비한다')
  } finally {
    api.getEvents = origGetEvents
  }

  console.log(`\n${fail === 0 ? '✅' : '❌'} olderLoadMachine: ${pass} PASS / ${fail} FAIL`)
  process.exit(fail === 0 ? 0 : 1)
}

void main()
