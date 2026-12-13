/**
 * Warm the Market Pulse tape and ETF lists shortly after boot.
 * Calls the same functions the HTTP routes use, one after another, so the
 * Yahoo client keeps its existing concurrency gate. Errors are logged and
 * do not stop the later steps. The scan never awaits this.
 */
import type { EtfListId } from '../src/lib/etfLists.ts'
import { getEtfList, getTape } from './marketPulse.ts'

const BOOT_DELAY_MS = 2_000
const STEP_GAP_MS = 300

export const PULSE_WARM_LISTS: readonly EtfListId[] = ['group', 'themeetfs', 'sectors', 'equal', 'country']

export interface PulseWarmupDeps {
  lists: readonly EtfListId[]
  gapMs: number
  tape: () => Promise<unknown>
  etf: (list: EtfListId) => Promise<unknown>
  sleep: (ms: number) => Promise<void>
  log: (line: string) => void
  logError: (line: string) => void
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : 'warmup failed'
}

/** Run tape, then each ETF list. A failed step is logged and the next one still runs. */
export async function runPulseWarmup(deps: PulseWarmupDeps): Promise<void> {
  const steps: { name: string; run: () => Promise<unknown> }[] = [
    { name: 'tape', run: () => deps.tape() },
    ...deps.lists.map((list) => ({ name: list, run: () => deps.etf(list) })),
  ]
  deps.log(JSON.stringify({ pulseWarmup: 'start', steps: steps.map((step) => step.name) }))
  for (let i = 0; i < steps.length; i += 1) {
    const step = steps[i]!
    try {
      await step.run()
    } catch (err) {
      deps.logError(JSON.stringify({ pulseWarmup: 'error', step: step.name, error: errorMessage(err) }))
    }
    if (i < steps.length - 1 && deps.gapMs > 0) await deps.sleep(deps.gapMs)
  }
  deps.log(JSON.stringify({ pulseWarmup: 'done' }))
}

function productionDeps(): PulseWarmupDeps {
  return {
    lists: PULSE_WARM_LISTS,
    gapMs: STEP_GAP_MS,
    tape: () => getTape(),
    etf: (list) => getEtfList(list),
    sleep,
    log: (line) => {
      process.stdout.write(`${line}\n`)
    },
    logError: (line) => {
      process.stderr.write(`${line}\n`)
    },
  }
}

let started = false

export function startPulseWarmup(): void {
  if (started) return
  started = true
  const timer = setTimeout(() => {
    void runPulseWarmup(productionDeps()).catch((err) => {
      process.stderr.write(`${JSON.stringify({ pulseWarmup: 'error', error: errorMessage(err) })}\n`)
    })
  }, BOOT_DELAY_MS)
  timer.unref()
}
