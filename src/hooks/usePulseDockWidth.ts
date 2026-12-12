import { useCallback, useEffect, useState } from 'react'
import {
  PULSE_DOCK_DEFAULT,
  PULSE_DOCK_WIDTH_KEY,
  clampPulseDockPref,
  clampPulseDockWidth,
  nextPulseDockPref,
} from '../lib/pulseDockLayout'
import { readJson, writeJson } from '../lib/persist'

function readPref(): number {
  if (typeof window === 'undefined') return PULSE_DOCK_DEFAULT
  const raw = readJson<unknown>(PULSE_DOCK_WIDTH_KEY)
  if (typeof raw !== 'number') return PULSE_DOCK_DEFAULT
  return clampPulseDockPref(raw)
}

function viewportWidth(): number {
  if (typeof window === 'undefined') return 1440
  return window.innerWidth
}

/** Persisted width of the Market Pulse detail pane. Display width tracks the viewport. */
export function usePulseDockWidth() {
  const [pref, setPref] = useState(readPref)
  const [viewport, setViewport] = useState(viewportWidth)

  useEffect(() => {
    const onResize = () => setViewport(window.innerWidth)
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])

  useEffect(() => {
    writeJson(PULSE_DOCK_WIDTH_KEY, pref)
  }, [pref])

  const resize = useCallback((deltaPx: number) => {
    setPref((prev) => nextPulseDockPref(prev, deltaPx, window.innerWidth))
  }, [])

  const reset = useCallback(() => {
    setPref(PULSE_DOCK_DEFAULT)
  }, [])

  return {
    width: clampPulseDockWidth(pref, viewport),
    resize,
    reset,
  }
}
