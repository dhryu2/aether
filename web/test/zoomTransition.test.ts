import assert from 'node:assert/strict'
import { rectInViewport, releaseZoomNames, zoomFallbackReason } from '../src/lib/zoomTransition'

const viewport = { width: 390, height: 844 }
const ok = { narrow: true, supported: true, reducedMotion: false, rect: { left: 300, top: 50, width: 36, height: 36 }, busy: false, viewport }

assert.equal(zoomFallbackReason(ok), null)
assert.equal(zoomFallbackReason({ ...ok, narrow: false }), 'desktop')
assert.equal(zoomFallbackReason({ ...ok, supported: false }), 'unsupported')
assert.equal(zoomFallbackReason({ ...ok, reducedMotion: true }), 'reduced-motion')
assert.equal(zoomFallbackReason({ ...ok, busy: true }), 'busy')
assert.equal(zoomFallbackReason({ ...ok, rect: null }), 'no-trigger')
assert.equal(zoomFallbackReason({ ...ok, rect: { left: 300, top: 50, width: 0, height: 36 } }), 'offscreen')
assert.equal(zoomFallbackReason({ ...ok, rect: { left: 500, top: 50, width: 36, height: 36 } }), 'offscreen')
assert.equal(zoomFallbackReason({ ...ok, rect: { left: 10, top: -100, width: 36, height: 36 } }), 'offscreen')
// 일부만 걸쳐도 보이는 것으로 본다
assert.equal(rectInViewport({ left: -20, top: 10, width: 36, height: 36 }, viewport), true)
assert.equal(rectInViewport({ left: 10, top: 10, width: NaN, height: 36 }, viewport), false)

// 이름만 비우고 data-zoom-opening은 건드리지 않는다
const win = { style: { viewTransitionName: 'zoom-morph' }, dataset: { zoomOpening: '1' } }
const btn = { style: { viewTransitionName: 'zoom-morph' } }
releaseZoomNames([btn, win, null, undefined])
assert.equal(btn.style.viewTransitionName, '')
assert.equal(win.style.viewTransitionName, '')
assert.equal(win.dataset.zoomOpening, '1')

console.log('zoomTransition ok')
