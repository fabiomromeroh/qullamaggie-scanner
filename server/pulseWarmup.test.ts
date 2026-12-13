import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { PULSE_WARM_LISTS, runPulseWarmup } from './pulseWarmup.ts'

test('pulse warmup calls tape then every ETF list, and a failed step does not stop the rest', async () => {
  const calls: string[] = []
  const logs: string[] = []
  const errors: string[] = []
  await runPulseWarmup({
    lists: PULSE_WARM_LISTS,
    gapMs: 5,
    tape: async () => {
      calls.push('tape')
    },
    etf: async (list) => {
      calls.push(list)
      if (list === 'sectors') throw new Error('sectors down')
    },
    sleep: async () => {
      calls.push('sleep')
    },
    log: (line) => {
      logs.push(line)
    },
    logError: (line) => {
      errors.push(line)
    },
  })
  assert.deepEqual(
    calls.filter((call) => call !== 'sleep'),
    ['tape', 'group', 'themeetfs', 'sectors', 'equal', 'country'],
  )
  assert.equal(calls.filter((call) => call === 'sleep').length, 5)
  assert.equal(calls[0], 'tape')
  assert.ok(calls.indexOf('sleep') < calls.indexOf('group'))
  assert.equal(errors.length, 1)
  assert.match(errors[0] ?? '', /sectors/)
  assert.match(errors[0] ?? '', /sectors down/)
  assert.ok(logs.some((line) => line.includes('"pulseWarmup":"done"')))
  assert.deepEqual(PULSE_WARM_LISTS, ['group', 'themeetfs', 'sectors', 'equal', 'country'])
})

test('the production server starts the pulse warmup after listen', () => {
  const prod = readFileSync('server/prod.ts', 'utf8')
  assert.match(prod, /startPulseWarmup\(\)/)
  const warmup = readFileSync('server/pulseWarmup.ts', 'utf8')
  assert.match(warmup, /getTape/)
  assert.match(warmup, /getEtfList/)
  assert.match(warmup, /timer\.unref\(\)/)
})
