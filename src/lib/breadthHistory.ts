/**
 * Frozen breadth sessions and the merge of a new run onto cached history.
 * A completed row is not accumulated again. Today's session and any date
 * that is missing or still partial are.
 *
 * No market calendar: weekends and holidays are not special. A row is frozen
 * from its partial flag, its date, and the clock only.
 */
import { etParts } from './etTime.ts'
import { etDate, finalizeRows, markPartial, type BreadthRow, type DayCounts } from './breadth.ts'

/** 16:05 ET — the same close `markPartial` uses. */
const CLOSE_MIN = 16 * 60 + 5

export function etDateMs(ms: number): string {
  return etDate(Math.floor(ms / 1000))
}

/** True when `computedMs` is at or after 16:05 ET on `rowDate`, or on a later ET date. */
export function atOrAfterOwnClose(rowDate: string, computedMs: number): boolean {
  const parts = etParts(computedMs)
  if (parts.date > rowDate) return true
  if (parts.date < rowDate) return false
  return parts.minutes >= CLOSE_MIN
}

/**
 * A cached row is frozen when it is not partial and its date is before today's
 * ET date, or it was computed at/after 16:05 ET on its own date.
 * `generatedAtIso` is the snapshot time, used when the row has no `asOf`.
 */
export function isFrozenRow(
  row: { date: string; partial?: boolean; asOf?: string },
  nowMs: number,
  generatedAtIso?: string | null,
): boolean {
  if (row.partial) return false
  const today = etDateMs(nowMs)
  if (row.date < today) return true
  if (row.date > today) return false
  const stamp = row.asOf ?? generatedAtIso ?? null
  if (!stamp) return false
  const ms = Date.parse(stamp)
  if (!Number.isFinite(ms)) return false
  return atOrAfterOwnClose(row.date, ms)
}

export interface BreadthReusePlan {
  frozen: BreadthRow[]
  skip: ReadonlySet<string>
  reusedDays: number
  calculatingToday: boolean
  computingDates: string[]
  today: string
}

/** Which cached rows a run will reuse, and which dates it still has to compute. */
export function planBreadthReuse(
  rows: readonly BreadthRow[] | null | undefined,
  nowMs: number,
  generatedAt?: string | null,
  full = false,
): BreadthReusePlan {
  const today = etDateMs(nowMs)
  const list = rows ?? []
  if (full) {
    const computingDates = [...new Set([...list.map((r) => r.date), today])].sort()
    return {
      frozen: [],
      skip: new Set<string>(),
      reusedDays: 0,
      calculatingToday: true,
      computingDates,
      today,
    }
  }
  const frozen = list.filter((r) => isFrozenRow(r, nowMs, generatedAt))
  const skip = new Set(frozen.map((r) => r.date))
  const computing = new Set<string>()
  for (const row of list) if (!skip.has(row.date)) computing.add(row.date)
  if (!skip.has(today)) computing.add(today)
  const computingDates = [...computing].sort()
  return {
    frozen,
    skip,
    reusedDays: frozen.length,
    calculatingToday: computing.has(today),
    computingDates,
    today,
  }
}

/** Copy the count fields. Ratio / partial / stale flags are left off so finalize can rebuild them. */
export function cloneDayCounts(row: DayCounts): DayCounts {
  return {
    date: row.date,
    universe: row.universe,
    listed: row.listed,
    up4: row.up4,
    down4: row.down4,
    up4Price: row.up4Price,
    down4Price: row.down4Price,
    up25q: row.up25q,
    down25q: row.down25q,
    up25m: row.up25m,
    down25m: row.down25m,
    up50m: row.up50m,
    down50m: row.down50m,
    up13x34: row.up13x34,
    down13x34: row.down13x34,
    atrExt10: row.atrExt10,
    above50: row.above50,
    base50: row.base50,
    above200: row.above200,
    base200: row.base200,
    advancing: row.advancing,
    declining: row.declining,
    newHighs: row.newHighs,
    newLows: row.newLows,
    baseHighLow: row.baseHighLow,
  }
}

/**
 * Keep a frozen row object unchanged when no newly computed date sits in its
 * trailing 10 sessions. Ratios look backward only, so a newer today does not
 * disturb them. A filled gap does, and those rows take the recomputed ratios.
 */
function restoreFrozen(rows: BreadthRow[], frozen: readonly BreadthRow[]): BreadthRow[] {
  if (!frozen.length) return rows
  const byDate = new Map(frozen.map((row) => [row.date, row]))
  const frozenDates = new Set(byDate.keys())
  const asc = [...rows].sort((a, b) => a.date.localeCompare(b.date))
  const index = new Map(asc.map((row, i) => [row.date, i]))
  return rows.map((row) => {
    const prev = byDate.get(row.date)
    if (!prev) return row
    const i = index.get(row.date) ?? 0
    for (let j = Math.max(0, i - 9); j < i; j++) {
      if (!frozenDates.has(asc[j]!.date)) return row
    }
    return prev
  })
}

/**
 * Drop fresh dates below half the max fresh universe, fold frozen counts back
 * in, recompute ratio5/ratio10, and keep the newest `keep` rows.
 * Frozen rows whose lookback did not gain a date come back as the same objects.
 */
export function mergeBreadthHistory(
  fresh: ReadonlyMap<string, DayCounts>,
  frozen: readonly BreadthRow[],
  keep: number,
  nowMs: number,
): BreadthRow[] {
  const acc = new Map<string, DayCounts>()
  let maxU = 0
  for (const [date, row] of fresh) {
    acc.set(date, row)
    if (row.universe > maxU) maxU = row.universe
  }
  const minU = Math.ceil(maxU * 0.5)
  if (minU > 0) {
    for (const [date, row] of [...acc]) {
      if (row.universe < minU) acc.delete(date)
    }
  }
  for (const row of frozen) acc.set(row.date, cloneDayCounts(row))
  const finalized = finalizeRows(acc, keep, 0)
  return markPartial(restoreFrozen(finalized, frozen), nowMs)
}
