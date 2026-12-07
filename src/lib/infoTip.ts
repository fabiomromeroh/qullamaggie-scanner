/** Pure helpers for the (i) info button. The popover itself lives in MetricTip. */

export function infoTipAriaLabel(subject: string): string {
  const name = subject.trim()
  return `About ${name || 'this'}`
}

export interface FreeInfoTip {
  title: string
  text: string
}

/** Free-form tip copy. Empty title and text is not a tip. */
export function readFreeInfoTip(attrs: {
  title?: string | null
  text?: string | null
}): FreeInfoTip | null {
  const title = (attrs.title ?? '').trim()
  const text = (attrs.text ?? '').trim()
  if (!title && !text) return null
  return { title, text }
}
