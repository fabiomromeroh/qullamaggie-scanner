import { metricTipAttrs } from '../lib/metricDefinitions'
import type { ScanSource } from '../lib/scanSource'

const OPTIONS: readonly { id: ScanSource; label: string }[] = [
  { id: 'groups', label: 'Groups' },
  { id: 'themes', label: 'Themes' },
]

/** Segmented Groups | Themes control. Persisted by the dashboard hook. */
export function ScanSourceControl({
  value,
  onChange,
}: {
  value: ScanSource
  onChange: (source: ScanSource) => void
}) {
  return (
    <div className="flex shrink-0 items-center gap-1" role="group" aria-label="Scan source">
      <span
        className="text-[10px] font-medium uppercase tracking-wide text-terminal-dim"
        {...metricTipAttrs('scanSource')}
      >
        Scan
      </span>
      <div className="flex rounded border border-terminal-border p-px">
        {OPTIONS.map((option) => {
          const active = option.id === value
          return (
            <button
              key={option.id}
              type="button"
              aria-pressed={active}
              onClick={() => onChange(option.id)}
              className={`min-h-8 px-1.5 text-[10px] ${
                active
                  ? 'rounded-sm bg-terminal-blue/20 font-semibold text-terminal-fg'
                  : 'text-terminal-dim hover:text-terminal-fg'
              }`}
            >
              {option.label}
            </button>
          )
        })}
      </div>
    </div>
  )
}
