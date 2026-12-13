/**
 * Wire format for GET /api/market/dashboard only.
 * Sparklines share one date list. Theme and sub-theme slugs share one table.
 * decode(encode(x)) restores the original idea fields. An old payload, with no
 * table fields, is returned unchanged.
 *
 * Null fields are left in place. Dropping them would be smaller, but only if
 * the decoder put every null back, and missing vs null is already meaningful
 * on catalyst fields. That savings is not taken here.
 */

interface SparkPointLike {
  d: string
  c: number
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function isPlainSpark(value: unknown): value is SparkPointLike {
  if (!isRecord(value)) return false
  const keys = Object.keys(value)
  if (keys.length !== 2 || !keys.includes('d') || !keys.includes('c')) return false
  return typeof value.d === 'string' && typeof value.c === 'number' && Number.isFinite(value.c)
}

/** A clean sparkline, an empty list, or null when the value must be left as-is. */
function readSpark(value: unknown): SparkPointLike[] | null {
  if (!Array.isArray(value)) return null
  if (value.length === 0) return []
  if (!value.every(isPlainSpark)) return null
  return value
}

function sameDates(points: readonly SparkPointLike[], dates: readonly string[]): boolean {
  if (points.length !== dates.length) return false
  for (let i = 0; i < points.length; i++) {
    if (points[i]?.d !== dates[i]) return false
  }
  return true
}

function isStringList(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string')
}

function intern(table: string[], index: Map<string, number>, slug: string): number {
  const found = index.get(slug)
  if (found != null) return found
  const at = table.length
  table.push(slug)
  index.set(slug, at)
  return at
}

function mostCommonDates(sparks: readonly (SparkPointLike[] | null)[]): string[] | null {
  const counts = new Map<string, { dates: string[]; count: number }>()
  for (const spark of sparks) {
    if (!spark || spark.length === 0) continue
    const key = spark.map((point) => point.d).join('\0')
    const hit = counts.get(key)
    if (hit) hit.count += 1
    else counts.set(key, { dates: spark.map((point) => point.d), count: 1 })
  }
  let best: { dates: string[]; count: number } | null = null
  for (const entry of counts.values()) {
    if (!best || entry.count > best.count) best = entry
  }
  return best && best.dates.length > 0 ? best.dates : null
}

function encodeIdea(
  idea: unknown,
  spark: SparkPointLike[] | null,
  sparkDates: string[] | null,
  themeTable: string[],
  themeIndex: Map<string, number>,
  subTable: string[],
  subIndex: Map<string, number>,
): unknown {
  if (!isRecord(idea)) return idea
  const copy: Record<string, unknown> = { ...idea }
  if (spark) {
    if (spark.length === 0) copy.sparkline = []
    else if (sparkDates && sameDates(spark, sparkDates)) copy.sparkline = spark.map((point) => point.c)
    else copy.sparkline = spark.map((point) => ({ d: point.d, c: point.c }))
  }
  if (isStringList(idea.themes)) {
    copy.themes = idea.themes.map((slug) => intern(themeTable, themeIndex, slug))
  }
  if (isStringList(idea.subthemes)) {
    copy.subthemes = idea.subthemes.map((slug) => intern(subTable, subIndex, slug))
  }
  return copy
}

/** Compact sparkline dates and theme slug tables. Does not mutate `payload`. */
export function encodeDashboardWire<T>(payload: T): T {
  if (!isRecord(payload) || !Array.isArray(payload.ideas)) return payload
  const sparks = payload.ideas.map((idea) => (isRecord(idea) ? readSpark(idea.sparkline) : null))
  const sparkDates = mostCommonDates(sparks)
  const themeTable: string[] = []
  const themeIndex = new Map<string, number>()
  const subTable: string[] = []
  const subIndex = new Map<string, number>()
  const ideas = payload.ideas.map((idea, i) =>
    encodeIdea(idea, sparks[i] ?? null, sparkDates, themeTable, themeIndex, subTable, subIndex),
  )
  const next: Record<string, unknown> = { ...payload, ideas }
  if (sparkDates) next.sparkDates = sparkDates
  if (themeTable.length > 0) next.themeSlugs = themeTable
  if (subTable.length > 0) next.subthemeSlugs = subTable
  return next as T
}

function isIndexList(value: unknown, table: unknown): value is number[] {
  if (!Array.isArray(value) || !Array.isArray(table)) return false
  return value.every(
    (item) =>
      Number.isInteger(item) &&
      (item as number) >= 0 &&
      (item as number) < table.length &&
      typeof table[item as number] === 'string',
  )
}

function decodeSlugs(value: unknown, table: unknown): unknown {
  if (!Array.isArray(value)) return value
  if (value.length === 0) return []
  if (typeof value[0] === 'string') return value
  if (!isIndexList(value, table)) return value
  const slugs = table as string[]
  return value.map((item) => slugs[item] as string)
}

function decodeSpark(value: unknown, dates: unknown): unknown {
  if (!Array.isArray(value)) return value
  if (value.length === 0) return []
  if (typeof value[0] === 'object') return value
  if (
    Array.isArray(dates) &&
    dates.length === value.length &&
    dates.every((day) => typeof day === 'string') &&
    value.every((close) => typeof close === 'number' && Number.isFinite(close))
  ) {
    const days = dates as string[]
    return value.map((close, i) => ({ d: days[i], c: close }))
  }
  return value
}

function needsDecode(record: Record<string, unknown>): boolean {
  if (
    Array.isArray(record.sparkDates) ||
    Array.isArray(record.themeSlugs) ||
    Array.isArray(record.subthemeSlugs)
  ) {
    return true
  }
  if (!Array.isArray(record.ideas)) return false
  return record.ideas.some((idea) => {
    if (!isRecord(idea)) return false
    const spark = idea.sparkline
    if (Array.isArray(spark) && spark.length > 0 && typeof spark[0] === 'number') return true
    const themes = idea.themes
    if (Array.isArray(themes) && themes.length > 0 && typeof themes[0] === 'number') return true
    const subthemes = idea.subthemes
    if (Array.isArray(subthemes) && subthemes.length > 0 && typeof subthemes[0] === 'number') return true
    return false
  })
}

function decodeIdea(idea: unknown, sparkDates: unknown, themeSlugs: unknown, subthemeSlugs: unknown): unknown {
  if (!isRecord(idea)) return idea
  const copy: Record<string, unknown> = { ...idea }
  if ('sparkline' in idea) copy.sparkline = decodeSpark(idea.sparkline, sparkDates)
  if ('themes' in idea) copy.themes = decodeSlugs(idea.themes, themeSlugs)
  if ('subthemes' in idea) copy.subthemes = decodeSlugs(idea.subthemes, subthemeSlugs)
  return copy
}

/**
 * Restore DashboardData / TradingIdea fields.
 * A payload with no compact tables is returned as-is.
 */
export function decodeDashboardWire<T>(payload: T): T {
  if (!isRecord(payload) || !Array.isArray(payload.ideas) || !needsDecode(payload)) return payload
  const ideas = payload.ideas.map((idea) =>
    decodeIdea(idea, payload.sparkDates, payload.themeSlugs, payload.subthemeSlugs),
  )
  const next: Record<string, unknown> = {}
  for (const key of Object.keys(payload)) {
    if (key === 'sparkDates' || key === 'themeSlugs' || key === 'subthemeSlugs' || key === 'ideas') continue
    next[key] = payload[key]
  }
  next.ideas = ideas
  return next as T
}
