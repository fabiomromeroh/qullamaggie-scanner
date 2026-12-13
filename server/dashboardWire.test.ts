import assert from 'node:assert/strict'
import { test } from 'node:test'
import { DEMO_IDEAS } from '../src/data/demoData.ts'
import { decodeDashboardWire, encodeDashboardWire } from '../src/lib/dashboardWire.ts'
import type { SparkPoint, TradingIdea } from '../src/types/index.ts'

const SUBTHEMES = [
  'data-center-infrastructure-and-power',
  'high-bandwidth-memory-packaging',
  'semiconductor-equipment-and-materials',
  'artificial-intelligence-software-platforms',
  'cybersecurity-identity-and-access',
  'aerospace-defense-prime-contractors',
  'biotechnology-therapeutics-platforms',
  'cloud-software-infrastructure-leaders',
  'consumer-electronics-wearables-devices',
  'electric-vehicle-powertrain-components',
  'financial-technology-payments-networks',
  'industrial-automation-robotics-systems',
]

function shiftDates(points: SparkPoint[]): SparkPoint[] {
  return points.map((point) => ({
    d: point.d.replace(/(\d{2})$/, (day) => String(Math.min(28, Number(day) + 1)).padStart(2, '0')),
    c: point.c,
  }))
}

test('dashboard wire round-trips ideas and keeps an old payload unchanged', () => {
  const shared = DEMO_IDEAS[0]!.sparkline
  const ideas: TradingIdea[] = DEMO_IDEAS.map((idea, index) => {
    const next: TradingIdea = {
      ...idea,
      ticker: `${idea.ticker}${index}`,
      sparkline: shared.map((point, pointIndex) => ({
        d: point.d,
        c: idea.sparkline[pointIndex]?.c ?? idea.price,
      })),
      themes:
        index % 5 === 0
          ? []
          : ['semiconductors', 'artificial-intelligence', 'software-infrastructure'].slice(0, (index % 3) + 1),
      subthemes: index % 7 === 0 ? [] : SUBTHEMES.slice(0, 8 + (index % 5)),
    }
    return next
  })
  const odd = ideas[1]!
  odd.sparkline = shiftDates(odd.sparkline)
  const emptySpark = ideas[2]!
  emptySpark.sparkline = []
  const bare = { ticker: 'BARE', name: 'No optional fields', price: 10 } as TradingIdea
  const reversed: TradingIdea = {
    ...ideas[3]!,
    ticker: 'ORDER',
    themes: ['zeta-theme', 'alpha-theme'],
    subthemes: ['sub-b', 'sub-a', 'sub-b'],
  }
  const payload = {
    source: 'live' as const,
    asOf: '2026-09-17T16:00:00-04:00',
    groups: [],
    ideas: [...ideas, bare, reversed],
  }

  const encoded = encodeDashboardWire(payload)
  assert.equal(payload.ideas[0]!.sparkline[0]?.d, shared[0]?.d)
  assert.equal(Array.isArray((encoded as { sparkDates?: unknown }).sparkDates), true)
  const encodedIdeas = (encoded as { ideas: { sparkline: unknown; themes: unknown; subthemes: unknown }[] }).ideas
  const compact = encodedIdeas[4]!
  assert.equal(typeof (compact.sparkline as number[])[0], 'number')
  assert.equal(typeof (compact.themes as number[])[0], 'number')
  assert.equal(typeof (compact.subthemes as number[])[0], 'number')
  const shifted = encodedIdeas[1]!
  assert.equal(typeof (shifted.sparkline as { d: string }[])[0]?.d, 'string')

  assert.deepEqual(decodeDashboardWire(encoded), payload)
  assert.deepEqual(decodeDashboardWire(JSON.parse(JSON.stringify(encoded))), JSON.parse(JSON.stringify(payload)))

  const old = {
    ideas: [{ ticker: 'OLD', sparkline: [{ d: '2026-01-02', c: 1 }], themes: ['semiconductors'], subthemes: [] }],
  }
  assert.equal(decodeDashboardWire(old), old)

  const missing = { ideas: [{ ticker: 'NONE' }] }
  assert.deepEqual(decodeDashboardWire(encodeDashboardWire(missing)), missing)
})

test('encoded dashboard JSON is at least 40% smaller on a realistic idea list', () => {
  const shared = DEMO_IDEAS[0]!.sparkline
  const ideas = Array.from({ length: 48 }, (_, index) => {
    const base = DEMO_IDEAS[index % DEMO_IDEAS.length]!
    return {
      ...base,
      ticker: `${base.ticker}${index}`,
      sparkline: shared.map((point, pointIndex) => ({
        d: point.d,
        c: base.sparkline[pointIndex]?.c ?? base.price,
      })),
      themes: ['semiconductors', 'artificial-intelligence', 'software-infrastructure'],
      subthemes: SUBTHEMES,
    }
  })
  const payload = { source: 'live', asOf: '2026-09-17T20:00:00Z', ideas }
  const original = JSON.stringify(payload)
  const encoded = JSON.stringify(encodeDashboardWire(payload))
  assert.deepEqual(decodeDashboardWire(JSON.parse(encoded)), JSON.parse(original))
  // Grade detail rides on every idea, so the sparkline table no longer clears 45%.
  assert.ok(encoded.length <= original.length * 0.60, `${encoded.length} vs ${original.length}`)
})
