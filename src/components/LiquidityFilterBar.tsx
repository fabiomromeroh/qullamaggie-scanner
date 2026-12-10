import { useLiquidityFilters } from '../lib/liquidityFilters'
import { InfoTip } from './InfoTip'
import type { MetricId } from '../lib/metricDefinitions'

const CHIP = 'qm-liq-chip flex items-center rounded border'
const CHIP_LABEL =
  'qm-liq-chip-label flex min-h-8 min-w-0 flex-1 items-center gap-1.5 self-stretch py-1.5 pl-2.5 pr-1 text-[10px]'

function chipTone(on: boolean): string {
  if (!on) return 'border-terminal-border bg-terminal-bg text-terminal-dim'
  return 'border-terminal-green/40 bg-terminal-green/15 text-terminal-green'
}

function LiquidityChip({
  checked,
  onChange,
  label,
  tip,
}: {
  checked: boolean
  onChange: (checked: boolean) => void
  label: string
  tip: MetricId
}) {
  return (
    <span className={`${CHIP} ${chipTone(checked)}`}>
      <label className={CHIP_LABEL}>
        <input
          type="checkbox"
          checked={checked}
          onChange={(e) => onChange(e.target.checked)}
          className="qm-filter-check accent-terminal-green"
        />
        <span className="whitespace-nowrap">{label}</span>
      </label>
      <InfoTip id={tip} />
    </span>
  )
}

/** Always-visible Price / avg-vol / $vol chips. Shared localStorage state. */
export function LiquidityFilterBar({ className = '' }: { className?: string }) {
  const { filters, setFilters } = useLiquidityFilters()
  return (
    <div
      className={`flex flex-wrap items-center gap-1 ${className}`}
      data-liquidity-filters
    >
      <span className="qm-liquidity-title mr-1 inline-flex items-center gap-1 text-[10px] uppercase tracking-wide text-terminal-dim">
        Liquidity
        <InfoTip id="liquidityGuide" />
      </span>
      <LiquidityChip
        checked={filters.priceGt5}
        onChange={(priceGt5) => setFilters({ ...filters, priceGt5 })}
        label="Price > $5"
        tip="filterPriceGt5"
      />
      <LiquidityChip
        checked={filters.avgVol100k}
        onChange={(avgVol100k) => setFilters({ ...filters, avgVol100k })}
        label="Avg vol > 100K"
        tip="filterAvgVol100k"
      />
      <LiquidityChip
        checked={filters.dollarVol20m}
        onChange={(dollarVol20m) => setFilters({ ...filters, dollarVol20m })}
        label="$Vol > $20M"
        tip="filterDollarVol20m"
      />
    </div>
  )
}
