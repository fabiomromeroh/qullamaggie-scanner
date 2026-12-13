import { useCallback, useEffect, useState } from 'react'
import { loadColumnLayout } from '../lib/columnLayout'
import { readJson, writeJson } from '../lib/persist'

function clamp(n: number, min: number, max: number) {
  return Math.min(max, Math.max(min, Math.round(n)))
}

export function useResizableColumns(
  storageKey: string,
  defaults: Record<string, number>,
  opts?: { min?: number; max?: number; mins?: Record<string, number> },
) {
  const min = opts?.min ?? 40
  const max = opts?.max ?? 480
  const mins = opts?.mins

  const [widths, setWidths] = useState<Record<string, number>>(() => {
    const saved = readJson<unknown>(storageKey)
    return loadColumnLayout(saved, defaults, { min, max, mins }).widths
  })

  useEffect(() => {
    writeJson(storageKey, widths)
  }, [storageKey, widths])

  const resizeColumn = useCallback(
    (key: string, deltaPx: number) => {
      setWidths((w) => {
        const floor = mins?.[key] ?? min
        const base = w[key] ?? defaults[key] ?? floor
        return { ...w, [key]: clamp(base + deltaPx, floor, max) }
      })
    },
    [defaults, min, max, mins],
  )

  const widthOf = useCallback(
    (key: string) => widths[key] ?? defaults[key] ?? min,
    [widths, defaults, min],
  )

  return { widths, resizeColumn, widthOf }
}
