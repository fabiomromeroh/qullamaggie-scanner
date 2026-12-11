import assert from 'node:assert/strict'
import { test } from 'node:test'
import { compareText, sortByColumn, toggleSort } from '../src/lib/tableSort.ts'

test('toggleSort flips the active column and starts text asc, numbers desc', () => {
  assert.deepEqual(toggleSort({ key: 'm3', dir: 'desc' }, 'm3', 'number'), { key: 'm3', dir: 'asc' })
  assert.deepEqual(toggleSort({ key: 'm3', dir: 'asc' }, 'm3', 'number'), { key: 'm3', dir: 'desc' })
  assert.deepEqual(toggleSort({ key: 'name', dir: 'asc' }, 'name', 'text'), { key: 'name', dir: 'desc' })
  assert.deepEqual(toggleSort({ key: 'm3', dir: 'desc' }, 'name', 'text'), { key: 'name', dir: 'asc' })
  assert.deepEqual(toggleSort({ key: 'name', dir: 'desc' }, 'm3', 'number'), { key: 'm3', dir: 'desc' })
  assert.deepEqual(toggleSort({ key: 'name', dir: 'asc' }, 'day', 'number'), { key: 'day', dir: 'desc' })
})

test('sortByColumn keeps nulls and blanks last and sorts text both ways', () => {
  const rows = [
    { name: 'B', n: 1 },
    { name: 'A', n: null as number | null },
    { name: '', n: 3 },
    { name: 'C', n: -2 },
    { name: null as string | null, n: Number.NaN },
  ]
  assert.deepEqual(
    sortByColumn(rows, { value: (r) => r.n }, 'desc').map((r) => r.n),
    [3, 1, -2, null, Number.NaN],
  )
  assert.deepEqual(
    sortByColumn(rows, { value: (r) => r.n }, 'asc').map((r) => r.name),
    ['C', 'B', '', 'A', null],
  )
  assert.deepEqual(
    sortByColumn(rows, { text: (r) => r.name }, 'asc').map((r) => r.name),
    ['A', 'B', 'C', '', null],
  )
  assert.deepEqual(
    sortByColumn(rows, { text: (r) => r.name }, 'desc').map((r) => r.name),
    ['C', 'B', 'A', '', null],
  )
  assert.equal(compareText(null, null, 'asc'), 0)
  assert.equal(compareText('  ', 'x', 'desc'), 1)
  assert.equal(compareText('x', '', 'asc'), -1)
})
