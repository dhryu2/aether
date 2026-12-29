/**
 * 대기 메시지 화면 상태 — 정본은 서버다. 저장 중 표시, 실패 복구, 순서, 수정·취소, 지금 보내기.
 * 실행: npx tsx web/test/messageQueue.test.ts
 */
const mem = new Map<string, string>()
const storage = { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v), removeItem: (k: string) => void mem.delete(k) }
Object.assign(globalThis, { localStorage: storage, sessionStorage: storage })

const { api } = await import('../src/lib/api')
const { actions, getState, queuedFor, __caughtUpForTest, __ingestForTest, __setStateForTest } = await import('../src/lib/store')
import type { AetherEvent, QueuedMessage, QueuedMessageView, QueueState, WorkspaceRoom } from '../src/lib/types'

let pass = 0
let fail = 0
function eq(name: string, got: unknown, want: unknown) {
  const ok = JSON.stringify(got) === JSON.stringify(want)
  if (ok) pass++
  else fail++
  console.log(`${ok ? '✅' : '❌'} ${name}${ok ? '' : ` — ${JSON.stringify({ got, want })}`}`)
}
const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms))

// 방 id와 실행 id가 다른 세션
const ROOM = 'dm:a'
const EXEC = 'exec-a'
__setStateForTest({ rooms: [{ id: ROOM, kind: 'dm', title: 'a', status: 'active', sourceSessionId: EXEC }] as unknown as WorkspaceRoom[], activeId: ROOM })
const texts = () => queuedFor(getState(), EXEC).map((q) => q.text)

let rev = 0
let items: QueuedMessageView[] = []
const queue = (): QueueState => ({ rev: ++rev, held: false, items: [...items] })
const posts: { text: string; clientMessageId: string }[] = []
let gate: Promise<void> | null = null
let failNext = false
api.enqueueMessage = (async (_id: string, body: { text: string; clientMessageId: string }) => {
  posts.push({ text: body.text, clientMessageId: body.clientMessageId })
  await gate
  if (failNext) {
    failNext = false
    throw new Error('boom')
  }
  items = [...items, { qid: body.clientMessageId, createdAt: 1, text: body.text }]
  return { qid: body.clientMessageId, queue: queue() }
}) as typeof api.enqueueMessage
api.removeQueued = (async (_id: string, qid: string) => {
  const it = items.find((x) => x.qid === qid)
  if (!it) throw Object.assign(new Error('없음'), { status: 404 })
  items = items.filter((x) => x.qid !== qid)
  return { item: { ...it, clientMessageId: qid, images: [{ media_type: 'image/png', ref: 'r.png' }] } as QueuedMessage, queue: queue() }
}) as typeof api.removeQueued
let flushes = 0
let interrupts = 0
api.flushQueue = (async () => {
  flushes++
  items = items.slice(1)
  return { ok: true, queue: queue() }
}) as typeof api.flushQueue
api.interrupt = (async () => {
  interrupts++
  return { ok: true }
}) as typeof api.interrupt

// 저장 중에도 바로 보이고, 앞의 것이 저장된 뒤에 다음을 보낸다
let open!: () => void
gate = new Promise((r) => (open = r))
actions.enqueue('하나', undefined, undefined, ROOM)
actions.enqueue('둘', undefined, undefined, ROOM)
await tick()
eq('저장이 끝나기 전에도 보인다', texts(), ['하나', '둘'])
eq('한 번에 하나씩 순서대로 보낸다', posts.map((p) => p.text), ['하나'])
open()
await tick(5)
eq('서버 목록으로 바뀌어도 같은 줄이다(중복 없음)', [texts(), posts.length], [['하나', '둘'], 2])
eq('말풍선 id는 처음 만든 식별자 그대로다', queuedFor(getState(), EXEC)[0].qid, posts[0].clientMessageId)

// 저장 실패
gate = null
failNext = true
actions.enqueue('셋', undefined, undefined, ROOM)
await tick(5)
eq('실패하면 줄에서 빠지고 입력창으로 돌아온다', [texts(), getState().composerFill?.text, getState().composerFill?.id, !!getState().error], [['하나', '둘'], '셋', ROOM, true])
actions.enqueue('셋', undefined, undefined, ROOM)
await tick(5)
eq('다시 넣으면 같은 식별자라 서버가 두 번 받지 않는다', posts[3].clientMessageId, posts[2].clientMessageId)
eq('성공하면 되돌린 글을 잊는다', [texts(), getState().composerFill], [['하나', '둘', '셋'], null])

// 수정·취소
await actions.editQueued(EXEC, posts[1].clientMessageId)
eq('수정은 줄에서 빼고 첨부까지 입력창에 넣는다', [texts(), getState().composerFill?.text, getState().composerFill?.images?.length], [['하나', '셋'], '둘', 1])
await actions.dequeue(EXEC, posts[2].clientMessageId)
eq('취소', texts(), ['하나'])
__setStateForTest({ error: null })
items = []
await actions.editQueued(EXEC, posts[0].clientMessageId)
eq('서버가 이미 보낸 것을 고치려 하면 입력창을 건드리지 않고 오류도 없다', [getState().composerFill?.text, getState().error], ['둘', null])

// 지금 보내기
items = [{ qid: 'x', createdAt: 1, text: '나중' }]
await actions.dequeue(EXEC, '없는 것')
actions.enqueue('끝', undefined, undefined, ROOM)
await tick(5)
eq('준비', texts(), ['나중', '끝'])
await actions.sendQueuedNow(EXEC)
eq('쉬는 중이면 멈추지 않고 바로 보낸다', [interrupts, flushes, texts()], [0, 1, ['끝']])
__setStateForTest({ pendingSend: { [EXEC]: true } })
await actions.sendQueuedNow(EXEC)
eq('일하는 중이면 먼저 멈춘다', [interrupts, flushes], [1, 1])
__ingestForTest(EXEC, { seq: 1, ts: 1, kind: 'status', status: 'interrupted' } as AetherEvent)
await tick(40)
eq('그 턴이 끝난 것을 보고 보낸다', [flushes, texts()], [2, []])
__ingestForTest(EXEC, { seq: 2, ts: 1, kind: 'status', status: 'completed' } as AetherEvent)
await tick(40)
eq('그 밖의 턴 끝에서는 화면이 보내지 않는다(서버가 보낸다)', flushes, 2)

// 멈추기
items = [{ qid: 'y', createdAt: 1, text: '남을 말' }]
actions.enqueue('더', undefined, undefined, ROOM)
await tick(5)
await actions.interrupt(ROOM)
eq('멈춰도 대기 메시지를 지우지 않는다', texts(), ['남을 말', '더'])

// 지금 보내기와 중단이 겹칠 때
let seq = 10
const endTurn = async () => {
  __ingestForTest(EXEC, { seq: seq++, ts: 1, kind: 'status', status: 'interrupted' } as AetherEvent)
  await tick(5)
}
const startTurn = () => __setStateForTest({ pendingSend: { [EXEC]: true }, error: null })
const flushing = () => !!getState().flushingQueued[EXEC]
const reset = (...next: string[]) => {
  items = next.map((text) => ({ qid: text, createdAt: 1, text }))
  interrupts = flushes = 0
  __caughtUpForTest(EXEC, { queue: queue() })
  startTurn()
}

reset()
gate = new Promise((r) => (open = r))
actions.enqueue('저장 중', undefined, undefined, ROOM)
const first = actions.sendQueuedNow(EXEC)
const second = actions.sendQueuedNow(EXEC)
eq('저장을 기다리는 동안에도 보내는 중으로 보인다', [flushing(), interrupts], [true, 0])
open()
await Promise.all([first, second])
eq('저장 중에 두 번 눌러도 중단은 한 번이다', [interrupts, flushes, flushing()], [1, 0, true])
await endTurn()
eq('전송도 한 번이고 표시가 풀린다', [interrupts, flushes, flushing()], [1, 1, false])
gate = null

// 저장을 기다리는 사이 중단 버튼으로 취소하고 다시 눌러도 앞의 실행이 살아나 두 번 보내지 않는다
reset()
gate = new Promise((r) => (open = r))
actions.enqueue('다시', undefined, undefined, ROOM)
const cancelled = actions.sendQueuedNow(EXEC)
await actions.interrupt(ROOM)
eq('중단 버튼은 전송 예약을 취소한다', [flushing(), interrupts], [false, 1])
await endTurn()
const again = actions.sendQueuedNow(EXEC)
open()
await Promise.all([cancelled, again])
eq('취소한 실행은 보내지 않는다', [interrupts, flushes, flushing()], [1, 1, false])
gate = null

reset('기다림')
await actions.interrupt(ROOM)
await actions.sendQueuedNow(EXEC)
eq('이미 중단 중이면 중단을 더 보내지 않는다', [interrupts, flushes, flushing()], [1, 0, true])
await endTurn()
eq('그 턴이 끝나면 보낸다', [interrupts, flushes, flushing()], [1, 1, false])

reset('실패')
const okInterrupt = api.interrupt
api.interrupt = (async () => { throw new Error('끊김') }) as typeof api.interrupt
await actions.sendQueuedNow(EXEC)
eq('중단에 실패하면 예약을 취소하고 오류를 알린다', [flushing(), !!getState().interrupting[EXEC], !!getState().error], [false, false, true])
api.interrupt = okInterrupt
await endTurn()
eq('취소된 예약은 턴이 끝나도 보내지 않는다', flushes, 0)
startTurn()
await actions.sendQueuedNow(EXEC)
await endTurn()
eq('다시 누르면 보낸다', [interrupts, flushes], [1, 1])

// 직접 전송 중에 덧붙인 대기 메시지는 그 전송이 서버에 닿은 뒤에 나간다
api.listSessions = (async () => { throw new Error('없음') }) as typeof api.listSessions
let answer!: () => void
let sendFails = false
const directIds: string[] = []
api.sendMessage = (async (...args: Parameters<typeof api.sendMessage>) => {
  directIds.push(args[4] as string)
  await new Promise<void>((r) => (answer = r))
  if (sendFails) throw new Error('boom')
  return { ok: true }
}) as typeof api.sendMessage
for (const failing of [false, true]) {
  items = []
  __caughtUpForTest(EXEC, { queue: queue() })
  posts.length = 0
  sendFails = failing
  __setStateForTest({ composerFill: null, composerFills: {}, pendingSend: {} })
  const direct = actions.sendTo(ROOM, '먼저')
  actions.enqueue('뒤이어', undefined, undefined, ROOM)
  await tick(5)
  eq('직접 전송 중에도 대기 말풍선은 바로 보이고 저장은 기다린다', [texts(), posts.length], [['뒤이어'], 0])
  answer()
  await direct
  await tick(5)
  eq(failing ? '직접 전송이 실패해도 대기 메시지는 나간다' : '응답 뒤에 대기 메시지를 보낸다', posts.map((p) => p.text), ['뒤이어'])
}

// 입력창 복원은 방마다 순서대로 남고, 소비해도 같은 식별자로 다시 보낸다
const fills = (room: string) => (getState().composerFills[room] ?? []).map((f) => [f.text, !!f.brief])
__setStateForTest({ composerFill: null, composerFills: {} })
__setStateForTest({ composerFills: { 'dm:other': [{ id: 'dm:other', text: '다른 방 글', nonce: 1 }] } })
failNext = true
actions.enqueue('대기 실패', undefined, undefined, ROOM, true)
await tick(5)
const failedSend = actions.sendTo(EXEC, '전송 실패', undefined, undefined, true)
answer()
await failedSend
eq('연속 실패해도 앞 항목이 남고 브리프 표시가 따라온다(실행 id로 보내도 방 id)', fills(ROOM), [['대기 실패', true], ['전송 실패', true]])
eq('다른 방의 복원과 섞이지 않는다', fills('dm:other'), [['다른 방 글', false]])
eq('같은 밀리초에도 nonce가 다르다', new Set((getState().composerFills[ROOM] ?? []).map((f) => f.nonce)).size, 2)
const failedId = directIds.at(-1)
for (const f of getState().composerFills[ROOM] ?? []) actions.consumeComposerFill(ROOM, f.nonce)
eq('소비하면 빈 방 키는 지우고 최근 복원은 남긴다', [ROOM in getState().composerFills, getState().composerFill?.text], [false, '전송 실패'])
sendFails = false
actions.editMessage('아직 반영 전', ROOM)
__setStateForTest({ composerFill: { id: ROOM, text: '전송 실패', nonce: 1, clientMessageId: failedId } })
const retry = actions.sendTo(ROOM, '전송 실패')
answer()
await retry
eq('같은 식별자로 재전송하고 반영 전의 다른 복원은 남긴다', [directIds.at(-1) === failedId, fills(ROOM), getState().composerFill], [true, [['아직 반영 전', false]], null])
items = [{ qid: 'b', createdAt: 1, text: '브리프 대기' }]
__caughtUpForTest(EXEC, { queue: queue() })
const remove = api.removeQueued
api.removeQueued = (async () => ({ item: { qid: 'b', createdAt: 1, text: '브리프 대기', brief: true } as QueuedMessage, queue: queue() })) as typeof api.removeQueued
__setStateForTest({ composerFills: {} })
await actions.editQueued(EXEC, 'b')
eq('대기 메시지를 고치면 브리프 표시가 돌아온다', fills(ROOM), [['브리프 대기', true]])
api.removeQueued = remove

console.log(`\n${fail ? '❌' : '✅'} messageQueue: ${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
