/**
 * 다른 Aether 서버 — 중계 주소 변환, 서버를 바꾼 뒤의 옛 응답, 전환 초기화.
 * 실행: npx tsx web/test/remoteTarget.test.ts
 */
const memory = () => {
  const mem = new Map<string, string>()
  return { mem, getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v), removeItem: (k: string) => void mem.delete(k) }
}
const local = memory()
const session = memory()
Object.assign(globalThis, { localStorage: local, sessionStorage: session })

const { getActiveRemoteId, isHubPath, resolveApiUrl, setActiveRemoteId, subscribeActiveRemote, withRemote } = await import('../src/lib/remoteTarget')
const { api } = await import('../src/lib/api')
const { actions, getState, __setStateForTest } = await import('../src/lib/store')

let pass = 0
let fail = 0
function eq(name: string, got: unknown, want: unknown) {
  const ok = JSON.stringify(got) === JSON.stringify(want)
  if (ok) pass++
  else fail++
  console.log(`${ok ? '✅' : '❌'} ${name}${ok ? '' : ` — ${JSON.stringify({ got, want })}`}`)
}
const tick = () => new Promise((r) => setTimeout(r, 5))

// ── 주소 변환 ──
eq('주 서버는 그대로', resolveApiUrl('/api/sessions'), '/api/sessions')
eq('원격은 중계 경로로, 질의는 보존', resolveApiUrl('/api/sessions/a/stream?since=3', 'r1'), '/api/remotes/r1/proxy/api/sessions/a/stream?since=3')
eq('id는 인코딩한다', resolveApiUrl('/api/sessions', 'a/b ?'), '/api/remotes/a%2Fb%20%3F/proxy/api/sessions')
eq('/api/ 밖은 그대로', resolveApiUrl('/build-info.json', 'r1'), '/build-info.json')
eq('이미 바꾼 주소는 그대로', resolveApiUrl(resolveApiUrl('/api/sessions', 'r1'), 'r2'), '/api/remotes/r1/proxy/api/sessions')
for (const url of ['/api/remotes', '/api/remotes?x=1', '/api/remotes/r1/check', '/api/auth/login', '/api/auth/refresh', '/api/auth/logout', '/api/auth/passkey/status', '/api/setup/complete', '/api/health', '/api/health?x']) {
  eq(`주 서버 고정 ${url}`, resolveApiUrl(url, 'r1'), url)
}
for (const url of ['/api/auth/reauth', '/api/auth/reauth/passkey/options', '/api/auth/passkeys', '/api/auth/devices', '/api/remotes-x', '/api/healthz', '/api/auth/loginx']) {
  eq(`원격으로 ${url}`, isHubPath(url), false)
}

let notified = 0
const off = subscribeActiveRemote(() => notified++)
setActiveRemoteId('r1')
setActiveRemoteId('r1')
eq('바뀔 때만 알리고 탭에 기억한다', [notified, session.mem.get('aether.activeRemoteId'), resolveApiUrl('/api/sessions')], [1, 'r1', '/api/remotes/r1/proxy/api/sessions'])
eq('null은 주 서버', resolveApiUrl('/api/sessions', null), '/api/sessions')
let inside = ''
withRemote('r2', () => { inside = resolveApiUrl('/api/x') })
eq('withRemote는 그 동안만', [inside, getActiveRemoteId()], ['/api/remotes/r2/proxy/api/x', 'r1'])
setActiveRemoteId(null)
eq('비우면 저장값도 지운다', session.mem.has('aether.activeRemoteId'), false)
off()

// ── api: 대상은 한 번만 정하고, 바꾼 뒤의 응답은 버린다 ──
const calls: string[] = []
let release: (() => void) | null = null
let hold = false
let rooms: unknown[] = []
const answer = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
  const url = String(input)
  calls.push(`${init?.method ?? 'GET'} ${url}`)
  if (hold) await new Promise<void>((r) => { release = r })
  if (url.endsWith('/api/sessions')) return answer({ rooms, sessions: [] })
  return answer({})
}) as typeof fetch

for (const fails of [false, true]) {
  setActiveRemoteId('r1')
  hold = true
  let settled = false
  void api.listSessions().then(() => { settled = true }, () => { settled = true })
  await tick()
  setActiveRemoteId(null)
  if (fails) globalThis.fetch = (async () => answer({ error: 'x' }, 500)) as typeof fetch
  release!()
  await tick()
  eq(`바꾼 뒤 도착한 ${fails ? '실패' : '성공'} 응답은 전달하지 않는다`, settled, false)
  hold = false
}

const fake = (async (input: string | URL | Request, init?: RequestInit) => {
  const url = String(input)
  calls.push(`${init?.method ?? 'GET'} ${url}`)
  if (url === '/api/remotes') return answer({ selfName: 'hub', servers: [] })
  if (url.endsWith('/api/sessions')) return answer({ rooms, sessions: [] })
  return answer({})
}) as typeof fetch
globalThis.fetch = fake

setActiveRemoteId('r1')
calls.length = 0
await api.subscribePush({})
await api.getLocale()
await api.getRemotes()
await api.pushPrivacy()
eq('푸시 구독·언어·원격 관리는 주 서버, 나머지는 원격', calls, ['POST /api/push/subscribe', 'GET /api/locale', 'GET /api/remotes', 'GET /api/remotes/r1/proxy/api/push/privacy'])
setActiveRemoteId(null)

// ── 서버 전환: 화면 상태를 새로 시작하고 저장한 칸은 서버마다 따로 둔다 ──
const { PANES_KEY } = await import('../src/lib/splitPane')
__setStateForTest({
  rooms: [{ id: 'dm:a', kind: 'dm', title: 'a', status: 'active' }] as never,
  convos: { 'exec-a': [] }, error: 'old', settingsOpen: true, sidebarCollapsed: true, selfName: 'hub',
  remotes: [{ id: 'r1', name: 'desk', url: 'https://desk.example.test', status: 'online', waitingCount: 1, runningCount: 0, hasToken: true }],
  booting: false,
})
local.mem.clear()
local.mem.set(PANES_KEY, 'hub-panes')
calls.length = 0
const done = actions.switchServer('r1')
const s = getState()
eq('전환 즉시 옛 화면을 비운다', [s.activeRemoteId, s.rooms.length, Object.keys(s.convos).length, s.error, s.settingsOpen, s.switchingServer, s.booting], ['r1', 0, 0, null, false, true, true])
eq('기기의 것과 서버 목록은 남긴다', [s.sidebarCollapsed, s.selfName, s.remotes.length], [true, 'hub', 1])
await done
eq('새 서버에서 다시 받는다', calls.filter((c) => c.includes('/proxy/api/sessions') || c.includes('/proxy/api/providers')).length >= 2, true)
eq('주 서버의 칸 저장본은 건드리지 않는다', local.mem.get(PANES_KEY), 'hub-panes')
eq('끝나면 부팅 표시를 내린다', [getState().booting, getState().switchingServer], [false, false])

// 꺼진 원격으로 바꿨다가 연결되면 목록을 다시 받는다
const desk = { id: 'r1', name: 'desk', url: 'https://desk.example.test', waitingCount: 0, runningCount: 0, hasToken: true }
await actions.switchServer(null)
globalThis.fetch = (async (input: string | URL | Request) => (String(input) === '/api/remotes'
  ? answer({ selfName: 'hub', servers: [{ ...desk, status: 'offline' }] })
  : answer({ error: 'x', code: 'remote_unreachable' }, 502))) as typeof fetch
await actions.switchServer('r1')
await tick()
eq('꺼진 원격으로도 바뀐다', [getState().activeRemoteId, getState().rooms.length, getState().booting], ['r1', 0, false])
rooms = [{ id: 'dm:b', kind: 'dm', title: 'b', status: 'corrupted' }]
globalThis.fetch = fake
actions.upsertRemote({ ...desk, status: 'online' })
await tick()
await tick()
eq('연결되면 목록을 다시 받는다', [getState().rooms.length, getState().switchingServer], [1, false])
calls.length = 0
actions.upsertRemote({ ...desk, status: 'online' })
await tick()
eq('받은 뒤에는 다시 받지 않는다', calls, [])

// 목록에서 사라진 서버를 보고 있으면 주 서버로 돌아간다
await actions.refreshRemotes()
await tick()
eq('삭제된 서버에서 복귀', [getActiveRemoteId(), getState().activeRemoteId, !!getState().notice], [null, null, true])

console.log(`\n${fail === 0 ? '✅' : '❌'} remoteTarget: ${pass} PASS / ${fail} FAIL`)
process.exit(fail === 0 ? 0 : 1)
