/**
 * connectionDiagnosis — 네 상태의 우선순위, 401 갱신 처리, 늦은 결과 버리기.
 *   실행: npx tsx web/test/connectionDiagnosis.test.ts
 */
import { createConnDiagnoser, diagnoseConnection, probeConnection, type ConnDiagnosis, type ProbeDeps } from '../src/lib/connectionDiagnosis'

let pass = 0
let fail = 0
function check(name: string, cond: boolean, detail?: unknown) {
  if (cond) pass++
  else fail++
  console.log(`${cond ? '✅' : '❌'} ${name}${cond || detail === undefined ? '' : ` — ${JSON.stringify(detail)}`}`)
}
const tick = () => new Promise((r) => setTimeout(r, 15))

// 순수 분류
for (const [name, input, want] of [
  ['오프라인', { online: false }, 'offline'],
  ['오프라인이 401보다 먼저', { online: false, httpStatus: 401 }, 'offline'],
  ['오프라인이 500보다 먼저', { online: false, httpStatus: 500 }, 'offline'],
  ['401', { online: true, httpStatus: 401 }, 'auth_expired'],
  ['403', { online: true, httpStatus: 403 }, 'auth_expired'],
  ['401이 network보다 먼저', { online: true, httpStatus: 401, lastErrorKind: 'network' }, 'auth_expired'],
  ['502', { online: true, httpStatus: 502 }, 'server_error'],
  ['500이 network보다 먼저', { online: true, httpStatus: 500, lastErrorKind: 'network' }, 'server_error'],
  ['network', { online: true, lastErrorKind: 'network' }, 'server_unreachable'],
  ['timeout', { online: true, lastErrorKind: 'timeout' }, 'server_unreachable'],
  ['200은 판정 없음', { online: true, httpStatus: 200 }, null],
  ['404는 판정 없음', { online: true, httpStatus: 404 }, null],
  ['아직 모름', { online: true }, null],
] as const) {
  const got = diagnoseConnection(input)
  check(name, got === want, got)
}

// 확인 요청
let status = 200
let calls = 0
const respond = (async (_url: string, init?: RequestInit) => {
  calls++
  check('확인 요청은 쿠키·no-store', init?.credentials === 'same-origin' && init.cache === 'no-store')
  return new Response('{}', { status })
}) as typeof fetch
let online = true
let refreshed: 'ok' | 'denied' | 'error' = 'ok'
const deps: ProbeDeps = { online: () => online, refresh: async () => refreshed, timeoutMs: 30 }
globalThis.fetch = respond

status = 401
check('401 뒤 갱신 성공은 만료가 아니다', (await probeConnection(deps)) === null)
refreshed = 'denied'
let got = await probeConnection(deps)
check('갱신 거절은 만료', got?.kind === 'auth_expired' && got.httpStatus === 401, got)
refreshed = 'error'
got = await probeConnection(deps)
check('갱신 오류는 무응답', got?.kind === 'server_unreachable' && got.httpStatus === undefined, got)
status = 502
got = await probeConnection(deps)
check('502는 서버 오류', got?.kind === 'server_error' && got.httpStatus === 502, got)

globalThis.fetch = (async () => { throw new TypeError('Failed to fetch') }) as typeof fetch
check('요청 실패는 무응답', (await probeConnection(deps))?.kind === 'server_unreachable')
globalThis.fetch = ((_url: string, init?: RequestInit) =>
  new Promise((_, reject) => init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))))) as typeof fetch
check('시간 초과는 무응답', (await probeConnection(deps))?.kind === 'server_unreachable')

// 늦게 온 결과·동시 하나·이전 판정 유지
globalThis.fetch = respond
const reports: (ConnDiagnosis | null)[] = []
const diagnoser = createConnDiagnoser((d) => reports.push(d), deps)
status = 502
calls = 0
diagnoser.check()
diagnoser.check()
await tick()
check('동시에 하나만 확인', calls === 1 && reports.length === 1, { calls, reports })
diagnoser.check()
check('새 결과 전에는 아무것도 알리지 않는다(이전 판정 유지)', reports.length === 1)
diagnoser.cancel()
await tick()
check('cancel 뒤에 온 결과는 버린다', reports.length === 1, reports)
diagnoser.check()
online = false
diagnoser.check()
await tick()
check('오프라인은 바로 판정하고 진행 중이던 결과를 버린다', reports.length === 2 && reports[1]?.kind === 'offline', reports)

console.log(`\n${fail === 0 ? '✅' : '❌'} connectionDiagnosis: ${pass} PASS / ${fail} FAIL`)
process.exit(fail === 0 ? 0 : 1)
