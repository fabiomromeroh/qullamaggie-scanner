import { createContext, useContext } from 'react'
import { PULSE_LIST_DEFAULT } from './pulseDockLayout'

export interface PulseLayoutState {
  /** A stock detail is open. Compact columns apply only at desktop widths. */
  detailOpen: boolean
  listWidth: number
}

export const PulseLayoutContext = createContext<PulseLayoutState>({
  detailOpen: false,
  listWidth: PULSE_LIST_DEFAULT,
})

export function usePulseLayoutState(): PulseLayoutState {
  return useContext(PulseLayoutContext)
}
