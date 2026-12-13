import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { test } from 'node:test'
import { sanitizeColumnWidths } from '../src/lib/columnLayout.ts'
import {
  chipRowWidth,
  DEFAULT_IDEAS_COLS,
  headerColumnWidth,
  IDEAS_COL_MIN,
  IDEAS_COLUMN_KEYS,
  IDEAS_NUMERIC_SAMPLES,
  ideasTableMinWidth,
  monoColumnWidth,
} from '../src/lib/ideasColumns.ts'

/** Left-to-right columns that fit in `panelPx`, with sticky Earn reserved on the right. */
function columnsFitting(panelPx: number): string[] {
  const earn = DEFAULT_IDEAS_COLS.earn!
  let used = earn
  const fit: string[] = []
  for (const key of IDEAS_COLUMN_KEYS) {
    if (key === 'earn' || key === 'catalyst') continue
    const width = DEFAULT_IDEAS_COLS[key]!
    if (used + width > panelPx) break
    used += width
    fit.push(key)
  }
  fit.push('earn')
  return fit
}

test('ideas column floors fit realistic cells and headers, and the table min-width is their sum', () => {
  for (const [key, sample] of Object.entries(IDEAS_NUMERIC_SAMPLES)) {
    assert.ok(
      IDEAS_COL_MIN[key]! >= monoColumnWidth(sample),
      `${key} ${IDEAS_COL_MIN[key]} < ${monoColumnWidth(sample)} for ${sample}`,
    )
    assert.ok(DEFAULT_IDEAS_COLS[key]! >= IDEAS_COL_MIN[key]!, key)
    // 12px JetBrains Mono is 7.2px/char. 8px/char plus 20px chrome still clears px-2.
    assert.ok(monoColumnWidth(sample) >= sample.length * 7.2 + 16, sample)
  }
  assert.equal(IDEAS_NUMERIC_SAMPLES.price, '1,234.56')
  assert.equal(IDEAS_NUMERIC_SAMPLES.dayPct, '+99.9%')
  assert.equal(IDEAS_NUMERIC_SAMPLES.rvol, '99.99x')
  assert.equal(IDEAS_NUMERIC_SAMPLES.adr, '99.9%')
  assert.equal(IDEAS_NUMERIC_SAMPLES.ext50, '+12.3')
  assert.equal(IDEAS_NUMERIC_SAMPLES.hi52, '-99.9%')
  assert.equal(IDEAS_NUMERIC_SAMPLES.priorRun, '+999.9%')
  assert.equal(IDEAS_NUMERIC_SAMPLES.m1, '+999.9%')
  assert.equal(IDEAS_NUMERIC_SAMPLES.m3, '+999.9%')
  assert.equal(IDEAS_NUMERIC_SAMPLES.dolVol, '$99.9B')

  assert.ok(IDEAS_COL_MIN.trend! >= chipRowWidth(['>200', '>50']))
  assert.ok(IDEAS_COL_MIN.earn! >= chipRowWidth(['Earn 12d']))
  assert.ok(IDEAS_COL_MIN.price! >= monoColumnWidth('1,234.56'))
  assert.ok(IDEAS_COL_MIN.priorRun! >= monoColumnWidth('+999.9%'))
  assert.ok(IDEAS_COL_MIN.priorRun! >= headerColumnWidth('priorRun'))
  assert.ok(IDEAS_COL_MIN.hi52! >= headerColumnWidth('hi52'))
  assert.ok(IDEAS_COL_MIN.ext50! >= headerColumnWidth('ext50'))
  assert.ok(IDEAS_COL_MIN.adr! >= headerColumnWidth('adr'))
  assert.ok(IDEAS_COL_MIN.dolVol! >= headerColumnWidth('dolVol'))

  // Numeric defaults are the floor (value or header, whichever is wider).
  for (const key of ['price', 'dayPct', 'rvol', 'adr', 'ext50', 'hi52', 'trend', 'priorRun', 'tight', 'm1', 'm3', 'dolVol', 'score', 'grade', 'earn'] as const) {
    assert.equal(DEFAULT_IDEAS_COLS[key], IDEAS_COL_MIN[key], key)
  }
  assert.equal(DEFAULT_IDEAS_COLS.name, 96)
  assert.equal(DEFAULT_IDEAS_COLS.group, IDEAS_COL_MIN.group)
  assert.equal(DEFAULT_IDEAS_COLS.theme, IDEAS_COL_MIN.theme)
  assert.ok(DEFAULT_IDEAS_COLS.ticker! >= headerColumnWidth('ticker'))

  const sum = Object.values(DEFAULT_IDEAS_COLS).reduce((total, width) => total + width, 0)
  assert.equal(ideasTableMinWidth(DEFAULT_IDEAS_COLS), sum)

  const wider = { ...DEFAULT_IDEAS_COLS, price: DEFAULT_IDEAS_COLS.price! + 40 }
  assert.equal(ideasTableMinWidth(wider), sum + 40)

  const squeezed = { ...DEFAULT_IDEAS_COLS, priorRun: 20, price: 10 }
  assert.equal(
    ideasTableMinWidth(squeezed),
    sum - DEFAULT_IDEAS_COLS.priorRun! - DEFAULT_IDEAS_COLS.price! + IDEAS_COL_MIN.priorRun! + IDEAS_COL_MIN.price!,
  )

  const kept = sanitizeColumnWidths(wider, DEFAULT_IDEAS_COLS, { min: 36, max: 360, mins: IDEAS_COL_MIN })
  assert.equal(kept.price, wider.price)
  const raised = sanitizeColumnWidths(squeezed, DEFAULT_IDEAS_COLS, { min: 36, max: 360, mins: IDEAS_COL_MIN })
  assert.equal(raised.price, IDEAS_COL_MIN.price)
  assert.equal(raised.priorRun, IDEAS_COL_MIN.priorRun)
  assert.equal(raised.ticker, DEFAULT_IDEAS_COLS.ticker)

  // 1440 viewport, results panel ~660px: Price, Day%, RVOL, plus sticky Earn.
  const at660 = columnsFitting(660)
  for (const key of ['pin', 'ticker', 'price', 'dayPct', 'rvol', 'earn']) {
    assert.ok(at660.includes(key), `660px missing ${key}: ${at660.join(',')}`)
  }
  // 1920 viewport, results panel ~1075px: through Prior run, plus sticky Earn.
  const at1075 = columnsFitting(1075)
  for (const key of ['price', 'dayPct', 'rvol', 'trend', 'priorRun', 'earn']) {
    assert.ok(at1075.includes(key), `1075px missing ${key}: ${at1075.join(',')}`)
  }

  const table = readFileSync(resolve(process.cwd(), 'src/components/IdeasTable.tsx'), 'utf8')
  assert.match(table, /ideasTableMinWidth\(/)
  assert.match(table, /minWidth: tableMin/)
  assert.match(table, /TrendBadges idea=\{idea\} nowrap/)
  assert.match(table, /<TrendBadges idea=\{idea\} \/>/)
  assert.match(table, /qm-ideas-col-widths/)
  assert.match(table, />\s*Prior run%\s*</)
  assert.match(table, />\s*% 52w Hi\s*</)
  assert.match(table, />\s*Ext50\s*</)
})
