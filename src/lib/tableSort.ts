import { compareNullable } from './perfWindows'

export type SortDir = 'asc' | 'desc'

export interface SortState {
  key: string
  dir: SortDir
}

export type SortKind = 'number' | 'text'

/** Click the active column to flip direction. A new numeric column starts desc; text starts asc. */
export function toggleSort(current: SortState, key: string, kind: SortKind): SortState {
  if (current.key === key) return { key, dir: current.dir === 'asc' ? 'desc' : 'asc' }
  return { key, dir: kind === 'number' ? 'desc' : 'asc' }
}

function blankText(value: string | null | undefined): boolean {
  return value == null || value.trim() === ''
}

/** Text compare. Null, undefined, and blank strings sort last in both directions. */
export function compareText(a: string | null | undefined, b: string | null | undefined, dir: SortDir): number {
  const aBlank = blankText(a)
  const bBlank = blankText(b)
  if (aBlank && bBlank) return 0
  if (aBlank) return 1
  if (bBlank) return -1
  const cmp = a!.localeCompare(b!)
  return dir === 'asc' ? cmp : -cmp
}

export interface SortColumn<T> {
  value?: (row: T) => number | null | undefined
  text?: (row: T) => string | null | undefined
}

/** Numeric `value` wins when both accessors exist. Rows without a column are copied in place. */
export function sortByColumn<T>(rows: readonly T[], col: SortColumn<T> | undefined, dir: SortDir): T[] {
  if (!col || (!col.value && !col.text)) return [...rows]
  const value = col.value
  const text = col.text
  return [...rows].sort((a, b) => {
    if (value) return compareNullable(value(a), value(b), dir)
    return compareText(text!(a), text!(b), dir)
  })
}
