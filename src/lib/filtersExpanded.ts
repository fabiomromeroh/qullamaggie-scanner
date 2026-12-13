/**
 * Whether the phone filter panel starts open.
 * A saved `0` or `1` wins. With no saved choice, phones start collapsed
 * and every wider viewport starts open. The desktop body is shown either way.
 */
export function filtersStartExpanded(stored: string | null, phone: boolean): boolean {
  if (stored === '0') return false
  if (stored === '1') return true
  return !phone
}
