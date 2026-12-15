import assert from 'node:assert/strict'
import {
  FLING_PX_PER_MS,
  PULL_MAX,
  PULL_THRESHOLD,
  nextTabIndex,
  pagerOffset,
  pullDistance,
  releaseVelocity,
  rubberBand,
  sheetDismissProgress,
  sheetDismissThreshold,
  sheetDragOffset,
  shouldComplete,
  shouldDismissSheet,
  shouldTriggerPull,
  swipeProgress,
} from '../src/lib/edgeSwipe'

assert.equal(swipeProgress(100, 400), 0.25)
assert.equal(swipeProgress(-50, 400), 0)
assert.equal(swipeProgress(900, 400), 1)
assert.equal(swipeProgress(10, 0), 0)

assert.equal(shouldComplete(0.6, 0), true)
assert.equal(shouldComplete(0.5, 0), false)
assert.equal(shouldComplete(0.4, 0, 0.35), true)
assert.equal(shouldComplete(0.1, FLING_PX_PER_MS + 0.1), true) // 빠르게 오른쪽으로 튕김
assert.equal(shouldComplete(0.9, -(FLING_PX_PER_MS + 0.1)), false) // 빠르게 되돌림
assert.equal(releaseVelocity(1, 150), 0)
assert.equal(releaseVelocity(1, 50), 1)

// 고무줄 저항
assert.equal(rubberBand(0, 80), 0)
assert.ok(rubberBand(80, 80) > 39 && rubberBand(80, 80) < 41)
assert.ok(rubberBand(-1000, 80) < 0 && rubberBand(-1000, 80) > -80)

// 홈 3탭 가로 페이저 위치 및 끝단 저항
assert.deepEqual(pagerOffset(1, 3, -100, 400), { px: -500, tabPos: 1.25 })
assert.deepEqual(pagerOffset(1, 3, 200, 400), { px: -200, tabPos: 0.5 })
const leftEdge = pagerOffset(0, 3, 200, 400)
assert.ok(leftEdge.px > 0 && leftEdge.px < 84)
assert.equal(leftEdge.tabPos, 0)
const rightEdge = pagerOffset(2, 3, -200, 400)
assert.ok(rightEdge.px < -800 && rightEdge.px > -884)
assert.equal(rightEdge.tabPos, 2)

// 홈 3탭 전환 판정
assert.equal(nextTabIndex(1, 3, -150, 400, 0), 2) // 37.5% 왼쪽 스와이프 → 다음 탭
assert.equal(nextTabIndex(1, 3, -80, 400, 0), 1) // 20% 미달 → 유지
assert.equal(nextTabIndex(1, 3, -40, 400, -(FLING_PX_PER_MS + 0.1)), 2) // 빠른 왼쪽 플링 → 다음 탭
assert.equal(nextTabIndex(1, 3, 40, 400, FLING_PX_PER_MS + 0.1), 0) // 빠른 오른쪽 플링 → 이전 탭
assert.equal(nextTabIndex(0, 3, 200, 400, 1), 0) // 첫 탭 끝단 클램프
assert.equal(nextTabIndex(2, 3, -200, 400, -1), 2) // 마지막 탭 끝단 클램프

// 당겨서 새로고침
assert.equal(pullDistance(0), 0)
assert.equal(pullDistance(-40), 0)
assert.ok(pullDistance(120) > 0 && pullDistance(120) < PULL_MAX)
assert.equal(shouldTriggerPull(PULL_THRESHOLD - 1), false)
assert.equal(shouldTriggerPull(PULL_THRESHOLD), true)

// 폰 시트 끌어내려 닫기
assert.equal(sheetDismissThreshold(500), 140)
assert.equal(sheetDismissThreshold(900), 160) // 최대 160
assert.equal(sheetDismissProgress(-10, 400), 0)
assert.equal(sheetDismissProgress(200, 400), 0.5)
assert.equal(sheetDismissProgress(900, 400), 1)
assert.equal(sheetDismissProgress(10, 0), 0)
assert.equal(shouldDismissSheet(141, 0, 500), true)
assert.equal(shouldDismissSheet(100, 0, 500), false)
assert.equal(shouldDismissSheet(20, FLING_PX_PER_MS + 0.1, 400), true) // 아래로 빠른 튕김
assert.equal(shouldDismissSheet(-50, FLING_PX_PER_MS + 0.1, 400), false) // 위쪽이면 닫지 않는다
assert.equal(shouldDismissSheet(0, 5, 400), false)
assert.equal(shouldDismissSheet(200, -(FLING_PX_PER_MS + 0.1), 400), false) // 임계를 넘었어도 위로 빠르게 튕기면 취소
assert.equal(sheetDragOffset(80), 80)
assert.equal(sheetDragOffset(0), 0)
assert.ok(sheetDragOffset(-100) < 0 && sheetDragOffset(-100) > -24)

console.log('edgeSwipe ok')
