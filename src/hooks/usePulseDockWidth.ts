import { useCallback, useEffect, useState } from 'react'
import {
  PULSE_DOCK_WIDTH_KEY,
  PULSE_LIST_DEFAULT,
  PULSE_LIST_WIDTH_KEY,
  nextPulseListPref,
  pulseSplitWidths,
  resolvePulseListPref,
} from '../lib/pulseDockLayout'
import { readJson, writeJson } from '../lib/persist'

function readPref(): number {
  if (typeof window === 'undefined') return PULSE_LIST_DEFAULT
  // The legacy key is read only so a saved dock width can be ignored.
  return resolvePulseListPref(
    readJson<unknown>(PULSE_LIST_WIDTH_KEY),
    readJson<unknown>(PULSE_DOCK_WIDTH_KEY),
  )
}

function viewportWidth(): number {
  if (typeof window === 'undefined') return 1440
  return window.innerWidth
}

/**
 * Narrow Market Pulse list while a stock is open, and the dock width that
 * fills the rest of the viewport. The list preference is persisted. A legacy
 * `qm-pulse-dock-width` value is not written and does not size the dock.
 */
export function usePulseDockWidth() {
  const [pref, setPref] = useState(readPref)
  const [viewport, setViewport] = useState(viewportWidth)

  useEffect(() => {
    const onResize = () => setViewport(window.innerWidth)
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])

  useEffect(() => {
    writeJson(PULSE_LIST_WIDTH_KEY, pref)
  }, [pref])

  const resize = useCallback((deltaPx: number) => {
    setPref((prev) => nextPulseListPref(prev, deltaPx))
  }, [])

  const reset = useCallback(() => {
    setPref(PULSE_LIST_DEFAULT)
  }, [])

  const split = pulseSplitWidths(pref, viewport)
  return {
    listWidth: split.list,
    dockWidth: split.dock,
    resize,
    reset,
  }
}
