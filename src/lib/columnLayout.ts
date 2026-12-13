/**
 * Saved table layout. Unknown column ids (removed columns, typos) are dropped.
 * A sort key that is no longer a column falls back to the default sort.
 */

function clamp(n: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, Math.round(n)))
}

/** Keep numeric widths for columns that still exist. Everything else is the default. */
export function sanitizeColumnWidths(
  saved: unknown,
  defaults: Record<string, number>,
  opts: { min: number; max: number; mins?: Record<string, number> },
): Record<string, number> {
  const next = { ...defaults }
  const record = saved && typeof saved === 'object' ? (saved as Record<string, unknown>) : null
  for (const key of Object.keys(defaults)) {
    const floor = opts.mins?.[key] ?? opts.min
    const value = record ? record[key] : undefined
    if (typeof value === 'number' && Number.isFinite(value)) {
      next[key] = clamp(value, floor, opts.max)
    } else if (opts.mins?.[key] != null) {
      next[key] = clamp(next[key] ?? floor, floor, opts.max)
    }
  }
  return next
}

/**
 * Drop unknown ids from a saved order or visibility list.
 * An empty or unreadable list falls back to `defaults` so the table is never blank.
 */
export function sanitizeColumnIds(saved: unknown, defaults: readonly string[]): string[] {
  if (!Array.isArray(saved)) return [...defaults]
  const known = new Set(defaults)
  const next: string[] = []
  for (const item of saved) {
    if (typeof item !== 'string' || !known.has(item) || next.includes(item)) continue
    next.push(item)
  }
  return next.length > 0 ? next : [...defaults]
}

/** A removed or unknown sort key returns `fallback` (the table's default order). */
export function sanitizeColumnSort<T extends string>(
  saved: unknown,
  allowed: readonly T[],
  fallback: T | null,
): T | null {
  const key =
    saved && typeof saved === 'object' && 'key' in saved
      ? (saved as { key: unknown }).key
      : saved
  if (typeof key !== 'string') return fallback
  return (allowed as readonly string[]).includes(key) ? (key as T) : fallback
}

export interface LoadedColumnLayout<TSort extends string> {
  widths: Record<string, number>
  order: string[]
  sort: TSort | null
}

/**
 * Read a saved column blob.
 * The ideas table stores a flat width map under its existing key.
 * A richer `{ widths, order, visible, sort }` blob is accepted the same way:
 * unknown ids are ignored, and a removed sort key becomes the default.
 */
export function loadColumnLayout<TSort extends string>(
  saved: unknown,
  defaults: Record<string, number>,
  opts: {
    min: number
    max: number
    mins?: Record<string, number>
    sortKeys?: readonly TSort[]
    defaultSort?: TSort | null
  },
): LoadedColumnLayout<TSort> {
  const record =
    saved && typeof saved === 'object' ? (saved as Record<string, unknown>) : null
  const widthSource = record && 'widths' in record ? record.widths : saved
  const orderSource = record
    ? 'order' in record
      ? record.order
      : 'visible' in record
        ? record.visible
        : null
    : null
  const sortSource = record && 'sort' in record ? record.sort : null
  return {
    widths: sanitizeColumnWidths(widthSource, defaults, opts),
    order: sanitizeColumnIds(orderSource, Object.keys(defaults)),
    sort: sanitizeColumnSort(sortSource, opts.sortKeys ?? [], opts.defaultSort ?? null),
  }
}
