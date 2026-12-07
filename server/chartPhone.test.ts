import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { test } from 'node:test'
import {
  COARSE_POINTER_MQ,
  PHONE_CHART_BOX_MIN,
  PHONE_CHART_PLOT_MIN,
  PHONE_MQ,
  TOUCH_HOLD_MS,
  TOUCH_SLOP_PX,
  classifyTouchGesture,
  overlayBox,
} from '../src/lib/chartPhone.ts'

test('phone and touch media queries match the journal constants', () => {
  assert.equal(PHONE_MQ, '(max-width: 767.98px), (max-height: 500px) and (hover: none)')
  assert.equal(COARSE_POINTER_MQ, '(pointer: coarse)')
  assert.equal(TOUCH_SLOP_PX, 10)
  assert.equal(TOUCH_HOLD_MS, 350)
  assert.equal(PHONE_CHART_PLOT_MIN, 'max(360px, 58dvh)')
  assert.equal(PHONE_CHART_BOX_MIN, 'calc(max(360px, 58dvh) + 96px)')
})

test('overlayBox sizes a maximized chart to the visual viewport', () => {
  assert.deepEqual(
    overlayBox({ offsetTop: 12, offsetLeft: 4, width: 390.2, height: 700.6 }, { width: 1024, height: 768 }),
    { top: 12, left: 4, width: 390, height: 701 },
  )
  assert.deepEqual(overlayBox(null, { width: 1280.4, height: 800.2 }), {
    top: 0,
    left: 0,
    width: 1280,
    height: 800,
  })
  assert.deepEqual(overlayBox(undefined, { width: 1800, height: 1100 }), {
    top: 0,
    left: 0,
    width: 1800,
    height: 1100,
  })
  assert.deepEqual(overlayBox({}, { width: 1024, height: 768 }), {
    top: 0,
    left: 0,
    width: 1024,
    height: 768,
  })
  assert.deepEqual(overlayBox({ offsetTop: -8, offsetLeft: 0, width: -20, height: 0 }, { width: 100, height: 100 }), {
    top: -8,
    left: 0,
    width: 0,
    height: 0,
  })
})

test('classifyTouchGesture separates hold, horizontal scrub, and vertical scroll', () => {
  assert.equal(classifyTouchGesture({ dx: 0, dy: 0, elapsedMs: 0 }), 'undecided')
  assert.equal(classifyTouchGesture({ dx: 9, dy: 9, elapsedMs: 349 }), 'undecided')
  assert.equal(classifyTouchGesture({ dx: -9, dy: 4, elapsedMs: 349 }), 'undecided')
  assert.equal(classifyTouchGesture({ dx: 9, dy: 0, elapsedMs: 350 }), 'press')
  assert.equal(classifyTouchGesture({ dx: 0, dy: 0, elapsedMs: 350 }), 'press')
  assert.equal(classifyTouchGesture({ dx: 10, dy: 0, elapsedMs: 0 }), 'horizontal')
  assert.equal(classifyTouchGesture({ dx: -40, dy: 3, elapsedMs: 10 }), 'horizontal')
  assert.equal(classifyTouchGesture({ dx: 20, dy: 11, elapsedMs: 900 }), 'horizontal')
  assert.equal(classifyTouchGesture({ dx: 10, dy: 10, elapsedMs: 999 }), 'horizontal')
  assert.equal(classifyTouchGesture({ dx: 0, dy: 10, elapsedMs: 0 }), 'vertical')
  assert.equal(classifyTouchGesture({ dx: 11, dy: 12, elapsedMs: 20 }), 'vertical')
  assert.equal(classifyTouchGesture({ dx: 8, dy: 40, elapsedMs: 1000 }), 'vertical')
})

test('phone chart CSS lives only under the phone query and desktop keeps its split rules', () => {
  const root = process.cwd()
  const css = readFileSync(resolve(root, 'src/index.css'), 'utf8')
  const chart = readFileSync(resolve(root, 'src/components/DailyChartPanel.tsx'), 'utf8')
  const phoneAt = css.indexOf('@media (max-width: 767.98px), ((max-height: 500px) and (hover: none))')
  assert.ok(phoneAt > 0)
  const phoneBlock = css.slice(phoneAt, css.indexOf('/* phone chart overlay', phoneAt))
  assert.match(phoneBlock, /min-height: max\(360px, 58dvh\)/)
  assert.match(phoneBlock, /flex: 1 0 auto/)
  assert.match(phoneBlock, /min-height: calc\(max\(360px, 58dvh\) \+ 96px\)/)
  assert.match(phoneBlock, /overflow-x: auto/)
  assert.match(phoneBlock, /height: 38px/)
  assert.match(phoneBlock, /font-size: 12px/)
  assert.match(phoneBlock, /text-overflow: ellipsis/)
  const desktopAt = css.indexOf('@media (min-width: 1024px)')
  assert.ok(desktopAt > 0)
  assert.ok(desktopAt < phoneAt)
  assert.equal(css.slice(desktopAt, phoneAt).includes('58dvh'), false)
  assert.match(chart, /autoSize: false/)
  assert.match(chart, /useChartTouch/)
  assert.match(chart, /PHONE_MQ/)
  assert.match(chart, /horzTouchDrag: false/)
  assert.match(chart, /vertTouchDrag: false/)
  assert.match(chart, /Maximize chart/)
})
