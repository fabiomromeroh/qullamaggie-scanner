import { useEffect, useState } from 'react'
import { pulseListShowsExtra } from '../lib/pulseCompact'
import { usePulseLayoutState } from '../lib/pulseLayoutContext'
import { PHONE_MQ } from '../lib/viewport'

const DESKTOP_MQ = '(min-width: 1024px)'

function matches(query: string): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false
  return window.matchMedia(query).matches
}

/**
 * Compact list columns while a stock is open on a desktop viewport.
 * Phones (<md) use the phone column set instead of the dock compact set.
 */
export function usePulseCompact() {
  const { detailOpen, listWidth } = usePulseLayoutState()
  const [desktop, setDesktop] = useState(() => matches(DESKTOP_MQ))
  const [phone, setPhone] = useState(() => matches(PHONE_MQ))

  useEffect(() => {
    const desktopMq = window.matchMedia(DESKTOP_MQ)
    const phoneMq = window.matchMedia(PHONE_MQ)
    const onChange = () => {
      setDesktop(desktopMq.matches)
      setPhone(phoneMq.matches)
    }
    onChange()
    desktopMq.addEventListener('change', onChange)
    phoneMq.addEventListener('change', onChange)
    return () => {
      desktopMq.removeEventListener('change', onChange)
      phoneMq.removeEventListener('change', onChange)
    }
  }, [])

  const compact = detailOpen && desktop
  return {
    compact,
    phone,
    listWidth,
    showExtra: compact && pulseListShowsExtra(listWidth),
  }
}
