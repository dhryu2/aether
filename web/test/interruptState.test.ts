/**
 * 응답 중단 상태 — 누른 뒤 턴이 실제로 끝날 때까지의 잠금, 문구 하나, 실패와 시간 초과, 진행 토스트의 중복 막기.
 * 실행: npx tsx web/test/interruptState.test.ts
 */
import { api } from '../src/lib/api'
import { __ingestForTest, __setStateForTest, actions, getState, sessionTurn, type ConvoItem } from '../src/lib/store'
import type { AetherEvent, SessionListItem, WorkspaceRoom } from '../src/lib/types'

let pass = 0
let fail = 0
function eq(name: string, got: unknown, want: unknown) {
  const ok = JSON.stringify(got) === JSON.stringify(want)
  if (ok) pass++
  else fail++
  console.log(`${ok ? '✅' : '❌'} ${name}${ok ? '' : ` — ${JSON.stringify({ got, want })}`}`)
}

// 12초 안전 타이머만 가로채 시험이 직접 울린다. 취소된 타이머는 울리지 않는다.
const realSet = globalThis.setTimeout
const realClear = globalThis.clearTimeout
const timers = new Map<object, () => void>()
globalThis.setTimeout = ((fn: () => void, ms?: number, ...rest: unknown[]) => {
  if (ms !== 12_000) return realSet(fn, ms, ...rest)
  const key = {}
  timers.set(key, fn)
  return key
}) as unknown as typeof setTimeout
globalThis.clearTimeout = ((key: never) => {
  if (!timers.delete(key)) realClear(key)
}) as typeof clearTimeout
const fireTimeout = () => {
  const fns = [...timers.values()]
  timers.clear()
  for (const fn of fns) fn()
}
const tick = (ms = 0) => new Promise((r) => realSet(r, ms))

type Reply = { ok: true; alreadyStopped?: boolean }
let calls: { id: string; ok: (r?: Partial<Reply>) => void; fail: () => void }[] = []
api.interrupt = ((id: string) =>
  new Promise<Reply>((resolve, reject) => {
    calls.push({ id, ok: (r) => resolve({ ok: true, ...r }), fail: () => reject(new Error('끊김')) })
  })) as typeof api.interrupt

let n = 0
let seq = 1
/** 응답 중인 새 세션 하나. 방 id와 실행 id가 다르다. */
function open(attention: SessionListItem['attention'] = 'running') {
  const id = `exec-${++n}`
  const room = `dm:${n}`
  __setStateForTest({
    rooms: [...getState().rooms, { id: room, kind: 'dm', title: id, status: 'active', sourceSessionId: id } as unknown as WorkspaceRoom],
    sessions: [...getState().sessions, { id, displayName: id, status: 'active', attention } as unknown as SessionListItem],
    activeId: room,
    focusedId: room,
    error: null,
  })
  calls = []
  timers.clear()
  __ingestForTest(id, user('질문'))
  return { id, room }
}
const user = (text: string) => ({ seq: seq++, ts: 1, kind: 'user_msg', text }) as AetherEvent
const end = () => ({ seq: seq++, ts: 1, kind: 'status', status: 'completed' }) as AetherEvent
const stops = (id: string) => (getState().convos[id] ?? []).filter((e: ConvoItem) => e.kind === 'local_notice' && e.variant === 'stop').length
const locked = (id: string) => !!getState().interrupting[id]
const look = (id: string) => [sessionTurn(getState(), id), locked(id), stops(id)]

async function main() {
  {
    const { id, room } = open()
    for (let i = 0; i < 8; i++) void actions.interrupt(room)
    eq('① 여덟 번 눌러도 요청은 하나다', calls.length, 1)
    actions.armOrInterrupt()
    eq('① 중단 중에는 Esc가 무장되지 않는다', getState().interruptArmedId, null)
    calls[0].ok()
    await tick()
    eq('② 서버가 받아들여도 종료 사건 전에는 응답 중이고 잠겨 있다', look(id), ['running', true, 0])
    __ingestForTest(id, end())
    eq('① 턴이 끝나면 풀리고 문구는 하나다', look(id), ['idle', false, 1])
    __ingestForTest(id, end())
    eq('① 종료 사건이 또 와도 문구는 하나다', stops(id), 1)
    eq('① 타이머가 남지 않는다', timers.size, 0)
  }
  {
    const { id, room } = open()
    void actions.interrupt(room)
    __ingestForTest(id, end())
    calls[0].ok()
    await tick()
    eq('③ 종료 사건이 응답보다 먼저 와도 문구는 하나다', look(id), ['idle', false, 1])
  }
  for (const late of ['ok', 'alreadyStopped', 'fail'] as const) {
    const { id, room } = open()
    void actions.interrupt(room)
    __ingestForTest(id, end(), user('다음'))
    void actions.interrupt(room)
    if (late === 'fail') calls[0].fail()
    else calls[0].ok(late === 'alreadyStopped' ? { alreadyStopped: true } : {})
    await tick()
    eq(`④ 앞 턴의 늦은 응답(${late})은 새 턴과 새 잠금을 건드리지 않는다`, [...look(id), calls.length, getState().error], ['running', true, 1, 2, null])
  }
  {
    const { id, room } = open()
    void actions.interrupt(room)
    calls[0].fail()
    await tick()
    eq('⑤ 실패하면 잠금을 풀고 오류를 알리며 턴은 그대로다', [...look(id), !!getState().error], ['running', false, 0, true])
    __ingestForTest(id, end())
    eq('⑤ 실패한 뒤 정상으로 끝난 턴에는 중단 문구가 없다', look(id), ['idle', false, 0])
  }
  {
    const { id, room } = open()
    void actions.interrupt(room)
    __ingestForTest(id, end())
    calls[0].fail()
    await tick()
    eq('⑤ 이미 끝난 턴이면 실패를 알리지 않는다', [...look(id), getState().error], ['idle', false, 1, null])
  }
  {
    const { id, room } = open()
    __setStateForTest({ pendingSend: { [id]: true } })
    void actions.interrupt(room)
    calls[0].ok({ alreadyStopped: true })
    await tick()
    eq('⑥ 이미 멈춘 세션이면 바로 턴을 닫는다', look(id), ['idle', false, 1])
  }
  for (const attention of ['running', 'waiting'] as const) {
    const { id, room } = open(attention)
    void actions.interrupt(room)
    calls[0].ok()
    await tick()
    fireTimeout()
    eq(`⑦ 시간이 지나도 서버가 ${attention}이면 잠금만 푼다`, look(id), ['running', false, 0])
    void actions.interrupt(room)
    eq('⑦ 다시 요청할 수 있다', [calls.length, locked(id)], [2, true])
    calls[1].fail()
    await tick()
    __ingestForTest(id, end())
    eq('⑦ 뒤늦게 끝나도 먼저 받아들여진 요청의 문구가 하나 남는다', look(id), ['idle', false, 1])
  }
  {
    const { id, room } = open('idle' as SessionListItem['attention'])
    void actions.interrupt(room)
    calls[0].ok()
    await tick()
    fireTimeout()
    eq('⑦ 서버가 이미 쉬고 있으면 화면에서 턴을 닫는다', look(id), ['idle', false, 1])
    __ingestForTest(id, end())
    eq('⑦ 다시 연결돼 종료 사건이 와도 문구는 하나다', stops(id), 1)
  }
  {
    const { id, room } = open()
    void actions.interrupt(room)
    __ingestForTest(id, end(), user('이어서'))
    eq('⑧ 종료와 새 말이 한 묶음이어도 새 턴은 응답 중이다', look(id), ['running', false, 1])
    eq('⑧ 문구는 종료 사건 바로 뒤에 있다', getState().convos[id].map((e) => e.kind), ['user_msg', 'status', 'local_notice', 'user_msg'])
  }
  {
    const { id, room } = open()
    __setStateForTest({ pendingSend: { [id]: true }, convos: { ...getState().convos, [id]: [] } })
    void actions.interrupt(room)
    __setStateForTest({ pendingSend: { [id]: false } })
    eq('전송이 실패해 턴이 닫히면 잠금이 다음 턴으로 넘어가지 않는다', [...look(id), timers.size], ['idle', false, 0, 0])
  }
  {
    const a = open()
    const b = open()
    __setStateForTest({ sideIds: [a.room], isWide: true, paneW: 1600, paneH: 900 })
    void actions.interrupt(a.id) // 자동 재개 안내의 버튼처럼 실행 id로 불러도 포커스 칸(b)이 아니라 a가 멈춘다
    eq('⑨ 한 칸의 중단은 다른 칸에 영향이 없다', [look(a.id), look(b.id), calls.map((c) => c.id)], [['running', true, 0], ['running', false, 0], [a.id]])
    __setStateForTest({ flushingQueued: { [a.id]: true } })
    api.deleteSession = (async () => ({ ok: true })) as unknown as typeof api.deleteSession
    api.listSessions = (async () => ({ rooms: [], sessions: [] })) as unknown as typeof api.listSessions
    await actions.deleteSession(a.id)
    eq('⑨ 세션을 지우면 잠금과 타이머도 지운다', [locked(a.id), !!getState().flushingQueued[a.id], timers.size], [false, false, 0])
    calls[0].fail()
    await tick()
    eq('⑨ 지운 세션의 늦은 실패는 조용하다', getState().error, null)
  }
  {
    const asked: string[] = []
    let release: (() => void)[] = []
    let failing = false
    api.clearHandoff = ((id: string) => {
      asked.push(id)
      return new Promise((resolve, reject) => release.push(() => (failing ? reject(new Error('거절')) : resolve({ ok: true }))))
    }) as unknown as typeof api.clearHandoff
    const go = async (...jobs: Promise<void>[]) => { for (const f of release) f(); release = []; await Promise.all(jobs) }
    __setStateForTest({ error: null, notice: null })
    const jobs = [actions.cancelHandoff('x'), actions.cancelHandoff('x'), actions.cancelHandoff('y')]
    eq('⑩ 같은 작업은 한 번, 다른 세션은 따로 돈다', [asked, getState().busyNotices.length], [['x', 'y'], 2])
    failing = true
    await go(...jobs)
    eq('⑩ 넘기기 취소 실패는 오류로 알린다', [!!getState().error, getState().notice, getState().busyNotices.length], [true, null, 0])
    failing = false
    const retry = actions.cancelHandoff('x')
    eq('⑩ 실패한 뒤 다시 할 수 있다', asked, ['x', 'y', 'x'])
    await go(retry)
  }
  {
    const { id, room } = open()
    let ran = 0
    let done!: () => void
    api.executeCommand = (async () => {
      ran++
      await new Promise<void>((r) => (done = r))
      return { ok: true, accepted: true, startsTurn: false }
    }) as unknown as typeof api.executeCommand
    api.getCommands = (async () => ({ commands: [] })) as unknown as typeof api.getCommands
    const first = actions.executeCommand('context', '', false, room)
    await tick()
    const second = await actions.executeCommand('context', '', false, room)
    eq('같은 명령이 실행 중이면 다시 보내지 않고 알린다', [ran, second, !!getState().notice, getState().busyNotices.length], [1, false, true, 1])
    done()
    eq('명령이 끝나면 진행 토스트가 사라진다', [await first, getState().busyNotices.length, sessionTurn(getState(), id)], [true, 0, 'running'])
  }

  console.log(`\n${fail ? '❌' : '✅'} interruptState: ${pass} passed, ${fail} failed`)
  process.exit(fail ? 1 : 0)
}
void main()
