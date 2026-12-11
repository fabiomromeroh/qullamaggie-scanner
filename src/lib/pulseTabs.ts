import type { EtfListId } from './etfLists'
import { subFromHash } from './modules'

/** Market Pulse sub-tabs. `group` stays the Group ETFs id so `#pulse/group` keeps working. */
export type PulseTab = 'themes' | 'groups' | EtfListId

export const PULSE_TABS: readonly { id: PulseTab; label: string }[] = [
  { id: 'themes', label: 'Themes' },
  { id: 'groups', label: 'Groups' },
  { id: 'group', label: 'Group ETFs' },
  { id: 'themeetfs', label: 'Theme ETFs' },
  { id: 'sectors', label: 'S&P Sectors' },
  { id: 'equal', label: 'Equal Weight' },
  { id: 'country', label: 'Country ETFs' },
]

/** First tab when the hash has no known sub-tab (`#pulse` or `#pulse/unknown`). */
export function pulseTabFromHash(hash: string): PulseTab {
  const sub = subFromHash(hash)
  return PULSE_TABS.find((t) => t.id === sub)?.id ?? PULSE_TABS[0]!.id
}
