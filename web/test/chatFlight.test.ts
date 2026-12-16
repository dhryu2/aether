import assert from 'node:assert/strict'
import {
  armFlight,
  claimFlight,
  computePushUpDeltas,
  finishFlight,
  flightHides,
  getFlights,
  prefersReducedMotion,
  subscribeFlights,
  type FlightRect,
} from '../src/lib/chatFlight'

function test(name: string, fn: () => void) {
  try {
    fn()
    console.log(`PASS: ${name}`)
  } catch (err) {
    console.error(`FAIL: ${name}`)
    throw err
  }
}

const pill: FlightRect = { left: 0, top: 600, width: 400, height: 40 }
const clear = () => getFlights().forEach((f) => finishFlight(f.id))

test('착지 전에는 같은 세션·같은 글의 새 말풍선만 숨긴다(지난 같은 글은 그대로)', () => {
  clear()
  armFlight(['room-a', 'exec-a'], '안녕', pill, 'gray', 1000)
  const list = getFlights()
  assert.equal(flightHides(list, 'exec-a', 'u-c-1', '안녕', true), true)
  assert.equal(flightHides(list, 'room-a', 'u-c-1', '안녕', true), true)
  assert.equal(flightHides(list, 'exec-a', 'u-5', '안녕', false), false) // 이미 확정된 지난 말
  assert.equal(flightHides(list, 'exec-a', 'u-c-1', '다른 말', true), false)
  assert.equal(flightHides(list, 'exec-b', 'u-c-1', '안녕', true), false) // 나눈 화면의 다른 칸
})

test('착지하면 묶인 key만 숨기고, 끝나면 다시 보인다', () => {
  clear()
  const id = armFlight(['exec-a'], '안녕', pill, 'gray', 1000)
  assert.equal(claimFlight('exec-a', '안녕', 'u-c-1', 1100)?.id, id)
  const bound = getFlights()
  assert.equal(flightHides(bound, 'exec-a', 'u-c-1', '안녕', false), true) // 서버 확정본으로 바뀌어도(같은 key) 숨김 유지
  assert.equal(flightHides(bound, 'exec-a', 'u-c-2', '안녕', true), false)
  assert.equal(claimFlight('exec-a', '안녕', 'u-c-2', 1100), null) // 한 비행표는 한 번만 착지한다
  finishFlight(id)
  assert.equal(flightHides(getFlights(), 'exec-a', 'u-c-1', '안녕', false), false)
})

test('오래된 비행표(다른 기기·자동 전송)는 착지시키지 않는다', () => {
  clear()
  armFlight(['exec-a'], '안녕', pill, 'gray', 1000)
  assert.equal(claimFlight('exec-a', '안녕', 'u-c-1', 2500), null)
})

test('비행표가 바뀔 때마다 구독자에게 알린다', () => {
  clear()
  let n = 0
  const off = subscribeFlights(() => n++)
  const id = armFlight(['exec-a'], '안녕', pill, 'gray')
  claimFlight('exec-a', '안녕', 'u-c-1')
  finishFlight(id)
  finishFlight(id) // 이미 끝난 비행은 다시 알리지 않는다
  off()
  assert.equal(n, 3)
})

test('임시 말풍선이 확정본으로 바뀌어도(높이 그대로) 밀어 올림이 돌지 않는다', () => {
  // 확정본은 새 상자로 잡히지만(제외 목록) 위의 말들은 제자리다 → 움직일 말이 없다.
  const prev = new Map([['a', -200], ['local', -60]])
  const next = new Map([['a', -200], ['echo', -60]])
  assert.equal(computePushUpDeltas(prev, next, new Set(['echo'])).size, 0)
})

test('밀려 올라간 말만 고르고 새로 들어온 것·작은 흔들림은 뺀다', () => {
  const prev = new Map([
    ['a', 100],
    ['b', 200],
    ['c', 300],
  ])
  const next = new Map([
    ['a', 40], // 60 올라감
    ['b', 195], // 5 — 무시
    ['c', 300], // 그대로
    ['new', 380], // 새로 들어옴(prev에 없음)
  ])
  assert.deepEqual([...computePushUpDeltas(prev, next, new Set(['new']))], [['a', 60]])
})

test('밀린 거리는 180px에서 자르고, 제외 목록의 key는 건너뛴다', () => {
  const prev = new Map([
    ['a', 500],
    ['b', 500],
  ])
  const next = new Map([
    ['a', 100],
    ['b', 100],
  ])
  assert.deepEqual([...computePushUpDeltas(prev, next, new Set(['b']))], [['a', 180]])
})

test('아래로 내려간 말(위쪽 말이 사라짐)은 밀어 올리지 않는다', () => {
  assert.equal(computePushUpDeltas(new Map([['a', 100]]), new Map([['a', 150]]), new Set()).size, 0)
})

test('브라우저 밖(window 없음)에서도 움직임 줄이기 판정이 터지지 않는다', () => {
  assert.equal(prefersReducedMotion(), false)
})
