import { useCallback, useEffect, useState } from 'react'
import { readJson, writeJson } from '../lib/persist'
import {
  SPLIT_DEFAULT_PANEL,
  SPLIT_LIST_DEFAULT,
  SPLIT_LIST_WIDTH_KEY,
  SPLIT_MIN_CHART,
  SPLIT_MIN_PANEL,
  SPLIT_PANEL_WIDTH_KEY,
  clampListPref,
  clampListWidth,
  clampSplitWidths,
  splitFrameWidth,
} from '../lib/splitLayout'

const SPLIT_MINS = { chart: SPLIT_MIN_CHART, panel: SPLIT_MIN_PANEL }

function readWidth(key: string): number | null {
  if (typeof window === 'undefined') return null
  const raw = readJson<unknown>(key)
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return null
  if (raw < 200 || raw > 8000) return null
  return Math.round(raw)
}

function viewportWidth(): number {
  if (typeof window === 'undefined') return 1440
  return window.innerWidth
}

/**
 * Full-width detail view. The narrow list and the detail panel persist.
 * Chart takes whatever width is left. `listOpen` collapses the list to 0.
 * `frameWidth` fits the split into a docked pane instead of the viewport.
 */
export function useSplitLayout(listOpen: boolean, frameWidth?: number) {
  const [viewport, setViewport] = useState(viewportWidth)
  const [listPref, setListPref] = useState(
    () => readWidth(SPLIT_LIST_WIDTH_KEY) ?? SPLIT_LIST_DEFAULT,
  )
  const [panelPref, setPanelPref] = useState(
    () => readWidth(SPLIT_PANEL_WIDTH_KEY) ?? SPLIT_DEFAULT_PANEL,
  )

  useEffect(() => {
    const onResize = () => setViewport(window.innerWidth)
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])

  useEffect(() => {
    writeJson(SPLIT_LIST_WIDTH_KEY, listPref)
  }, [listPref])

  useEffect(() => {
    writeJson(SPLIT_PANEL_WIDTH_KEY, panelPref)
  }, [panelPref])

  const total = splitFrameWidth(frameWidth, viewport)
  const list = clampListWidth(listPref, total, listOpen)
  const rest = Math.max(0, total - list)
  const split = clampSplitWidths(rest, rest - panelPref, panelPref, SPLIT_MINS)

  const resizeList = useCallback((deltaPx: number) => {
    setListPref((prev) => clampListPref(prev + deltaPx))
  }, [])

  const resizeDivider = useCallback(
    (deltaPx: number) => {
      setPanelPref((prev) => {
        const vp = splitFrameWidth(frameWidth, window.innerWidth)
        const shownList = clampListWidth(listPref, vp, listOpen)
        const totalWidth = Math.max(0, vp - shownList)
        const nextPanel = prev - deltaPx
        return clampSplitWidths(totalWidth, totalWidth - nextPanel, nextPanel, SPLIT_MINS).panel
      })
    },
    [frameWidth, listOpen, listPref],
  )

  return {
    list,
    chart: split.chart,
    panel: split.panel,
    resizeList,
    resizeDivider,
  }
}
