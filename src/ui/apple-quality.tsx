import { useState } from 'react'
import { ArrowLeft, Database, ShieldCheck } from 'lucide-react'
import { energyCoverage, type MetricValue } from '../core/aggregate'
import { validDate } from '../core/common'
import { dailyChecks, type DayQuality } from '../core/quality'
import { format, formatTimestamp, metricLabel } from './shared'

export function EnergyExplanation() {
  return <details>
    <summary>How energy is counted</summary>
    <p><strong>Active energy</strong> is Apple Health’s estimate of energy used above rest, including activity such as workouts.</p>
    <p><strong>Resting energy</strong> is Apple Health’s estimate of the energy your body uses at rest.</p>
    <p>Total energy burned adds active and resting energy when both are available. Workout calories are shown on the workout itself and are excluded from this addition.</p>
  </details>
}

export function AppleDataDates({ lastImportAt, latestMeasurement, zone }: { lastImportAt?: string; latestMeasurement?: number; zone: string }) {
  return <dl className="apple-data-dates">
    <div><dt>Last successful Apple Health import</dt>
      <dd>{lastImportAt ? formatTimestamp(Date.parse(lastImportAt), zone) : 'No import yet'}</dd></div>
    <div><dt>Latest available measurement</dt>
      <dd>{latestMeasurement === undefined ? 'No measurement yet' : formatTimestamp(latestMeasurement, zone)}</dd></div>
  </dl>
}

const comparisonUnits = { steps: 'count', exercise: 'min', sleep: 'min', restingHR: 'bpm', active: 'kcal', resting: 'kcal', total: 'kcal' }

export function AppleQuality({ date, today, zone, setDate, quality, values, status, imports, duplicates, lastImportAt, latestMeasurement, back }: {
  date: string; today: string; zone: string; setDate: (date: string) => void; quality?: DayQuality; values: Record<string, MetricValue>;
  status: string; imports: number; duplicates: number; lastImportAt?: string; latestMeasurement?: number; back: () => void
}) {
  const [reference, setReference] = useState<Record<string, string>>({})
  const missing = dailyChecks.filter(metric => values[metric] === undefined)
  const crossSource = quality?.metrics.filter(row => (row.overlap?.crossSourceMinutes ?? 0) > 0) ?? []

  return <>
    <div className="page-heading"><h1>Apple Health Data Quality</h1><p>Review local coverage, source overlap and import history.</p></div>
    <div className="actions"><button onClick={back}><ArrowLeft size={18} /> Import Centre</button></div>
    <section className="card form-card">
      <h2><Database size={22} /> Import history and freshness</h2>
      <AppleDataDates lastImportAt={lastImportAt} latestMeasurement={latestMeasurement} zone={zone} />
      <p>{format(imports, 0)} successful Apple Health imports · {format(duplicates, 0)} exact duplicates skipped across those imports</p>
      <p>Duplicates are counted when an import is confirmed. A record skipped on more than one import contributes to each import’s count.</p>
    </section>
    <section className="card form-card">
      <h2><ShieldCheck size={22} /> Selected day</h2>
      <label>Measurement date<input type="date" value={date} max={today} onChange={event => { if (validDate(event.target.value)) setDate(event.target.value) }} /></label>
      {status && <p className="notice" role="status">{status}</p>}
      {quality && <>
        <p>{format(quality.records, 0)} stored records · {energyCoverage(values, date, today)}</p>
        <p>{missing.length ? 'Missing on this day: ' + missing.map(metricLabel).join(', ') : 'All seven daily checks have a value.'}</p>
        <p>{crossSource.length ? 'Overlapping sources detected for ' + crossSource.map(row => metricLabel(row.metric)).join(', ') + '.' :
          'No overlapping intervals from different sources were found on this date.'} For daily interval totals, VitaTrack chooses one source per overlapping segment using your source priorities.</p>
        <div className="table-scroll"><table aria-label="Daily Apple Health measurements">
          <thead><tr><th scope="col">Measurement</th><th scope="col">Dashboard value</th><th scope="col">Records and sources</th></tr></thead>
          <tbody>{quality.metrics.map(({ metric, records, sources, visibleValue, overlap }) => <tr key={metric}>
            <th scope="row">{metricLabel(metric)}</th>
            <td>{visibleValue ? <>{format(visibleValue.value)} {visibleValue.unit}
              <br />{visibleValue.method}{visibleValue.coverage > 0 && <> · {format(visibleValue.coverage * 100, 0)}% interval coverage</>}
              {visibleValue.estimated && <> · Prorated estimate</>}
            </> : records ? 'No daily total' : 'Missing'}</td>
            <td>{metric === 'total' ? 'Derived from active and resting energy' : format(records, 0) + ' stored'}
              {sources.length > 0 && <details><summary>{sources.length} {sources.length === 1 ? 'source' : 'sources'}</summary>
                <ul>{sources.map(source => <li key={source.name}>{source.name} · {format(source.count, 0)}</li>)}</ul>
              </details>}
              {metric === 'restingHR' && !!visibleValue?.conflicts && <p>{format(visibleValue.conflicts, 0)} competing readings at the same timestamp</p>}
              {!!overlap?.overlapSegments && <p>{format(overlap.overlapSegments, 0)} overlapping segments
                {overlap.crossSourceMinutes > 0 && <> · {format(overlap.crossSourceMinutes)} min across sources</>}
                {overlap.watchPhoneMinutes > 0 && <> · {format(overlap.watchPhoneMinutes)} min Watch and iPhone</>}
              </p>}
            </td>
          </tr>)}</tbody>
        </table></div>
        <p>Counts list stored observations in the selected date’s time zone. The displayed sleep total follows the wake-up date. Apple Activity Summary can supply totals with few or no corresponding interval records.</p>
        <details>
          <summary>Compare with values in Apple Health</summary>
          <p>Use the same date and units. Differences can reflect the Health app’s source order and aggregation rules.</p>
          <div className="range">{dailyChecks.map(metric => {
            const value = reference[date + metric] ?? ''
            const unit = comparisonUnits[metric]
            return <div key={metric} className="quality-comparison">
              <label>{metricLabel(metric)} ({unit})<input type="number" min="0" step="any" value={value} onChange={event =>
                setReference(current => ({ ...current, [date + metric]: event.target.value }))} /></label>
              {value !== '' && values[metric] && <p>VitaTrack minus Apple: {format(values[metric].value - Number(value))} {unit}</p>}
            </div>
          })}</div>
        </details>
      </>}
    </section>
  </>
}
