import { useEffect, useState } from 'react'
import { pulseListShowsExtra } from '../lib/pulseCompact'
import { usePulseLayoutState } from '../lib/pulseLayoutContext'

const DESKTOP_MQ = '(min-width: 1024px)'

function desktopNow(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false
  return window.matchMedia(DESKTOP_MQ).matches
}

/**
 * Compact list columns while a stock is open on a desktop viewport.
 * Phones keep every column under the full-screen sheet.
 */
export function usePulseCompact() {
  const { detailOpen, listWidth } = usePulseLayoutState()
  const [desktop, setDesktop] = useState(desktopNow)

  useEffect(() => {
    const mq = window.matchMedia(DESKTOP_MQ)
    const onChange = () => setDesktop(mq.matches)
    onChange()
    mq.addEventListener('change', onChange)
    return () => mq.removeEventListener('change', onChange)
  }, [])

  const compact = detailOpen && desktop
  return {
    compact,
    listWidth,
    showExtra: compact && pulseListShowsExtra(listWidth),
  }
}
