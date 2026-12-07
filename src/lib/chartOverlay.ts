import { overlayBox, type OverlayBox } from './chartPhone.ts'

/** Read the visual viewport, or the layout viewport when it is missing. */
export function readOverlayBox(win: Window = window): OverlayBox {
  const vv = win.visualViewport
  return overlayBox(
    vv
      ? { offsetTop: vv.offsetTop, offsetLeft: vv.offsetLeft, width: vv.width, height: vv.height }
      : null,
    { width: win.innerWidth, height: win.innerHeight },
  )
}

export function applyOverlayBox(node: HTMLElement, box: OverlayBox): void {
  node.style.top = `${box.top}px`
  node.style.left = `${box.left}px`
  node.style.right = 'auto'
  node.style.bottom = 'auto'
  node.style.width = `${box.width}px`
  node.style.height = `${box.height}px`
}

export function clearOverlayBox(node: HTMLElement): void {
  node.style.top = ''
  node.style.left = ''
  node.style.right = ''
  node.style.bottom = ''
  node.style.width = ''
  node.style.height = ''
}

/**
 * Lock the page while a phone chart is maximized. Returns a restore function.
 * Saves inline styles only, so a class-based detail lock (qm-detail-open) stays.
 */
export function lockPageScroll(doc: Document = document, win: Window = window): () => void {
  const html = doc.documentElement
  const body = doc.body
  const y = win.scrollY || html.scrollTop || 0
  const prev = {
    htmlOverflow: html.style.overflow,
    htmlOverscroll: html.style.overscrollBehavior,
    bodyOverflow: body.style.overflow,
    bodyOverscroll: body.style.overscrollBehavior,
    bodyPosition: body.style.position,
    bodyTop: body.style.top,
    bodyLeft: body.style.left,
    bodyRight: body.style.right,
    bodyWidth: body.style.width,
  }
  html.style.overflow = 'hidden'
  html.style.overscrollBehavior = 'none'
  body.style.overflow = 'hidden'
  body.style.overscrollBehavior = 'none'
  body.style.position = 'fixed'
  body.style.top = `-${y}px`
  body.style.left = '0'
  body.style.right = '0'
  body.style.width = '100%'
  return () => {
    html.style.overflow = prev.htmlOverflow
    html.style.overscrollBehavior = prev.htmlOverscroll
    body.style.overflow = prev.bodyOverflow
    body.style.overscrollBehavior = prev.bodyOverscroll
    body.style.position = prev.bodyPosition
    body.style.top = prev.bodyTop
    body.style.left = prev.bodyLeft
    body.style.right = prev.bodyRight
    body.style.width = prev.bodyWidth
    win.scrollTo(0, y)
  }
}
