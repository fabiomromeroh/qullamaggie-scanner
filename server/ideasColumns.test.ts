import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { test } from 'node:test'
import { sanitizeColumnWidths } from '../src/lib/columnLayout.ts'
import {
  chipRowWidth,
  DEFAULT_IDEAS_COLS,
  IDEAS_COL_MIN,
  IDEAS_NUMERIC_SAMPLES,
  ideasTableMinWidth,
  monoColumnWidth,
} from '../src/lib/ideasColumns.ts'

test('ideas column floors fit the longest realistic cells and the table min-width is their sum', () => {
  for (const [key, sample] of Object.entries(IDEAS_NUMERIC_SAMPLES)) {
    assert.ok(
      IDEAS_COL_MIN[key]! >= monoColumnWidth(sample),
      `${key} ${IDEAS_COL_MIN[key]} < ${monoColumnWidth(sample)} for ${sample}`,
    )
    assert.ok(DEFAULT_IDEAS_COLS[key]! >= IDEAS_COL_MIN[key]!, key)
  }
  assert.ok(IDEAS_COL_MIN.trend! >= chipRowWidth(['>200', '>50']))
  assert.ok(IDEAS_COL_MIN.earn! >= chipRowWidth(['Earn 12d']))
  assert.ok(IDEAS_COL_MIN.priorRun! >= monoColumnWidth('+313.1%'))
  assert.ok(IDEAS_COL_MIN.priorRun! >= monoColumnWidth('+1,234.5%'))
  assert.ok(IDEAS_COL_MIN.price! >= monoColumnWidth('1,234.56'))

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

  const table = readFileSync(resolve(process.cwd(), 'src/components/IdeasTable.tsx'), 'utf8')
  assert.match(table, /ideasTableMinWidth\(/)
  assert.match(table, /minWidth: tableMin/)
  assert.match(table, /TrendBadges idea=\{idea\} nowrap/)
  assert.match(table, /<TrendBadges idea=\{idea\} \/>/)
  assert.match(table, /qm-ideas-col-widths/)
})
