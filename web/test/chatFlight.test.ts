import assert from 'node:assert/strict'
import {
  computeFlightDelta,
  computePushUpDeltas,
  consumeFlightOrigin,
  prefersReducedMotion,
  recordFlightOrigin,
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

const rect = (left: number, top: number, width: number, height: number): FlightRect => ({
  left,
  top,
  width,
  height,
  right: left + width,
  bottom: top + height,
})

test('출발점이 없으면 아래에서 곧게 96px 올라온다', () => {
  assert.deepEqual(computeFlightDelta(null, rect(100, 300, 200, 40)), { dx: 0, dy: 96 })
})

test('입력창 글 칸의 68% 지점에서 말풍선 가운데로 날아온다', () => {
  // 출발 x = 0 + min(400*0.68, 376) = 272, 목표 가운데 = 200 + 50 = 250 → dx 22
  // dy = 600 - 480 + 18 = 138
  assert.deepEqual(computeFlightDelta(rect(0, 600, 400, 40), rect(200, 480, 100, 40)), { dx: 22, dy: 138 })
})

test('좁은 글 칸은 오른쪽 끝에서 24px 안쪽을 넘지 않는다', () => {
  // min(30*0.68=20.4, 6) = 6 → 출발 x 506, 목표 가운데 500 → dx 6
  assert.equal(computeFlightDelta(rect(500, 600, 30, 40), rect(450, 500, 100, 40)).dx, 6)
})

test('가로 이동은 ±180px, 세로 이동은 76~260px로 자른다', () => {
  assert.deepEqual(computeFlightDelta(rect(0, 2000, 1000, 40), rect(-500, 100, 40, 40)), { dx: 180, dy: 260 })
  assert.deepEqual(computeFlightDelta(rect(0, 100, 100, 40), rect(800, 500, 40, 40)), { dx: -180, dy: 76 })
})

test('출발점은 세션별로 한 번만 꺼낸다(나눈 화면에서 다른 칸 좌표를 쓰지 않는다)', () => {
  recordFlightOrigin('room-a', rect(0, 600, 300, 40), 1000)
  recordFlightOrigin('room-b', rect(500, 600, 300, 40), 1000)
  assert.equal(consumeFlightOrigin('room-c', 1500, 1100), null)
  assert.deepEqual(consumeFlightOrigin('room-b', 1500, 1100), rect(500, 600, 300, 40))
  assert.equal(consumeFlightOrigin('room-b', 1500, 1100), null)
  assert.deepEqual(consumeFlightOrigin('room-a', 1500, 1100), rect(0, 600, 300, 40))
})

test('오래된 출발점은 버린다', () => {
  recordFlightOrigin('room-a', rect(0, 600, 300, 40), 1000)
  assert.equal(consumeFlightOrigin('room-a', 1500, 2600), null)
  assert.equal(consumeFlightOrigin('room-a', 1500, 2600), null) // 버린 뒤에도 남지 않는다
})

test('null을 적으면 그 세션의 출발점을 지운다', () => {
  recordFlightOrigin('room-a', rect(0, 600, 300, 40), 1000)
  recordFlightOrigin('room-a', null, 1000)
  assert.equal(consumeFlightOrigin('room-a', 1500, 1000), null)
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
