import { Info } from 'lucide-react'
import { infoTipAriaLabel } from '../lib/infoTip'
import { getMetricDef, metricTipAttrs, type MetricId } from '../lib/metricDefinitions'

const CLASS =
  'inline-flex h-4 w-4 shrink-0 cursor-help items-center justify-center rounded-sm text-terminal-dim hover:text-terminal-fg focus-visible:outline focus-visible:outline-1 focus-visible:outline-offset-1 focus-visible:outline-terminal-blue'

type IdProps = {
  id: MetricId
  extra?: string
  label?: string
  title?: undefined
  text?: undefined
}

type FreeProps = {
  title: string
  text: string
  label?: string
  id?: undefined
  extra?: undefined
}

/**
 * Small (i) button. An `id` reuses the metric tooltip. `title` + `text` is
 * free-form copy on the same popover.
 */
export function InfoTip(props: IdProps | FreeProps) {
  const subject = props.label ?? (props.id ? getMetricDef(props.id).label : props.title)
  const icon = <Info className="h-3.5 w-3.5" strokeWidth={2} aria-hidden />
  if (props.id) {
    return (
      <button
        type="button"
        aria-label={infoTipAriaLabel(subject)}
        {...metricTipAttrs(props.id, props.extra)}
        className={CLASS}
      >
        {icon}
      </button>
    )
  }
  return (
    <button
      type="button"
      aria-label={infoTipAriaLabel(subject)}
      data-info-tip=""
      data-info-title={props.title}
      data-info-text={props.text}
      className={CLASS}
    >
      {icon}
    </button>
  )
}
