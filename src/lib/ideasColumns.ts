/**
 * Scan-results column floors. Numeric cells use 12px JetBrains Mono (0.6em,
 * measured here as 8px so a wider fallback face still fits) plus px-2 and slack.
 * The table min width is the sum of these widths, so a narrow panel scrolls
 * instead of squeezing a price or a percent.
 */

/** Horizontal cell padding (px-2) plus a few pixels so the last glyph is clear of the resize handle. */
const CELL_CHROME_PX = 16 + 8

/** Width of a 12px monospace sample, including cell chrome. */
export function monoColumnWidth(sample: string): number {
  return Math.ceil(sample.length * 8 + CELL_CHROME_PX)
}

/** One line of 10px chips (px-1.5, 1px border, 4px gap) plus cell chrome. */
export function chipRowWidth(labels: readonly string[]): number {
  const chips = labels.reduce((sum, label) => sum + Math.ceil(label.length * 7 + 14), 0)
  const gaps = Math.max(0, labels.length - 1) * 4
  return chips + gaps + CELL_CHROME_PX
}

/** Longest realistic text each numeric / short column must show without clipping. */
export const IDEAS_NUMERIC_SAMPLES = {
  price: '1,234.56',
  dayPct: '+1,234.5%',
  rvol: '999.99x',
  adr: '100.0%',
  ext50: '+123.4',
  hi52: '+1,234.5%',
  priorRun: '+313.1%',
  m1: '+1,234.5%',
  m3: '+1,234.5%',
  dolVol: '$999.9B',
  score: '★★★★★',
  earn: 'Earn 12d',
  tight: 'Tight 15/40',
} as const

export const IDEAS_COL_MIN: Record<string, number> = {
  pin: 36,
  ticker: monoColumnWidth('GOOGL'),
  name: 96,
  group: 88,
  theme: 112,
  price: monoColumnWidth(IDEAS_NUMERIC_SAMPLES.price),
  dayPct: monoColumnWidth(IDEAS_NUMERIC_SAMPLES.dayPct),
  rvol: monoColumnWidth(IDEAS_NUMERIC_SAMPLES.rvol),
  adr: monoColumnWidth(IDEAS_NUMERIC_SAMPLES.adr),
  ext50: monoColumnWidth(IDEAS_NUMERIC_SAMPLES.ext50),
  hi52: monoColumnWidth(IDEAS_NUMERIC_SAMPLES.hi52),
  trend: chipRowWidth(['>200', '>50']),
  priorRun: Math.max(
    monoColumnWidth(IDEAS_NUMERIC_SAMPLES.priorRun),
    monoColumnWidth('+1,234.5%'),
  ),
  tight: monoColumnWidth(IDEAS_NUMERIC_SAMPLES.tight),
  m1: monoColumnWidth(IDEAS_NUMERIC_SAMPLES.m1),
  m3: monoColumnWidth(IDEAS_NUMERIC_SAMPLES.m3),
  dolVol: monoColumnWidth(IDEAS_NUMERIC_SAMPLES.dolVol),
  score: monoColumnWidth(IDEAS_NUMERIC_SAMPLES.score) + 24,
  earn: chipRowWidth([IDEAS_NUMERIC_SAMPLES.earn]),
  catalyst: 96,
}

const BASE_IDEAS_COLS: Record<string, number> = {
  pin: 36,
  ticker: 72,
  name: 120,
  group: 100,
  theme: 172,
  price: 64,
  dayPct: 56,
  rvol: 88,
  adr: 52,
  ext50: 52,
  hi52: 64,
  trend: 88,
  priorRun: 72,
  tight: 96,
  m1: 48,
  m3: 48,
  dolVol: 64,
  score: 64,
  earn: 64,
  catalyst: 120,
}

/** Defaults are at least the per-column floor. Wider historical defaults stay. */
export const DEFAULT_IDEAS_COLS: Record<string, number> = Object.fromEntries(
  Object.keys(BASE_IDEAS_COLS).map((key) => [
    key,
    Math.max(BASE_IDEAS_COLS[key] ?? 0, IDEAS_COL_MIN[key] ?? 0),
  ]),
)

export const IDEAS_COLUMN_KEYS = Object.keys(DEFAULT_IDEAS_COLS)

/** Sum of the column widths actually used. Floors keep a resized column from clipping. */
export function ideasTableMinWidth(widths: Record<string, number>): number {
  let sum = 0
  for (const key of IDEAS_COLUMN_KEYS) {
    const value = widths[key]
    const floor = IDEAS_COL_MIN[key] ?? 0
    const width = typeof value === 'number' && Number.isFinite(value) ? value : (DEFAULT_IDEAS_COLS[key] ?? floor)
    sum += Math.max(width, floor)
  }
  return sum
}
