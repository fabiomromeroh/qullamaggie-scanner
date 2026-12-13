import type { SparkPoint } from '../types'

const POSITIVE = '#3dd68c'
const NEGATIVE = '#f07178'

/** Inline sparkline. Empty and single-point series render nothing. */
export function MiniSparkline({ data, positive }: { data: SparkPoint[]; positive?: boolean }) {
  if (data.length < 2) return null
  const values: number[] = []
  for (const point of data) {
    if (typeof point.c === 'number' && Number.isFinite(point.c)) values.push(point.c)
  }
  if (values.length < 2) return null

  let min = values[0]!
  let max = min
  for (const value of values) {
    if (value < min) min = value
    if (value > max) max = value
  }

  const width = 96
  const height = 32
  const inset = 1
  const innerW = width - inset * 2
  const innerH = height - inset * 2
  const span = max - min
  const last = values.length - 1
  const points = values
    .map((value, index) => {
      const x = inset + (index / last) * innerW
      const y = span === 0 ? height / 2 : inset + ((max - value) / span) * innerH
      return `${x},${y}`
    })
    .join(' ')
  const color = positive === false ? NEGATIVE : POSITIVE

  return (
    <div className="h-8 w-24" aria-hidden>
      <svg className="block h-full w-full" viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none">
        <polyline fill="none" stroke={color} strokeWidth={1.5} points={points} />
      </svg>
    </div>
  )
}
