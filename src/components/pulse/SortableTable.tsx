import { Fragment, useMemo, useState, type ReactNode } from 'react'
import { selectPulseCompactKeys } from '../../lib/pulseCompact'
import { fmtPct, pctClass } from '../../lib/pulseFormat'
import { sortByColumn, toggleSort, type SortDir } from '../../lib/tableSort'

export interface Column<T> {
  key: string
  label: string
  /** Numeric value used for sorting; percent columns are also rendered from it. */
  value?: (row: T) => number | null | undefined
  /** Text sort key for non-numeric columns. Blank and null sort last. */
  text?: (row: T) => string | null | undefined
  render?: (row: T, ctx: { rows: readonly T[]; index: number }) => ReactNode
  pct?: boolean
  align?: 'left' | 'right'
  className?: string
  /** Identity column kept while the desktop detail dock is open. */
  compactName?: boolean
  /** Period column eligible to be the compact active percent. */
  compactPeriod?: boolean
  /** Extra compact column when the narrow list is wide enough. */
  compactExtra?: boolean
}

export function SortableTable<T>({
  rows,
  columns,
  rowKey,
  defaultSort,
  renderExpanded,
  emptyText = 'No rows.',
  compact = false,
  showExtra = false,
}: {
  rows: readonly T[]
  columns: Column<T>[]
  rowKey: (row: T) => string
  defaultSort: { key: string; dir: SortDir }
  renderExpanded?: (row: T) => ReactNode
  emptyText?: string
  /** Desktop detail dock is open: keep the name and the active period. */
  compact?: boolean
  /** List is wide enough for one extra small column. */
  showExtra?: boolean
}) {
  const [sort, setSort] = useState(defaultSort)
  const [expanded, setExpanded] = useState<string | null>(null)

  const visibleColumns = useMemo(() => {
    if (!compact) return columns
    const keys = selectPulseCompactKeys(
      columns.map((column) => ({
        key: column.key,
        name: column.compactName,
        period: column.compactPeriod,
        extra: column.compactExtra,
      })),
      sort.key,
      showExtra,
      defaultSort.key,
    )
    const picked = keys
      .map((key) => columns.find((column) => column.key === key))
      .filter((column): column is Column<T> => column != null)
    return picked.length > 0 ? picked : columns
  }, [columns, compact, showExtra, sort.key, defaultSort.key])

  const effectiveSort = visibleColumns.some((column) => column.key === sort.key) ? sort : defaultSort

  const sorted = useMemo(() => {
    const col = columns.find((column) => column.key === effectiveSort.key)
    return sortByColumn(rows, col, effectiveSort.dir)
  }, [rows, columns, effectiveSort])

  return (
    <div className="min-h-0 min-w-0 flex-1 overflow-auto">
      {/* Auto-width table: columns size to content instead of stretching across wide screens. */}
      <table className="w-max min-w-0 border-collapse text-[12px]">
        <thead className="sticky top-0 z-10 bg-terminal-panel">
          <tr className="border-b border-terminal-border text-[11px] uppercase tracking-wide text-terminal-dim">
            {renderExpanded ? <th className="w-6" /> : null}
            {visibleColumns.map((c) => {
              const active = effectiveSort.key === c.key
              const sortable = Boolean(c.value || c.text)
              const right = (c.align ?? (c.pct || c.value ? 'right' : 'left')) === 'right'
              return (
                <th
                  key={c.key}
                  aria-sort={active ? (sort.dir === 'asc' ? 'ascending' : 'descending') : 'none'}
                  className={`whitespace-nowrap px-1.5 py-1.5 font-medium ${right ? 'text-right' : 'text-left'}`}
                >
                  {sortable ? (
                    <button
                      type="button"
                      onClick={(event) => {
                        event.stopPropagation()
                        setSort((s) => toggleSort(s, c.key, c.value ? 'number' : 'text'))
                      }}
                      className={`flex w-full cursor-pointer items-center gap-1 uppercase hover:text-terminal-fg focus-visible:outline focus-visible:outline-1 focus-visible:outline-offset-1 focus-visible:outline-terminal-blue ${
                        right ? 'justify-end' : 'justify-start'
                      } ${active ? 'text-terminal-blue' : ''}`}
                    >
                      <span>{c.label}</span>
                      {active ? (
                        <span aria-hidden="true">{effectiveSort.dir === 'asc' ? '▲' : '▼'}</span>
                      ) : (
                        <span aria-hidden="true" className="pulse-sort-hint">
                          ↕
                        </span>
                      )}
                    </button>
                  ) : (
                    c.label
                  )}
                </th>
              )
            })}
          </tr>
        </thead>
        <tbody>
          {sorted.length === 0 ? (
            <tr>
              <td colSpan={visibleColumns.length + 1} className="px-2 py-6 text-center text-terminal-muted">
                {emptyText}
              </td>
            </tr>
          ) : null}
          {sorted.map((row) => {
            const k = rowKey(row)
            const isOpen = expanded === k
            return (
              <Fragment key={k}>
                <tr
                  className={`border-b border-terminal-border/60 hover:bg-terminal-elevated ${
                    renderExpanded ? 'cursor-pointer' : ''
                  } ${isOpen ? 'bg-terminal-elevated' : ''}`}
                  onClick={renderExpanded ? () => setExpanded(isOpen ? null : k) : undefined}
                >
                  {renderExpanded ? (
                    <td className="px-1 text-center text-terminal-dim" aria-hidden>
                      {isOpen ? '▾' : '▸'}
                    </td>
                  ) : null}
                  {visibleColumns.map((c) => {
                    const v = c.value?.(row)
                    const right = (c.align ?? (c.pct || c.value ? 'right' : 'left')) === 'right'
                    return (
                      <td
                        key={c.key}
                        className={`whitespace-nowrap px-1.5 py-1 ${right ? 'text-right font-mono tabular-nums' : ''} ${
                          c.pct ? pctClass(v) : ''
                        } ${c.className ?? ''}`}
                      >
                        {c.render ? c.render(row, { rows: sorted, index: sorted.indexOf(row) }) : c.pct ? fmtPct(v) : (v ?? '—')}
                      </td>
                    )
                  })}
                </tr>
                {isOpen && renderExpanded ? (
                  <tr className="border-b border-terminal-border bg-terminal-bg">
                    <td colSpan={visibleColumns.length + 1} className="px-3 py-2">
                      {/* width 0 + min-width 100%: fills the table width without widening it. */}
                      <div className="w-0 min-w-full">{renderExpanded(row)}</div>
                    </td>
                  </tr>
                ) : null}
              </Fragment>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}
