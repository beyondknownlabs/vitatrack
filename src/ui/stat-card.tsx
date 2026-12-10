import type { ReactNode } from 'react'
import type { comparePeriods } from '../core/period'
import { format } from './shared'

export function StatCard({ label, value, detail }: { label: string; value: ReactNode; detail?: ReactNode }) {
  return <article className="stat-card"><h3>{label}</h3><strong>{value}</strong>{detail && <p>{detail}</p>}</article>
}

export function PeriodCard({ label, unit, comparison, digits = 0 }: {
  label: string; unit: string; comparison: ReturnType<typeof comparePeriods>; digits?: number
}) {
  const { current, previous, percent, days } = comparison
  const change = percent === null ? (previous.average === 0 ? 'Change unavailable from zero' : 'No comparable baseline') :
    (percent > 0 ? '+' : '') + format(percent, 1) + '%'
  return <StatCard label={label} value={format(current.average, digits) + (current.average === null ? '' : ' ' + unit)}
    detail={<>{days ? current.count + ' of ' + days + ' completed days with data' : 'No completed days in this range'}<br />
      Prior {format(previous.average, digits)}{previous.average !== null ? ' ' + unit + ' · ' + previous.count + '/' + days + ' days' : ''}<br />{change}</>} />
}
