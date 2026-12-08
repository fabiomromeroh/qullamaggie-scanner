import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { test } from 'node:test'
import {
  CHART_TOUCH_ACTION,
  COARSE_POINTER_MQ,
  DBLTAP_IGNORE,
  DBLTAP_MOVE,
  DBLTAP_MS,
  DBLTAP_PX,
  PHONE_CHART_BOX_MIN,
  PHONE_CHART_PLOT_MIN,
  PHONE_MQ,
  TOUCH_HOLD_MS,
  TOUCH_SLOP_PX,
  classifyTouchGesture,
  coarseChartHandleOptions,
  createTapTracker,
  formatVisibleLogicalRange,
  ignoreDoubleTapTarget,
  isDoubleTap,
  noteTap,
  overlayBox,
  readChartDebugFlag,
  shouldCancelSecondTapStart,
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
  assert.match(chart, /coarseChartHandleOptions\(\)/)
  assert.doesNotMatch(chart, /horzTouchDrag:\s*false/)
  assert.doesNotMatch(chart, /vertTouchDrag:\s*false/)
  assert.match(chart, /horzTouchDrag: true/)
  assert.match(chart, /Maximize chart/)
  assert.match(chart, /readChartDebugFlag/)
  assert.match(chart, /formatVisibleLogicalRange/)
  const touch = readFileSync(resolve(root, 'src/hooks/useChartTouch.ts'), 'utf8')
  assert.doesNotMatch(touch, /pan-y/)
  assert.doesNotMatch(touch, /setPointerCapture/)
  assert.match(touch, /CHART_TOUCH_ACTION/)
  assert.match(touch, /noteTap/)
  assert.match(touch, /shouldCancelSecondTapStart/)
  const coarseAt = css.indexOf('@media (pointer: coarse)')
  assert.ok(coarseAt > phoneAt)
  const coarseBlock = css.slice(coarseAt)
  assert.match(coarseBlock, /touch-action:\s*manipulation/)
  assert.equal(css.slice(desktopAt, phoneAt).includes('touch-action: manipulation'), false)
})

test('coarse chart options pan and pinch, and touch-action stays manipulation', () => {
  assert.equal(CHART_TOUCH_ACTION, 'manipulation')
  const opts = coarseChartHandleOptions()
  assert.deepEqual(opts.handleScroll, {
    mouseWheel: true,
    pressedMouseMove: true,
    horzTouchDrag: true,
    vertTouchDrag: true,
  })
  assert.equal(opts.handleScale.pinch, true)
  assert.equal(readChartDebugFlag('?chartDebug=1'), true)
  assert.equal(readChartDebugFlag('chartDebug=1&other=2'), true)
  assert.equal(readChartDebugFlag('?chartDebug=0'), false)
  assert.equal(readChartDebugFlag(''), false)
  assert.equal(formatVisibleLogicalRange(null), '')
  assert.equal(formatVisibleLogicalRange(undefined), '')
  assert.equal(formatVisibleLogicalRange({ from: 1.5, to: 80 }), '1.5,80')
  assert.equal(formatVisibleLogicalRange({ from: Number.NaN, to: 4 }), '')
})

test('double tap is two quick close taps, and a slow, far, or moved touch is not', () => {
  assert.equal(DBLTAP_MS, 320)
  assert.equal(DBLTAP_PX, 32)
  assert.equal(DBLTAP_MOVE, 16)
  assert.equal(DBLTAP_IGNORE, 'button, a, input, textarea, select, [data-no-dbltap]')
  assert.equal(isDoubleTap(null, { t: 100, x: 10, y: 10 }), false)
  assert.equal(isDoubleTap({ t: 100, x: 10, y: 10 }, { t: 100, x: 10, y: 10 }), false)
  assert.equal(isDoubleTap({ t: 100, x: 10, y: 10 }, { t: 250, x: 12, y: 11 }), true)
  assert.equal(isDoubleTap({ t: 100, x: 10, y: 10 }, { t: 500, x: 10, y: 10 }), false)
  assert.equal(isDoubleTap({ t: 100, x: 10, y: 10 }, { t: 200, x: 80, y: 10 }), false)

  const taps = createTapTracker()
  assert.equal(taps.recognize({ t: 10, x: 0, y: 0 }), false)
  assert.equal(taps.peek({ t: 200, x: 4, y: 0 }), true)
  assert.equal(taps.recognize({ t: 200, x: 4, y: 0 }), true)
  assert.equal(taps.recognize({ t: 300, x: 4, y: 0 }), false)

  const quick = createTapTracker()
  assert.equal(noteTap(quick, { t: 10, x: 20, y: 20 }, 0), false)
  assert.equal(noteTap(quick, { t: 200, x: 22, y: 21 }, 2), true)
  assert.equal(noteTap(quick, { t: 280, x: 22, y: 21 }, 0), false)

  const slow = createTapTracker()
  assert.equal(noteTap(slow, { t: 0, x: 0, y: 0 }, 0), false)
  assert.equal(noteTap(slow, { t: 321, x: 0, y: 0 }, 0), false)

  const far = createTapTracker()
  assert.equal(noteTap(far, { t: 0, x: 0, y: 0 }, 0), false)
  assert.equal(noteTap(far, { t: 100, x: 40, y: 0 }, 0), false)

  const moved = createTapTracker()
  assert.equal(noteTap(moved, { t: 0, x: 10, y: 10 }, 17), false)
  assert.equal(noteTap(moved, { t: 80, x: 10, y: 10 }, 0), false)
  assert.equal(noteTap(moved, { t: 160, x: 12, y: 10 }, DBLTAP_MOVE), true)

  const ignored = createTapTracker()
  assert.equal(noteTap(ignored, { t: 0, x: 0, y: 0 }, 0, { ignored: true }), false)
  assert.equal(noteTap(ignored, { t: 100, x: 1, y: 1 }, 0), false)
  assert.equal(noteTap(ignored, { t: 0, x: 0, y: 0 }, 0, { enabled: false }), false)

  assert.equal(ignoreDoubleTapTarget(null), false)
  assert.equal(ignoreDoubleTapTarget({ closest: () => null }), false)
  assert.equal(
    ignoreDoubleTapTarget({ closest: (sel: string) => (sel === DBLTAP_IGNORE ? {} : null) }),
    true,
  )

  const peek = createTapTracker()
  noteTap(peek, { t: 0, x: 5, y: 5 }, 0)
  const second = { t: 100, x: 6, y: 5 }
  assert.equal(
    shouldCancelSecondTapStart(peek, second, { enabled: true, ignored: false, cancelable: true }),
    true,
  )
  assert.equal(
    shouldCancelSecondTapStart(peek, second, { enabled: true, ignored: false, cancelable: false }),
    false,
  )
  assert.equal(
    shouldCancelSecondTapStart(peek, second, { enabled: true, ignored: true, cancelable: true }),
    false,
  )
  assert.equal(
    shouldCancelSecondTapStart(peek, { t: 100, x: 80, y: 5 }, { enabled: true, ignored: false, cancelable: true }),
    false,
  )
  assert.equal(
    shouldCancelSecondTapStart(createTapTracker(), second, { enabled: true, ignored: false, cancelable: true }),
    false,
  )
})
