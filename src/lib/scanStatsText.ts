/**
 * Plain-text extras for the scan workflow and stats info tips.
 * The numbers stay available in the tooltip; the sentences are not on screen.
 */
import { GROUP_PERIODS } from './groupPeriod'
import { formatScanFreshnessLine } from './scanFreshness'
import type { DashboardData } from '../types'

export function formatCatalystCoverage(
  meta: { checked: number; candidates: number } | null,
  unchecked: number,
  hasCatalyst: boolean,
): string {
  const parts: string[] = []
  if (meta) parts.push(`Checked ${meta.checked} of ${meta.candidates}.`)
  else parts.push('Lookup runs after the scan.')
  if (hasCatalyst && unchecked > 0) parts.push(`${unchecked} not checked yet.`)
  return parts.join(' ')
}

export function formatScanStatsExtra(data: DashboardData): string {
  const parts: string[] = []
  if (data.scanUniverseSize != null) {
    const deep = data.shortlistCount ?? data.scoredCount ?? data.scanUniverseSize
    const bits = [`Univ ${data.stage1Count ?? data.scanUniverseSize}`]
    if (data.stage15Count != null) bits.push(`SMA ${data.stage15Count}`)
    bits.push(
      `deep ${deep}`,
      `${data.scanHitCount ?? 0} hits`,
      `below200 ${data.scanBelow200Count ?? 0}`,
      `fails ${data.scanFailCount ?? 0}`,
    )
    if (data.leadingGroupsMeta) {
      const label =
        GROUP_PERIODS[data.leadingGroupsMeta.period]?.label ??
        data.leadingGroupsMeta.period.toUpperCase()
      bits.push(`top${data.leadingGroupsMeta.groups.length} ${label}`)
    }
    if (data.leadingThemesMeta) {
      const label =
        GROUP_PERIODS[data.leadingThemesMeta.period]?.label ??
        data.leadingThemesMeta.period.toUpperCase()
      bits.push(`top${data.leadingThemesMeta.themes.length} themes ${label}`)
    }
    if (data.stage15BelowSma200Count != null || data.stage15BelowSma50Count != null) {
      bits.push(
        `−200:${data.stage15BelowSma200Count ?? 0}`,
        `−50:${data.stage15BelowSma50Count ?? 0}`,
      )
    }
    parts.push(bits.join(' · '))
  }
  const fresh = formatScanFreshnessLine(data.scanFreshness)
  if (fresh) parts.push(fresh)
  return parts.join('\n')
}
