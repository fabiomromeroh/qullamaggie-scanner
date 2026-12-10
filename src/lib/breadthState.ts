/**
 * View model for the Market Monitor table while a breadth run is in progress.
 * History rows stay. A placeholder (no numbers) is added only when today has
 * no row yet. A previous partial today row keeps its counts and is labelled stale.
 */
import { etTime, type BreadthRow } from './breadth.ts'

export interface BreadthClientJob {
  status: 'idle' | 'running' | 'error'
  done: number
  total: number
  failed: number
  calculatingToday?: boolean
  updating?: boolean
  reusedDays?: number
  computingDates?: readonly string[]
  error?: string
}

export interface BreadthClientResponse {
  result: { rows: readonly BreadthRow[] } | null
  job: BreadthClientJob
}

export interface BreadthViewRow {
  key: string
  date: string
  /** Em dashes only — `data` is null, so the cells cannot show a number. */
  placeholder: boolean
  stale: boolean
  data: BreadthRow | null
  note: string | null
}

export interface BreadthViewModel {
  /** `loading` before the first response; `building` only when there are no rows at all. */
  phase: 'loading' | 'building' | 'empty' | 'ready'
  rows: BreadthViewRow[]
  /** Newest row that has real counts. The placeholder is never used for the bars. */
  barRow: BreadthRow | null
  showBadge: boolean
  badgeText: string
  /** Tooltip, e.g. "12 completed days reused". */
  badgeTitle: string
  progressPct: number | null
}

export function breadthProgressPct(done: number, total: number): number | null {
  if (!(total > 0) || !Number.isFinite(done)) return null
  return Math.round((done / total) * 100)
}

function counts(done: number, total: number): string {
  return `${done.toLocaleString('en-US')}/${total.toLocaleString('en-US')}`
}

export function breadthBadgeText(job: BreadthClientJob): string {
  const head = job.calculatingToday ? 'Calculating today…' : 'Updating…'
  const pct = breadthProgressPct(job.done, job.total)
  if (pct == null) return head
  return `${head} ${pct}% (${counts(job.done, job.total)})`
}

/** Newest computing date that is not already a row — the session the placeholder stands in for. */
function placeholderDate(rows: readonly BreadthRow[], job: BreadthClientJob): string | null {
  // No history at all: the page stays on the blocking message, with no invented row.
  if (rows.length === 0) return null
  if (job.status !== 'running' || job.calculatingToday !== true) return null
  const dates = job.computingDates ?? []
  if (!dates.length) return null
  let today = dates[0]!
  for (const date of dates) if (date > today) today = date
  if (rows.some((row) => row.date === today)) return null
  return today
}

function rowNote(row: BreadthRow): string | null {
  if (row.partial) {
    const asOf = row.asOf ? etTime(row.asOf) : '—'
    const label = `intraday · as of ${asOf}`
    return row.stale ? `${label} · updating…` : label
  }
  return row.stale ? 'updating…' : null
}

export function breadthViewModel(data: BreadthClientResponse | null): BreadthViewModel {
  if (!data) {
    return {
      phase: 'loading',
      rows: [],
      barRow: null,
      showBadge: false,
      badgeText: '',
      badgeTitle: '',
      progressPct: null,
    }
  }
  const job = data.job
  const real = data.result?.rows ?? []
  const showBadge = job.status === 'running'
  const reused = job.reusedDays ?? 0
  const today = placeholderDate(real, job)
  const rows: BreadthViewRow[] = []
  if (today) {
    rows.push({
      key: `calculating-${today}`,
      date: today,
      placeholder: true,
      stale: false,
      data: null,
      note: `Calculating today… ${counts(job.done, job.total)}`,
    })
  }
  for (const row of real) {
    rows.push({
      key: row.date,
      date: row.date,
      placeholder: false,
      stale: row.stale === true,
      data: row,
      note: rowNote(row),
    })
  }
  const phase = real.length > 0 ? 'ready' : job.status === 'running' ? 'building' : 'empty'
  return {
    phase,
    rows,
    barRow: real[0] ?? null,
    showBadge,
    badgeText: showBadge ? breadthBadgeText(job) : '',
    badgeTitle: `${reused} completed days reused`,
    progressPct: showBadge ? breadthProgressPct(job.done, job.total) : null,
  }
}
