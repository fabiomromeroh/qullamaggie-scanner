import { useEffect, useRef, type RefObject } from 'react'
import {
  COARSE_POINTER_MQ,
  TOUCH_HOLD_MS,
  classifyTouchGesture,
  type TouchGesture,
} from '../lib/chartPhone.ts'

export interface ChartTouchPoint {
  clientX: number
  clientY: number
}

const SELECT_PROPS: [string, string][] = [
  ['user-select', 'none'],
  ['-webkit-user-select', 'none'],
  ['-webkit-touch-callout', 'none'],
  ['-webkit-tap-highlight-color', 'transparent'],
  ['-webkit-user-drag', 'none'],
]

function styleSurface(el: HTMLElement): void {
  for (const [name, value] of SELECT_PROPS) el.style.setProperty(name, value)
  el.style.setProperty('touch-action', 'pan-y')
}

function unstyleSurface(el: HTMLElement): void {
  for (const [name] of SELECT_PROPS) el.style.removeProperty(name)
  el.style.removeProperty('touch-action')
}

type Mode = 'undecided' | TouchGesture

/**
 * Touch chart gestures. Attaches only while `(pointer: coarse)` matches, so a
 * mouse desktop never gets the listeners or the inline touch-action.
 * Horizontal drag and a 350ms hold scrub. A vertical drag is left to the page.
 */
export function useChartTouch<T extends HTMLElement>(
  hostRef: RefObject<T | null>,
  onScrub: (point: ChartTouchPoint) => void,
  onClear: () => void,
): void {
  const scrubRef = useRef(onScrub)
  const clearRef = useRef(onClear)

  useEffect(() => {
    scrubRef.current = onScrub
    clearRef.current = onClear
  }, [onScrub, onClear])

  useEffect(() => {
    const node = hostRef.current
    if (!node || typeof matchMedia !== 'function') return
    const mq = matchMedia(COARSE_POINTER_MQ)
    let detach = () => {}

    const sync = () => {
      detach()
      detach = () => {}
      if (!mq.matches) return
      detach = attachChartTouch(node, scrubRef, clearRef)
    }
    sync()
    mq.addEventListener('change', sync)
    return () => {
      mq.removeEventListener('change', sync)
      detach()
    }
  }, [hostRef])
}

function attachChartTouch(
  node: HTMLElement,
  scrubRef: { current: (point: ChartTouchPoint) => void },
  clearRef: { current: () => void },
): () => void {
  const styled = new Set<HTMLElement>()
  const paint = (el: HTMLElement) => {
    styleSurface(el)
    styled.add(el)
  }
  paint(node)
  node.querySelectorAll('canvas, svg').forEach((el) => paint(el as HTMLElement))
  const observer = typeof MutationObserver === 'function'
    ? new MutationObserver(() => {
        node.querySelectorAll('canvas, svg').forEach((el) => paint(el as HTMLElement))
      })
    : null
  observer?.observe(node, { childList: true, subtree: true })

  let tracking = false
  let pointerId = -1
  let startX = 0
  let startY = 0
  let startT = 0
  let mode: Mode = 'undecided'
  let fromTouch = false
  let shown = false
  let openedHere = false
  let timer = 0
  let last: PointerEvent | null = null

  const show = (e: PointerEvent) => {
    shown = true
    openedHere = true
    scrubRef.current({ clientX: e.clientX, clientY: e.clientY })
  }

  const clearHold = () => {
    window.clearTimeout(timer)
    timer = 0
  }

  const onDown = (e: PointerEvent) => {
    fromTouch = e.pointerType === 'touch'
    if (!fromTouch || e.isPrimary === false) return
    tracking = true
    pointerId = e.pointerId
    startX = e.clientX
    startY = e.clientY
    startT = performance.now()
    mode = 'undecided'
    openedHere = false
    last = e
    clearHold()
    timer = window.setTimeout(() => {
      if (!tracking || mode !== 'undecided' || !last) return
      const kind = classifyTouchGesture({
        dx: last.clientX - startX,
        dy: last.clientY - startY,
        elapsedMs: TOUCH_HOLD_MS,
      })
      if (kind === 'press') show(last)
    }, TOUCH_HOLD_MS)
  }

  const onMove = (e: PointerEvent) => {
    if (!tracking || e.pointerId !== pointerId || e.pointerType !== 'touch') return
    last = e
    const dx = e.clientX - startX
    const dy = e.clientY - startY
    if (mode === 'undecided' || mode === 'press') {
      const kind = classifyTouchGesture({ dx, dy, elapsedMs: performance.now() - startT })
      if (kind === 'undecided' || kind === 'press') return
      clearHold()
      if (kind === 'vertical') {
        mode = 'vertical'
        tracking = false
        if (openedHere) {
          openedHere = false
          shown = false
          clearRef.current()
        }
        return
      }
      mode = 'horizontal'
      try {
        node.setPointerCapture(e.pointerId)
      } catch {
        /* the pointer may already be gone */
      }
    }
    if (mode !== 'horizontal') return
    if (e.cancelable) e.preventDefault()
    show(e)
  }

  const onUp = (e: PointerEvent) => {
    if (e.pointerType !== 'touch' || e.pointerId !== pointerId) return
    clearHold()
    if (mode !== 'vertical') show(e)
    tracking = false
    mode = 'undecided'
    openedHere = false
  }

  const onCancel = (e: PointerEvent) => {
    if (e.pointerType !== 'touch') return
    clearHold()
    tracking = false
    mode = 'undecided'
    openedHere = false
  }

  const onContext = (e: Event) => {
    if (fromTouch) e.preventDefault()
  }

  const onSelectStart = (e: Event) => {
    e.preventDefault()
  }

  const onDocDown = (e: PointerEvent) => {
    if (!shown) return
    const target = e.target
    if (target instanceof Node && node.contains(target)) return
    shown = false
    clearRef.current()
  }

  node.addEventListener('pointerdown', onDown)
  node.addEventListener('pointermove', onMove, { passive: false })
  node.addEventListener('pointerup', onUp)
  node.addEventListener('pointercancel', onCancel)
  node.addEventListener('contextmenu', onContext)
  node.addEventListener('selectstart', onSelectStart)
  document.addEventListener('pointerdown', onDocDown, true)

  return () => {
    clearHold()
    observer?.disconnect()
    node.removeEventListener('pointerdown', onDown)
    node.removeEventListener('pointermove', onMove)
    node.removeEventListener('pointerup', onUp)
    node.removeEventListener('pointercancel', onCancel)
    node.removeEventListener('contextmenu', onContext)
    node.removeEventListener('selectstart', onSelectStart)
    document.removeEventListener('pointerdown', onDocDown, true)
    for (const el of styled) unstyleSurface(el)
  }
}
