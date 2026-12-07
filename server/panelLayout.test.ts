import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { test } from 'node:test'
import {
  DEFAULT_GROUPS_WIDTH,
  DEFAULT_WATCHLIST_WIDTH,
  GROUP_COLUMNS_SUM,
  GROUP_PANEL_CHROME,
  GROUPS_COL_WIDTHS_KEY,
  PANEL_HANDLE_PX,
  PANEL_MAX,
  PANEL_MIN,
  PANEL_WIDTHS_KEY,
  PANEL_WIDTHS_KEY_V1,
  clampGroupsWidth,
  loadPanelWidths,
  maxGroupsWidth,
  resolvePanelWidths,
  validWatchlistWidth,
} from '../src/lib/panelLayout.ts'
import type { KeyValueStore } from '../src/lib/persist.ts'

function memoryStore(init?: Record<string, string>): KeyValueStore {
  const data = new Map(Object.entries(init ?? {}))
  return {
    getItem: (key) => (data.has(key) ? data.get(key)! : null),
    setItem: (key, value) => {
      data.set(key, value)
    },
  }
}

test('groups default fits every default column and the max is wide enough to grow', () => {
  assert.equal(GROUP_COLUMNS_SUM, 36 + 148 + 58 + 52 * 5)
  assert.equal(GROUP_COLUMNS_SUM, 502)
  assert.equal(GROUP_PANEL_CHROME, 24)
  assert.equal(DEFAULT_GROUPS_WIDTH, 526)
  assert.equal(PANEL_MIN.groups, 240)
  assert.equal(PANEL_MAX.groups, 760)
  assert.ok(PANEL_MAX.groups > DEFAULT_GROUPS_WIDTH)
  assert.equal(PANEL_MIN.results, 360)
  assert.equal(PANEL_WIDTHS_KEY, 'qm-panel-widths-v2')
  assert.equal(PANEL_WIDTHS_KEY_V1, 'qm-panel-widths')
  assert.equal(GROUPS_COL_WIDTHS_KEY, 'qm-groups-col-widths-v2')
})

test('v2 wins and a missing v2 ignores the old groups width', () => {
  assert.deepEqual(resolvePanelWidths(null, { groups: 340, watchlist: 300 }), {
    groups: DEFAULT_GROUPS_WIDTH,
    watchlist: 300,
  })
  assert.deepEqual(resolvePanelWidths(null, { groups: 340, watchlist: 50 }), {
    groups: DEFAULT_GROUPS_WIDTH,
    watchlist: DEFAULT_WATCHLIST_WIDTH,
  })
  assert.deepEqual(resolvePanelWidths(null, { groups: 340, watchlist: 900 }), {
    groups: DEFAULT_GROUPS_WIDTH,
    watchlist: DEFAULT_WATCHLIST_WIDTH,
  })
  assert.equal(validWatchlistWidth(300.4), 300)
  assert.equal(validWatchlistWidth('300'), null)
  // An empty v2 object means v2 exists: do not fall back to the old watchlist either.
  assert.deepEqual(resolvePanelWidths({}, { groups: 340, watchlist: 300 }), {
    groups: DEFAULT_GROUPS_WIDTH,
    watchlist: DEFAULT_WATCHLIST_WIDTH,
  })
  assert.deepEqual(resolvePanelWidths({ groups: 600, watchlist: 220 }, { groups: 340, watchlist: 400 }), {
    groups: 600,
    watchlist: 220,
  })
  assert.equal(resolvePanelWidths({ groups: 9000 }, null).groups, PANEL_MAX.groups)
  assert.equal(resolvePanelWidths({ groups: 10 }, null).groups, PANEL_MIN.groups)
  assert.equal(resolvePanelWidths(null, null).groups, DEFAULT_GROUPS_WIDTH)
})

test('loadPanelWidths reads v2 and only a valid v1 watchlist', () => {
  const onlyOld = memoryStore({
    [PANEL_WIDTHS_KEY_V1]: JSON.stringify({ groups: 340, watchlist: 310 }),
  })
  assert.deepEqual(loadPanelWidths(onlyOld), {
    groups: DEFAULT_GROUPS_WIDTH,
    watchlist: 310,
  })
  const both = memoryStore({
    [PANEL_WIDTHS_KEY]: JSON.stringify({ groups: 640, watchlist: 240 }),
    [PANEL_WIDTHS_KEY_V1]: JSON.stringify({ groups: 340, watchlist: 400 }),
  })
  assert.deepEqual(loadPanelWidths(both), { groups: 640, watchlist: 240 })
  const emptyV2 = memoryStore({
    [PANEL_WIDTHS_KEY]: JSON.stringify({}),
    [PANEL_WIDTHS_KEY_V1]: JSON.stringify({ groups: 340, watchlist: 310 }),
  })
  assert.deepEqual(loadPanelWidths(emptyV2), {
    groups: DEFAULT_GROUPS_WIDTH,
    watchlist: DEFAULT_WATCHLIST_WIDTH,
  })
  assert.deepEqual(loadPanelWidths(null), {
    groups: DEFAULT_GROUPS_WIDTH,
    watchlist: DEFAULT_WATCHLIST_WIDTH,
  })
  const corrupt = memoryStore({ [PANEL_WIDTHS_KEY]: '{not json' })
  assert.equal(loadPanelWidths(corrupt).groups, DEFAULT_GROUPS_WIDTH)
})

test('clampGroupsWidth keeps the results minimum and ignores a bad viewport', () => {
  assert.equal(clampGroupsWidth(526, 1800, 280), 526)
  assert.equal(maxGroupsWidth(1024, 280), 1024 - 280 - PANEL_MIN.results - PANEL_HANDLE_PX)
  assert.equal(clampGroupsWidth(526, 1024, 280), 372)
  assert.equal(clampGroupsWidth(100, 1800, 280), PANEL_MIN.groups)
  assert.equal(clampGroupsWidth(800, 1800, 280), PANEL_MAX.groups)
  assert.equal(clampGroupsWidth(526, Number.NaN, 280), 526)
  assert.equal(clampGroupsWidth(900, 0, 280), PANEL_MAX.groups)
})

test('groups panel and column storage use the shared fit-all default', () => {
  const root = process.cwd()
  const groups = readFileSync(resolve(root, 'src/components/GroupStrength.tsx'), 'utf8')
  const hook = readFileSync(resolve(root, 'src/hooks/useResizablePanels.ts'), 'utf8')
  const scanner = readFileSync(resolve(root, 'src/modules/ScannerModule.tsx'), 'utf8')
  const css = readFileSync(resolve(root, 'src/index.css'), 'utf8')
  assert.match(groups, /GROUP_DEFAULT_COLS/)
  assert.match(groups, /GROUP_COLUMNS_SUM/)
  assert.match(groups, /GROUPS_COL_WIDTHS_KEY/)
  assert.doesNotMatch(groups, /qm-groups-col-widths['"]/)
  assert.match(hook, /loadPanelWidths/)
  assert.match(hook, /resetGroupsWidth/)
  assert.doesNotMatch(hook, /qm-panel-widths['"]/)
  assert.match(scanner, /onReset=\{resetGroupsWidth\}/)
  assert.match(css, /--panel-groups, 526px/)
})
