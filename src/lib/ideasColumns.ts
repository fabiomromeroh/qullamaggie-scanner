/**
 * Scan-results column floors. Numeric cells use 12px JetBrains Mono (0.6em,
 * measured here as 8px so a wider fallback face still fits; the face itself is
 * 7.2px) plus px-2 and a little slack. Header labels are 10px Inter, uppercase,
 * tracking-wide, plus the sort arrow. The floor is the wider of the two.
 * The table min width is the sum of the widths in use, so a narrow panel
 * scrolls instead of squeezing a price or a percent.
 */

/**
 * Horizontal cell padding (px-2) plus slack so the last glyph stays clear of
 * the 6px resize handle. 16 + 4 = 20. The old 8px of slack was more than the
 * 8px-per-char estimate needs on top of a 7.2px face.
 */
const CELL_CHROME_PX = 16 + 4

/** ▲ (~10px in 10px Inter) plus the gap-0.5 in front of the sort glyph. */
const HEADER_ARROW_PX = 13

/**
 * Advance of the uppercase header at 10px Inter medium, tracking-wide.
 * Rounded up from a font measurement. ADR%, DAY%, and COMPANY are the widest
 * per character; PRIOR RUN% and % 52W HI are the longest.
 */
const HEADER_ADVANCE_PX: Record<string, number> = {
  ticker: 38, // TICKER
  name: 53, // COMPANY
  group: 37, // GROUP
  theme: 37, // THEME
  price: 30, // PRICE
  dayPct: 31, // DAY%
  rvol: 28, // RVOL
  adr: 32, // ADR%
  ext50: 33, // EXT50
  hi52: 50, // % 52W HI
  trend: 35, // TREND
  priorRun: 67, // PRIOR RUN%
  tight: 32, // TIGHT
  m1: 14, // 1M
  m3: 16, // 3M
  dolVol: 42, // DOLVOL
  score: 35, // SCORE
  grade: 35, // GRADE
  earn: 28, // EARN
  catalyst: 53, // CATALYST
}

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

/** Header label plus the sort arrow and cell chrome. Pin keeps its own padding. */
export function headerColumnWidth(key: string): number {
  const advance = HEADER_ADVANCE_PX[key]
  if (advance == null) return 0
  return advance + HEADER_ARROW_PX + CELL_CHROME_PX
}

function fitFloor(key: string, valuePx: number): number {
  return Math.max(valuePx, headerColumnWidth(key))
}

/** Longest realistic text each numeric / short column must show without clipping. */
export const IDEAS_NUMERIC_SAMPLES = {
  price: '1,234.56',
  dayPct: '+99.9%',
  rvol: '99.99x',
  adr: '99.9%',
  ext50: '+12.3',
  hi52: '-99.9%',
  priorRun: '+999.9%',
  m1: '+999.9%',
  m3: '+999.9%',
  dolVol: '$99.9B',
  score: '★★★★★',
  grade: 'A · catalyst ?',
  earn: 'Earn 12d',
  tight: 'Tight 15/40',
} as const

export const IDEAS_COL_MIN: Record<string, number> = {
  pin: 36,
  ticker: fitFloor('ticker', monoColumnWidth('GOOGL')),
  name: headerColumnWidth('name'),
  group: headerColumnWidth('group'),
  theme: headerColumnWidth('theme'),
  price: fitFloor('price', monoColumnWidth(IDEAS_NUMERIC_SAMPLES.price)),
  dayPct: fitFloor('dayPct', monoColumnWidth(IDEAS_NUMERIC_SAMPLES.dayPct)),
  rvol: fitFloor('rvol', monoColumnWidth(IDEAS_NUMERIC_SAMPLES.rvol)),
  adr: fitFloor('adr', monoColumnWidth(IDEAS_NUMERIC_SAMPLES.adr)),
  ext50: fitFloor('ext50', monoColumnWidth(IDEAS_NUMERIC_SAMPLES.ext50)),
  hi52: fitFloor('hi52', monoColumnWidth(IDEAS_NUMERIC_SAMPLES.hi52)),
  trend: fitFloor('trend', chipRowWidth(['>200', '>50'])),
  priorRun: fitFloor('priorRun', monoColumnWidth(IDEAS_NUMERIC_SAMPLES.priorRun)),
  tight: fitFloor('tight', monoColumnWidth(IDEAS_NUMERIC_SAMPLES.tight)),
  m1: fitFloor('m1', monoColumnWidth(IDEAS_NUMERIC_SAMPLES.m1)),
  m3: fitFloor('m3', monoColumnWidth(IDEAS_NUMERIC_SAMPLES.m3)),
  dolVol: fitFloor('dolVol', monoColumnWidth(IDEAS_NUMERIC_SAMPLES.dolVol)),
  score: fitFloor('score', monoColumnWidth(IDEAS_NUMERIC_SAMPLES.score) + 24),
  grade: fitFloor('grade', monoColumnWidth(IDEAS_NUMERIC_SAMPLES.grade)),
  earn: fitFloor('earn', chipRowWidth([IDEAS_NUMERIC_SAMPLES.earn])),
  catalyst: fitFloor('catalyst', 96),
}

/**
 * Text defaults. Company stays near 104px. Group and Theme sit on the header
 * floor: 104/92/120 still hides RVOL under the sticky Earn column in a 660px
 * panel, and hides Prior run in a 1075px panel. Numeric defaults equal the floor.
 * Ticker and Catalyst keep a little room above the header.
 */
const PREFERRED_IDEAS_COLS: Record<string, number> = {
  pin: 36,
  ticker: 72,
  name: 96,
  catalyst: 120,
}

/** Defaults are at least the per-column floor. */
export const DEFAULT_IDEAS_COLS: Record<string, number> = Object.fromEntries(
  Object.keys(IDEAS_COL_MIN).map((key) => [
    key,
    Math.max(PREFERRED_IDEAS_COLS[key] ?? 0, IDEAS_COL_MIN[key] ?? 0),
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
