import assert from 'node:assert/strict'
import { scrollCollapseProgress } from '../src/components/shell/useScrollCollapse'

assert.equal(scrollCollapseProgress(0, 48), 0)
assert.equal(scrollCollapseProgress(24, 48), 0.5)
assert.equal(scrollCollapseProgress(48, 48), 1)
assert.equal(scrollCollapseProgress(500, 48), 1)
assert.equal(scrollCollapseProgress(-30, 48), 0)
assert.equal(scrollCollapseProgress(NaN, 48), 0)
assert.equal(scrollCollapseProgress(10, 0), 0)
assert.equal(scrollCollapseProgress(10, NaN), 0)

console.log('scrollCollapse ok')
