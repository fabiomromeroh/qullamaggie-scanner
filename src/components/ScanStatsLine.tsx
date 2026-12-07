import { getMetricDef } from '../lib/metricDefinitions'
import { formatScanStatsExtra } from '../lib/scanStatsText'
import type { DashboardData } from '../types'
import { InfoTip } from './InfoTip'

/** Counts that used to be a sentence under the filters. The icon explains each one. */
function statGlossary(): string {
  return [
    getMetricDef('scanHits'),
    getMetricDef('scanBelow200'),
    getMetricDef('scanFails'),
    getMetricDef('leadingGroupsUniverse'),
    getMetricDef('leadingThemesUniverse'),
    getMetricDef('stage15Below200'),
    getMetricDef('stage15Below50'),
    getMetricDef('scanFreshness'),
  ]
    .map((def) => `${def.label}: ${def.short}`)
    .join('\n')
}

/** Scan counts, behind an info icon. The header still shows the short figures. */
export function ScanStatsLine({ data }: { data: DashboardData }) {
  const numbers = formatScanStatsExtra(data)
  const extra = [numbers, statGlossary()].filter(Boolean).join('\n')
  if (!extra) return null
  return <InfoTip id="scanStatsGuide" extra={extra} label="Scan stats" />
}
