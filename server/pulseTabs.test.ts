import assert from 'node:assert/strict'
import { test } from 'node:test'
import { PULSE_TABS, pulseTabFromHash } from '../src/lib/pulseTabs.ts'
import { subFromHash } from '../src/lib/modules.ts'

test('Market Pulse tab order, labels, and hash mapping', () => {
  assert.deepEqual(
    PULSE_TABS.map((t) => t.id),
    ['themes', 'groups', 'group', 'themeetfs', 'sectors', 'equal', 'country'],
  )
  assert.deepEqual(
    PULSE_TABS.map((t) => t.label),
    ['Themes', 'Groups', 'Group ETFs', 'Theme ETFs', 'S&P Sectors', 'Equal Weight', 'Country ETFs'],
  )
  assert.equal(PULSE_TABS.some((t) => t.label === 'Theme Tracker'), false)

  assert.equal(pulseTabFromHash('#pulse/themes'), 'themes')
  assert.equal(pulseTabFromHash('#pulse/groups'), 'groups')
  assert.equal(pulseTabFromHash('#pulse/group'), 'group')
  assert.equal(pulseTabFromHash('#pulse/themeetfs'), 'themeetfs')
  assert.equal(pulseTabFromHash('#pulse/sectors'), 'sectors')
  assert.equal(pulseTabFromHash('#pulse/equal'), 'equal')
  assert.equal(pulseTabFromHash('#pulse/country'), 'country')
  assert.equal(pulseTabFromHash('#PULSE/GROUP'), 'group')
  assert.equal(pulseTabFromHash('#pulse/THEMEETFS'), 'themeetfs')
  assert.equal(subFromHash('#pulse'), null)
  assert.equal(pulseTabFromHash('#pulse'), 'themes')
  assert.equal(pulseTabFromHash(''), 'themes')
  assert.equal(pulseTabFromHash('#pulse/nope'), 'themes')
})
