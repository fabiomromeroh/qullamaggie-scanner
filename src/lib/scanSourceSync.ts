/**
 * Keeps the SCAN [Groups | Themes] toggle and the SCAN RESULTS table on the same source.
 *
 * Invariant: when no scan is running and no switch is pending, the toggle shows the
 * source of the rows on screen. The only time they may differ is while a scan for the
 * toggled source is running (the banner and the dimmed "Previous results" label say so).
 *
 * The server owns the rows. After a deploy or restart it boots on Groups, while this
 * browser may have stored Themes. The first time results settle with a different source
 * the client restores the stored choice (served from a warm slot, or a real scan with a
 * banner). If the rows still do not match afterwards (failed or dropped switch), the
 * toggle reverts to what is on screen.
 */
import type { ScanSource } from './scanSource'
import type { DisplayedScanSource } from './scanResultsLabel'

export type ScanSourceSyncAction =
  | { kind: 'none' }
  /** First settled load: bring the rows to the stored choice. */
  | { kind: 'restore'; source: ScanSource }
  /** The switch did not land: show the truth instead of a wrong toggle. */
  | { kind: 'revert'; source: ScanSource }

export interface ScanSourceSyncInput {
  /** Toggle value. */
  selected: ScanSource
  /** Source of the rows on screen. Null when unknown (no rows, emergency list). */
  displayed: DisplayedScanSource | null
  scanning: boolean
  loading: boolean
  /** A source switch is waiting on its debounce timer. */
  switchPending: boolean
  /** The one-time restore was already attempted in this page session. */
  restoreTried: boolean
}

export function displayedToScanSource(displayed: DisplayedScanSource | null): ScanSource | null {
  if (displayed === 'Themes') return 'themes'
  if (displayed === 'Groups') return 'groups'
  return null
}

export function reconcileScanSource(input: ScanSourceSyncInput): ScanSourceSyncAction {
  const shown = displayedToScanSource(input.displayed)
  if (!shown) return { kind: 'none' }
  if (input.scanning || input.loading || input.switchPending) return { kind: 'none' }
  if (shown === input.selected) return { kind: 'none' }
  if (!input.restoreTried) return { kind: 'restore', source: input.selected }
  return { kind: 'revert', source: shown }
}

export function sourceMismatchNotice(selected: ScanSource, shown: ScanSource): string {
  const name = (s: ScanSource) => (s === 'themes' ? 'Themes' : 'Groups')
  return `Could not switch to ${name(selected)}. Showing ${name(shown)} results.`
}
