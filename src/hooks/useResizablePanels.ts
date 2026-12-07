import { useCallback, useEffect, useState } from 'react'
import {
  DEFAULT_GROUPS_WIDTH,
  PANEL_MAX,
  PANEL_MIN,
  PANEL_WIDTHS_KEY,
  clampGroupsWidth,
  loadPanelWidths,
  type PanelWidths,
} from '../lib/panelLayout'
import { writeJson } from '../lib/persist'

function viewportWidth(): number {
  if (typeof window === 'undefined') return 0
  return window.innerWidth
}

/**
 * Groups and watchlist widths. The groups preference is stored under
 * `qm-panel-widths-v2`. The old key is not used for groups. The rendered
 * groups width still leaves the results column its minimum.
 */
export function useResizablePanels() {
  const [pref, setPref] = useState<PanelWidths>(() => {
    try {
      if (typeof localStorage === 'undefined') return loadPanelWidths(null)
      return loadPanelWidths(localStorage)
    } catch {
      return loadPanelWidths(null)
    }
  })
  const [viewport, setViewport] = useState(viewportWidth)

  useEffect(() => {
    const onResize = () => setViewport(window.innerWidth)
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])

  useEffect(() => {
    writeJson(PANEL_WIDTHS_KEY, pref)
  }, [pref])

  const resizeGroups = useCallback((deltaPx: number) => {
    setPref((w) => {
      const cap =
        typeof window === 'undefined'
          ? PANEL_MAX.groups
          : Math.min(PANEL_MAX.groups, clampGroupsWidth(PANEL_MAX.groups, window.innerWidth, w.watchlist))
      if (deltaPx > 0 && w.groups >= cap) return w
      const base = Math.min(w.groups, cap)
      const next = Math.min(PANEL_MAX.groups, Math.max(PANEL_MIN.groups, Math.round(base + deltaPx)))
      return { ...w, groups: next }
    })
  }, [])

  const resetGroupsWidth = useCallback(() => {
    setPref((w) => ({ ...w, groups: DEFAULT_GROUPS_WIDTH }))
  }, [])

  const resizeWatchlist = useCallback((deltaPx: number) => {
    setPref((w) => ({
      ...w,
      watchlist: Math.min(
        PANEL_MAX.watchlist,
        Math.max(PANEL_MIN.watchlist, Math.round(w.watchlist + deltaPx)),
      ),
    }))
  }, [])

  const widths: PanelWidths = {
    groups: clampGroupsWidth(pref.groups, viewport, pref.watchlist),
    watchlist: pref.watchlist,
  }

  return { widths, resizeGroups, resizeWatchlist, resetGroupsWidth }
}
