import { useJson } from '../hooks/useJson'
import { useThemeCatalog } from '../lib/themeCatalog'
import { subthemeLabel, themeLabel } from '../lib/themeFilters'

const MAX_THEMES = 3
const MAX_SUBTHEMES = 2

const CHIP =
  'max-w-[11rem] truncate rounded border px-1 py-px font-mono text-[10px] leading-none'

function Overflow({ labels }: { labels: string[] }) {
  if (!labels.length) return null
  return (
    <span
      className={`${CHIP} border-terminal-border text-terminal-dim`}
      title={labels.join('\n')}
      data-theme-overflow
    >
      +{labels.length}
    </span>
  )
}

/**
 * Compact Finviz Theme / Sub-theme chips. Shows the first few of each and folds the rest
 * into a "+N" chip whose tooltip lists them. Renders nothing for an untagged ticker.
 */
export function ThemeBadges({
  themes,
  subthemes,
}: {
  themes?: readonly string[] | null
  subthemes?: readonly string[] | null
}) {
  const { catalog } = useThemeCatalog()
  const t = themes ?? []
  const s = subthemes ?? []
  if (!t.length && !s.length) return null
  const tLabels = t.map((slug) => themeLabel(catalog, slug))
  const sLabels = s.map((slug) => subthemeLabel(catalog, slug))
  return (
    <span className="inline-flex flex-wrap items-center gap-1" data-theme-badges>
      {tLabels.slice(0, MAX_THEMES).map((label, i) => (
        <span
          key={t[i]}
          className={`${CHIP} border-terminal-blue/50 bg-terminal-elevated text-terminal-blue`}
          title={`Finviz theme: ${label}`}
        >
          {label}
        </span>
      ))}
      <Overflow labels={tLabels.slice(MAX_THEMES)} />
      {sLabels.slice(0, MAX_SUBTHEMES).map((label, i) => (
        <span
          key={s[i]}
          className={`${CHIP} border-terminal-border-bright bg-terminal-elevated text-terminal-muted`}
          title={`Finviz sub-theme: ${label}`}
        >
          {label}
        </span>
      ))}
      <Overflow labels={sLabels.slice(MAX_SUBTHEMES)} />
    </span>
  )
}

/** Looks the ticker up on the server (chart box opened from a grid that has no theme fields). */
export function TickerThemeBadges({ ticker }: { ticker: string }) {
  const { data } = useJson<{ themes: string[]; subthemes: string[] }>(
    `/api/pulse/themes/ticker/${encodeURIComponent(ticker)}`,
  )
  return <ThemeBadges themes={data?.themes} subthemes={data?.subthemes} />
}
