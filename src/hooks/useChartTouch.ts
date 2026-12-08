import { useEffect, useRef, type RefObject } from 'react'
import {
  CHART_TOUCH_ACTION,
  COARSE_POINTER_MQ,
  createTapTracker,
  ignoreDoubleTapTarget,
  noteTap,
  shouldCancelSecondTapStart,
} from '../lib/chartPhone.ts'

const SELECT_PROPS: [string, string][] = [
  ['user-select', 'none'],
  ['-webkit-user-select', 'none'],
  ['-webkit-touch-callout', 'none'],
  ['-webkit-tap-highlight-color', 'transparent'],
  ['-webkit-user-drag', 'none'],
]

function paintSurface(el: HTMLElement, styled: Set<HTMLElement>): void {
  for (const [name, value] of SELECT_PROPS) el.style.setProperty(name, value)
  el.style.setProperty('touch-action', CHART_TOUCH_ACTION)
  if (!el.hasAttribute('data-chart-surface')) el.setAttribute('data-chart-surface', '')
  styled.add(el)
}

function unstyleSurface(el: HTMLElement): void {
  for (const [name] of SELECT_PROPS) el.style.removeProperty(name)
  el.style.removeProperty('touch-action')
  if (el.getAttribute('data-chart-surface') === '') el.removeAttribute('data-chart-surface')
}

/**
 * Selection and callout guard. Does not decide pan versus scroll.
 * Touch action is `manipulation` so the chart can pan and pinch, and the browser
 * does not zoom on a double tap. A vertical drag outside this node still scrolls the page.
 */
function styleTree(node: HTMLElement, styled: Set<HTMLElement>): void {
  paintSurface(node, styled)
  node.querySelectorAll('.qm-chart-host, canvas, svg').forEach((el) => {
    paintSurface(el as HTMLElement, styled)
  })
}

interface DoubleTapOpts {
  /** Always true here. Measure mode and drawing overlays must not swallow the gesture. */
  enabled: () => boolean
  toggle: () => void
}

/**
 * Double tap (touch) or double click (mouse) toggles maximize.
 * A tap is a down+up that stays inside DBLTAP_MOVE. The second tap has to land
 * inside the time and distance window. Buttons, links, and fields are left alone.
 * Listeners use capture so a drawing layer or overlay cannot stop the gesture.
 */
function attachChartDoubleTap(node: HTMLElement, opts: DoubleTapOpts): () => void {
  const taps = createTapTracker()
  let down: { id: number; x: number; y: number } | null = null
  let suppressClickUntil = 0

  const onDown = (e: PointerEvent) => {
    if (e.isPrimary === false) return
    if (e.pointerType === 'mouse') return
    const enabled = opts.enabled()
    const ignored = ignoreDoubleTapTarget(e.target)
    if (!enabled || ignored) {
      taps.reset()
      down = null
      return
    }
    down = { id: e.pointerId, x: e.clientX, y: e.clientY }
    const now = { t: performance.now(), x: e.clientX, y: e.clientY }
    if (shouldCancelSecondTapStart(taps, now, { enabled, ignored, cancelable: e.cancelable })) {
      e.preventDefault()
    }
  }

  const onUp = (e: PointerEvent) => {
    if (e.pointerType === 'mouse') return
    if (!down || down.id !== e.pointerId) return
    const moved = Math.hypot(e.clientX - down.x, e.clientY - down.y)
    down = null
    const hit = noteTap(
      taps,
      { t: performance.now(), x: e.clientX, y: e.clientY },
      moved,
      { enabled: opts.enabled(), ignored: ignoreDoubleTapTarget(e.target) },
    )
    if (!hit) return
    if (e.cancelable) e.preventDefault()
    suppressClickUntil = performance.now() + 500
    opts.toggle()
  }

  const onCancel = () => {
    down = null
    taps.reset()
  }

  const onDblClick = (e: MouseEvent) => {
    if (performance.now() < suppressClickUntil) {
      e.preventDefault()
      return
    }
    if (!opts.enabled() || ignoreDoubleTapTarget(e.target)) return
    e.preventDefault()
    opts.toggle()
  }

  const onTouchStart = (e: TouchEvent) => {
    if (e.touches.length !== 1) {
      taps.reset()
      return
    }
    const t = e.touches[0]
    if (!t) return
    const now = { t: performance.now(), x: t.clientX, y: t.clientY }
    if (
      shouldCancelSecondTapStart(taps, now, {
        enabled: opts.enabled(),
        ignored: ignoreDoubleTapTarget(e.target),
        cancelable: e.cancelable,
      })
    ) {
      e.preventDefault()
    }
  }

  node.addEventListener('pointerdown', onDown, true)
  node.addEventListener('pointerup', onUp, true)
  node.addEventListener('pointercancel', onCancel, true)
  node.addEventListener('dblclick', onDblClick)
  node.addEventListener('touchstart', onTouchStart, { passive: false, capture: true })
  return () => {
    node.removeEventListener('pointerdown', onDown, true)
    node.removeEventListener('pointerup', onUp, true)
    node.removeEventListener('pointercancel', onCancel, true)
    node.removeEventListener('dblclick', onDblClick)
    node.removeEventListener('touchstart', onTouchStart, true)
  }
}

function attachCoarseChartTouch(node: HTMLElement, toggle: () => void): () => void {
  const styled = new Set<HTMLElement>()
  styleTree(node, styled)
  const observer =
    typeof MutationObserver === 'function'
      ? new MutationObserver(() => styleTree(node, styled))
      : null
  observer?.observe(node, { childList: true, subtree: true })

  let fromTouch = false
  const onPointerDown = (e: PointerEvent) => {
    fromTouch = e.pointerType === 'touch'
  }
  const onContext = (e: Event) => {
    if (fromTouch) e.preventDefault()
  }
  const onSelectStart = (e: Event) => {
    e.preventDefault()
  }
  node.addEventListener('pointerdown', onPointerDown)
  node.addEventListener('contextmenu', onContext)
  node.addEventListener('selectstart', onSelectStart)

  const detachDoubleTap = attachChartDoubleTap(node, {
    enabled: () => true,
    toggle,
  })

  return () => {
    detachDoubleTap()
    observer?.disconnect()
    node.removeEventListener('pointerdown', onPointerDown)
    node.removeEventListener('contextmenu', onContext)
    node.removeEventListener('selectstart', onSelectStart)
    for (const el of styled) unstyleSurface(el)
  }
}

/**
 * Phone chart touch. Attaches only while `(pointer: coarse)` matches, so a mouse
 * desktop never gets the listeners or the inline touch-action.
 * One-finger drags are left to lightweight-charts (pan and pinch). A double tap
 * toggles maximize. The page scroll lock is not touched here.
 */
export function useChartTouch<T extends HTMLElement>(
  surfaceRef: RefObject<T | null>,
  onDoubleTap: () => void,
): void {
  const toggleRef = useRef(onDoubleTap)

  useEffect(() => {
    toggleRef.current = onDoubleTap
  }, [onDoubleTap])

  useEffect(() => {
    const node = surfaceRef.current
    if (!node || typeof matchMedia !== 'function') return
    const mq = matchMedia(COARSE_POINTER_MQ)
    let detach = () => {}
    const sync = () => {
      detach()
      detach = () => {}
      if (!mq.matches) return
      detach = attachCoarseChartTouch(node, () => toggleRef.current())
    }
    sync()
    mq.addEventListener('change', sync)
    return () => {
      mq.removeEventListener('change', sync)
      detach()
    }
  }, [surfaceRef])
}
