/** Tailwind `md` starts at 768px. Phones are below that. */
export const PHONE_MQ = '(max-width: 767.98px)'

export function isPhoneViewport(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false
  return window.matchMedia(PHONE_MQ).matches
}
