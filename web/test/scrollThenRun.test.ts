import assert from 'node:assert/strict'
import { scrollThenRun } from '../src/lib/scrollThenRun'

// 가짜 대화 목록: scrollTo를 부르면 stepMs 뒤 바닥에 닿는다(stepMs=Infinity면 영영 안 닿는다).
function fakeEl(top: number, stepMs: number) {
  const el = {
    scrollHeight: 1000,
    clientHeight: 400,
    scrollTop: top,
    scrollTo() {
      if (Number.isFinite(stepMs)) setTimeout(() => { el.scrollTop = 600 }, stepMs)
    },
  }
  return el as unknown as HTMLElement
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

async function main() {
  let ran = 0
  // 이미 바닥(8px 이내) → 대기 없이 즉시
  assert.equal(scrollThenRun(fakeEl(595, 50), () => ran++, 8), null)
  assert.equal(ran, 1)
  // 목록 없음 → 즉시
  assert.equal(scrollThenRun(null, () => ran++, 8), null)
  assert.equal(ran, 2)
  // 위에 있음 → 도착 전엔 안 돌고, 도착 직후 1번만 돈다
  ran = 0
  const cancel = scrollThenRun(fakeEl(0, 80), () => ran++, 8)
  assert.ok(cancel)
  await sleep(40)
  assert.equal(ran, 0)
  await sleep(120)
  assert.equal(ran, 1)
  // 취소하면 돌지 않는다
  ran = 0
  scrollThenRun(fakeEl(0, 80), () => ran++, 8)!()
  await sleep(200)
  assert.equal(ran, 0)
  // 안 닿아도 안전 타임아웃 뒤 바닥에 고정하고 돈다
  const stuck = fakeEl(0, Infinity)
  scrollThenRun(stuck, () => ran++, 8, 100)
  await sleep(250)
  assert.equal(ran, 1)
  assert.equal(stuck.scrollTop, 1000)
  console.log('scrollThenRun ok')
}
void main()
