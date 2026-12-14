import assert from 'node:assert/strict'
import { swipeProgress, shouldComplete, releaseVelocity, FLING_PX_PER_MS } from '../src/lib/edgeSwipe'

assert.equal(swipeProgress(100, 400), 0.25)
assert.equal(swipeProgress(-50, 400), 0)
assert.equal(swipeProgress(900, 400), 1)
assert.equal(swipeProgress(10, 0), 0)

assert.equal(shouldComplete(0.6, 0), true)
assert.equal(shouldComplete(0.5, 0), false)
assert.equal(shouldComplete(0.1, FLING_PX_PER_MS + 0.1), true) // 빠르게 오른쪽으로 튕김
assert.equal(shouldComplete(0.9, -(FLING_PX_PER_MS + 0.1)), false) // 빠르게 되돌림
assert.equal(releaseVelocity(1, 150), 0)
assert.equal(releaseVelocity(1, 50), 1)
console.log('edgeSwipe ok')
