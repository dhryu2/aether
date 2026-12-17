/**
 * sessionRefresh — 갱신 공유, 401 재시도, 만료 알림, 제외 경로.
 *   실행: npx tsx web/test/sessionRefresh.test.ts
 */
import { api } from '../src/lib/api'
import { markSessionFresh, onAuthExpired, reconnectAfterRefresh, refreshSessionOnce } from '../src/lib/sessionRefresh'

let pass = 0
let fail = 0
function check(name: string, cond: boolean, detail?: unknown) {
  if (cond) pass++
  else fail++
  console.log(`${cond ? '✅' : '❌'} ${name}${cond || detail === undefined ? '' : ` — ${JSON.stringify(detail)}`}`)
}

type Route = (n: number) => { status: number; body?: unknown }
let calls: string[] = []
const routes = new Map<string, Route>()
const counts = new Map<string, number>()
globalThis.fetch = (async (url: string) => {
  calls.push(url)
  const n = (counts.get(url) ?? 0) + 1
  counts.set(url, n)
  await new Promise((r) => setTimeout(r, 5))
  const { status, body } = (routes.get(url) ?? (() => ({ status: 200, body: {} })))(n)
  return new Response(JSON.stringify(body ?? {}), { status, headers: { 'Content-Type': 'application/json' } })
}) as typeof fetch
const reset = () => { calls = []; routes.clear(); counts.clear() }
const refreshCalls = () => calls.filter((u) => u === '/api/auth/refresh').length

// 동시 호출은 refresh 1회, 끝나면 다음 호출은 새로 나간다
reset()
const rs = await Promise.all([refreshSessionOnce(), refreshSessionOnce(), refreshSessionOnce()])
check('동시 3회 → refresh 1번, 모두 ok', refreshCalls() === 1 && rs.every((r) => r === 'ok'), calls)
await refreshSessionOnce()
check('끝난 뒤에는 새로 호출', refreshCalls() === 2)

// 결과 분류
for (const [status, want] of [[401, 'denied'], [403, 'denied'], [500, 'error']] as const) {
  reset(); routes.set('/api/auth/refresh', () => ({ status }))
  check(`${status} → ${want}`, (await refreshSessionOnce()) === want)
}
reset(); globalThis.fetch = (async () => { throw new TypeError('Failed to fetch') }) as typeof fetch
check('네트워크 오류 → error', (await refreshSessionOnce()) === 'error')
globalThis.fetch = (async (url: string) => {
  calls.push(url)
  const n = (counts.get(url) ?? 0) + 1
  counts.set(url, n)
  await new Promise((r) => setTimeout(r, 5))
  const { status, body } = (routes.get(url) ?? (() => ({ status: 200, body: {} })))(n)
  return new Response(JSON.stringify(body ?? {}), { status, headers: { 'Content-Type': 'application/json' } })
}) as typeof fetch

// 401 → refresh → 재시도 성공
reset()
routes.set('/api/auth/devices', (n) => (n === 1 ? { status: 401, body: { error: 'x' } } : { status: 200, body: { devices: [] } }))
const r1 = await api.authDevices()
check('401 → refresh → 재시도 성공', JSON.stringify(r1) === '{"devices":[]}' && calls.join() === '/api/auth/devices,/api/auth/refresh,/api/auth/devices', calls)

// 재시도도 401이면 그대로 실패(refresh는 1번)
reset()
routes.set('/api/auth/devices', () => ({ status: 401, body: { error: 'x' } }))
let st = 0
await api.authDevices().catch((e) => { st = e.status })
check('재시도도 401이면 실패, refresh 1번', st === 401 && refreshCalls() === 1 && calls.length === 3, calls)

// denied: 알림 1회(동시 요청 여러 개여도)와 원래 401 오류
reset()
routes.set('/api/auth/devices', () => ({ status: 401, body: { error: 'x' } }))
routes.set('/api/auth/refresh', () => ({ status: 401, body: { code: 'refresh_reuse' } }))
let expired = 0
const off = onAuthExpired(() => { expired++ })
const errs = await Promise.all([api.authDevices(), api.authDevices()].map((p) => p.then(() => null, (e) => e)))
check('denied: 원래 401 오류', errs.every((e) => e?.status === 401))
check('denied: 알림 1회, refresh 1회', expired === 1 && refreshCalls() === 1, { expired, calls })
check('denied: 재시도 없음', calls.filter((u) => u === '/api/auth/devices').length === 2)
await api.authDevices().catch(() => {})
check('다음 갱신 주기에는 다시 알림', expired === 2)
off()

// 갱신 불가 경로: login은 401이어도 refresh 안 함
reset()
routes.set('/api/auth/login', () => ({ status: 401, body: { error: 'bad' } }))
await api.login('wrong').catch(() => {})
check('login 401은 refresh 없음', refreshCalls() === 0 && calls.length === 1, calls)
reset()
routes.set('/api/auth/passkey/login/verify', () => ({ status: 401 }))
await api.passkeyLoginVerify({ challengeId: 'c', credential: {} as never }).catch(() => {})
check('패스키 로그인 401은 refresh 없음', refreshCalls() === 0)

// 재확인 요청: 코드 없는 401(액세스 만료)만 갱신 후 한 번 다시
reset()
routes.set('/api/auth/reauth', (n) => (n === 1 ? { status: 401, body: { error: 'x' } } : { status: 200, body: { ok: true, expiresAt: 1 } }))
const ra = await api.reauth('pw')
check('재확인: 코드 없는 401 → refresh → 재전송 성공', ra.ok === true && calls.join() === '/api/auth/reauth,/api/auth/refresh,/api/auth/reauth', calls)
reset()
routes.set('/api/auth/reauth', () => ({ status: 401, body: { error: 'x', code: 'reauth_failed' } }))
let rs401 = 0
await api.reauth('wrong').catch((e) => { rs401 = e.status })
check('재확인: 코드 있는 401은 갱신·재전송 없음', rs401 === 401 && calls.join() === '/api/auth/reauth', calls)
reset()
routes.set('/api/auth/reauth/passkey/verify', () => ({ status: 401, body: { error: 'x', code: 'passkey_failed' } }))
await api.reauthPasskeyVerify({ challengeId: 'c', credential: {} as never }).catch(() => {})
check('재확인 패스키: 코드 있는 401은 재전송 없음', calls.length === 1, calls)

// 스트림 재연결: 최근 갱신 성공이면 갱신 생략, 오래됐으면 갱신
const realNow = Date.now
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))
reset(); markSessionFresh()
let fired = 0
reconnectAfterRefresh(1, () => { fired++ })
await wait(30)
check('최근 성공이면 갱신 없이 재연결', fired === 1 && refreshCalls() === 0, calls)
reset()
Date.now = () => realNow() + 6 * 60_000
reconnectAfterRefresh(1, () => { fired++ })
await wait(30)
Date.now = realNow
check('5분 지나면 갱신 후 재연결', fired === 2 && refreshCalls() === 1, calls)

// 404(비밀번호 모드 아님) 뒤에는 이 페이지에서 갱신을 부르지 않는다
reset(); routes.set('/api/auth/refresh', () => ({ status: 404 }))
check('404 → denied', (await refreshSessionOnce()) === 'denied' && refreshCalls() === 1)
check('404 뒤에는 refresh 호출 없음', (await refreshSessionOnce()) === 'denied' && refreshCalls() === 1)

console.log(`\n${pass} passed, ${fail} failed`)
if (fail) process.exit(1)
