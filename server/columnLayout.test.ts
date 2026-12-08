import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { test } from 'node:test'
import {
  loadColumnLayout,
  sanitizeColumnIds,
  sanitizeColumnSort,
  sanitizeColumnWidths,
} from '../src/lib/columnLayout.ts'

const defaults = { pin: 36, ticker: 72, price: 64, rvol: 88 }
const bounds = { min: 36, max: 420 }

test('saved column layout drops removed ids and falls back the sort', () => {
  const removedWidth = 'pm' + 'Vol'
  const removedGap = 'gap'
  const saved = {
    pin: 40,
    ticker: 9999,
    price: 'wide',
    [removedWidth]: 80,
    [removedGap]: 92,
    junk: 10,
  }

  const widths = sanitizeColumnWidths(saved, defaults, bounds)
  assert.equal(widths.pin, 40)
  assert.equal(widths.ticker, 420)
  assert.equal(widths.price, defaults.price)
  assert.equal(widths.rvol, defaults.rvol)
  assert.equal(Object.keys(widths).length, Object.keys(defaults).length)
  assert.equal(Object.prototype.hasOwnProperty.call(widths, removedWidth), false)
  assert.equal(Object.prototype.hasOwnProperty.call(widths, removedGap), false)
  assert.equal(Object.prototype.hasOwnProperty.call(widths, 'junk'), false)

  assert.equal(sanitizeColumnSort(removedWidth, [], null), null)
  assert.equal(sanitizeColumnSort(removedGap, [], null), null)
  assert.equal(sanitizeColumnSort('rvol', ['rvol'], null), 'rvol')
  assert.equal(sanitizeColumnSort(12, ['rvol'], null), null)
  assert.equal(sanitizeColumnSort({ key: removedGap }, ['rvol'], null), null)
  assert.equal(sanitizeColumnSort({ key: 'rvol' }, ['rvol'], null), 'rvol')

  assert.deepEqual(
    sanitizeColumnIds(['ticker', removedWidth, 'ticker', 'nope', removedGap], ['pin', 'ticker', 'price']),
    ['ticker'],
  )
  assert.deepEqual(sanitizeColumnIds([removedWidth, removedGap], ['pin', 'ticker']), ['pin', 'ticker'])
  assert.deepEqual(sanitizeColumnIds('nope', ['pin']), ['pin'])

  const loaded = loadColumnLayout(
    {
      widths: saved,
      order: ['price', removedGap, 'ticker'],
      visible: [removedWidth],
      sort: { key: removedGap },
    },
    defaults,
    { ...bounds, sortKeys: ['rvol'], defaultSort: null },
  )
  assert.deepEqual(loaded.order, ['price', 'ticker'])
  assert.equal(loaded.sort, null)
  assert.equal(loaded.widths.ticker, 420)
  assert.equal(Object.keys(loaded.widths).length, Object.keys(defaults).length)

  const flat = loadColumnLayout(saved, defaults, { ...bounds, sortKeys: ['rvol'], defaultSort: null })
  assert.equal(flat.widths.pin, 40)
  assert.equal(flat.sort, null)
  assert.deepEqual(flat.order, Object.keys(defaults))

  const table = readFileSync(resolve(process.cwd(), 'src/components/IdeasTable.tsx'), 'utf8')
  assert.equal(table.includes('colKey="' + removedWidth + '"'), false)
  assert.equal(table.includes('colKey="' + removedGap + '"'), false)
  assert.equal(table.includes('qm-ideas-col-widths'), true)
})
