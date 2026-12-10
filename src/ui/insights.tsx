import { useState } from 'react'
import { Download, Printer, TrendingUp } from 'lucide-react'
import { chartKind, dailyPoints, nutrientUnit } from '../core/chart'
import { comparePeriods, comparisonDates } from '../core/period'
import { Chart } from './chart'
import { PeriodCard } from './stat-card'
import { groupBy, pearson, type Daily, type MetricValue } from '../core/aggregate'
import { dayStart, localDay, shiftDay } from '../core/common'
import { db, withCommittedSamples } from '../core/db'
import type { Settings } from '../core/model'
import { nutrientKeys, subtotal } from '../core/nutrition'
import { downloadText, reportCsv, reportRows } from '../core/reports'
import { askPlaintext, Empty, format, metricLabel, Range, useData } from './shared'

const available = ['steps','exercise','active','resting','total','workoutMinutes','sleep','restingHR','heartRate','hrv','weight','oxygen','vo2','energyKcal','proteinG','waterMl','caffeineMg','alcoholG','checkInEnergy','mealLast','lateCaffeine']
const mean = (values: number[]) => values.length ? values.reduce((acc, n) => acc + n / values.length, 0) : null

export function Insights({ daily, from, to, range, earliest, settings, through }: {
  daily: Daily; from: string; to: string; range: (from: string, to: string) => void; earliest?: string; settings: Settings; through?: number
}) {
  const [metric, setMetric] = useState('steps')
  const [second, setSecond] = useState('sleep')
  const [lag, setLag] = useState('0')
  const [reports, setReports] = useState(false)
  const [reported, setReported] = useState(['steps','active','resting','sleep'])
  const today = localDay(Date.now(), settings.zone)
  const { previousStart: priorFrom } = comparisonDates(from, to, today)
  const { value: data } = useData(async () => {
    const start = dayStart(priorFrom, settings.zone), end = dayStart(shiftDay(to, 1), settings.zone)
    const [days, items, imported, manual, checkins, notes] = await Promise.all([
      db.days.where('date').between(priorFrom, to, true, true).filter(row => row.status === 'complete').toArray(),
      db.items.where('date').between(priorFrom, to, true, true).toArray(),
      withCommittedSamples(db, visible => db.samples.where('[metric+start]').between(['workout', start], ['workout', end], true, false).filter(visible).toArray()),
      db.workouts.where('start').between(start, end, true, false).filter(row => !row.deleted).toArray(),
      db.checkins.where('date').between(priorFrom, to, true, true).filter(row => !row.deleted).toArray(),
      db.annotations.toArray(),
    ])
    return { days, items, imported, manual, checkins, notes }
  }, { days: [], items: [], imported: [], manual: [], checkins: [], notes: [] } as { days: import('../core/model').DayMeta[]; items: import('../core/model').Item[]; imported: import('../core/model').Sample[]; manual: import('../core/model').ManualWorkout[]; checkins: import('../core/model').CheckIn[]; notes: import('../core/model').Annotation[] }, [priorFrom, to, settings.zone])
  const selected: Daily = {}
  for (let date = priorFrom; date <= to; date = shiftDay(date, 1)) selected[date] = { ...daily[date] }
  const add = (date: string, metric: string, value: number, unit: string, samples: number, coverage: number, source: string, method: string) => {
    if (selected[date]) selected[date][metric] = { value, unit, samples, coverage, sources: [source], method, estimated: false, conflicts: 0 }
  }
  const meals = groupBy(data.items, row => row.date)
  for (const day of data.days) {
    const entries = (meals.get(day.date) ?? []).flatMap(row => row.entry ? [row.entry] : [])
    for (const key of nutrientKeys) {
      const total = subtotal(entries, key)
      if (total.value != null && total.known === total.total) add(day.date, key, total.value, nutrientUnit(key), total.known, 1, 'Nutrition diary', 'Complete diary with known nutrient values')
    }
    const times = entries.flatMap(row => row.localTime ? [row.localTime] : []).sort()
    if (times.length) {
      const [h, m] = times.at(-1)!.split(':').map(Number)
      add(day.date, 'mealLast', h * 60 + m, 'min from midnight', times.length, times.length / entries.length, 'Nutrition diary', 'Latest reported meal time')
    }
    const caffeine = entries.filter(row => row.localTime && row.localTime >= '14:00')
    const late = subtotal(caffeine, 'caffeineMg')
    if (late.value != null && late.known === late.total) add(day.date, 'lateCaffeine', late.value, 'mg', late.known, 1, 'Nutrition diary', 'Caffeine from timed entries after 14:00')
  }
  const annotations = new Map(data.notes.map(note => [note.id, note]))
  const workoutRows = [
    ...data.imported.filter(row => !annotations.get(row.id)?.hidden).map(row => ({ start: row.start, duration: Number(row.value), pickleball: /pickle.?ball/i.test(annotations.get(row.id)?.label ?? row.workout?.label ?? '') })),
    ...data.manual.map(row => ({ start: row.start, duration: (row.end - row.start) / 60_000, pickleball: /pickle.?ball/i.test(row.label) })),
  ]
  const workouts = groupBy(workoutRows, row => localDay(row.start, settings.zone))
  for (const [date, rows] of workouts) add(date, 'workoutMinutes', rows.reduce((sum, row) => sum + row.duration, 0), 'min', rows.length, 0, 'Workout library', 'Sum of recorded session durations')
  for (const [date, rows] of groupBy(data.checkins.filter(row => row.energy !== undefined), row => row.date)) {
    add(date, 'checkInEnergy', mean(rows.map(row => row.energy!))!, '1–10', rows.length, 0, 'Daily check-in', 'Mean of recorded energy ratings')
  }
  const current = Object.entries(selected).filter(([date]) => date >= from && date <= to)
  const usable = (value?: MetricValue) => value && (['steps','active','resting','total','exercise'].includes(metric) ? value.coverage >= .1 : value.samples > 0)
  const pairs: [number, number][] = []
  for (const [date, row] of current) {
    if (date >= today || shiftDay(date, Number(lag)) >= today) continue
    const a = row[metric]
    const b = selected[shiftDay(date, Number(lag))]?.[second]
    if (usable(a) && b && b.samples > 0 &&
      (!['steps','active','resting','total','exercise'].includes(second) || b.coverage >= .1) &&
      (second !== 'mealLast' || b.coverage >= .5) && (metric !== 'mealLast' || a.coverage >= .5)) pairs.push([a.value, b.value])
  }
  const result = pearson(pairs, settings.pairing)
  const unitFor = (key: string) => Object.values(selected).find(day => day[key])?.[key].unit ??
    (nutrientKeys.includes(key) ? nutrientUnit(key) : ({ steps: 'steps', exercise: 'min', active: 'kcal', resting: 'kcal', total: 'kcal',
      sleep: 'min', weight: 'kg', restingHR: 'bpm', heartRate: 'bpm', hrv: 'ms', workoutMinutes: 'min',
      oxygen: '%', vo2: 'mL/kg/min', checkInEnergy: '1–10', mealLast: 'min from midnight', lateCaffeine: 'mg' } as Record<string, string>)[key] ?? '')
  const chart = dailyPoints(current, metric, today)
  const moving = chart.map((point, index) => ({ ...point, value: point.value == null || point.partial ? undefined :
    mean(current.slice(Math.max(0, index - 6), index + 1).flatMap(([, data]) => data[metric] ? [data[metric].value] : [])) }))
  const rows = reportRows(Object.fromEntries(current), reported, through)
  const compare = (group: [string, Record<string, MetricValue>][]) => mean(group.flatMap(([, row]) => row.energyKcal ? [row.energyKcal.value] : []))
  const pb = current.filter(([date]) => workouts.get(date)?.some(row => row.pickleball))
  const active = current.filter(([date]) => workouts.has(date))
  const rest = current.filter(([date, row]) => !workouts.has(date) && (row.resting?.coverage ?? 0) >= .9 && (row.active?.coverage ?? 0) >= .9)
  return <>
    <div className="page-heading"><h1>Insights</h1><p>Compare what you’ve recorded and explore patterns across sources.</p></div>
    <Range from={from} to={to} set={range} zone={settings.zone} earliest={earliest} />
    <div className="segmented"><button aria-pressed={!reports} onClick={() => setReports(false)}>Trends and correlations</button>
      <button aria-pressed={reports} onClick={() => setReports(true)}>Reports</button></div>
    {!reports ? <>
      <section className="card form-card">
        <h2><TrendingUp size={21} /> Trends</h2>
        <label>Metric<select value={metric} onChange={event => setMetric(event.target.value)}>
          {[...new Set([...available, ...nutrientKeys])].map(key => <option key={key} value={key}>{metricLabel(key)}</option>)}</select></label>
        <PeriodCard label="Daily average" unit={unitFor(metric)} digits={1} comparison={comparePeriods(selected, metric, from, to, today)} />
        <Chart kind={chartKind(metric)} unit={unitFor(metric)} label={metricLabel(metric) + ' by day'} data={chart} />
        <Chart kind="line" unit={unitFor(metric)} label="Seven-day moving average" data={moving} />
      </section>
      <section className="card form-card">
        <h2>Exploratory correlation</h2>
        <div className="range"><label>Compare {metricLabel(metric)} with<select value={second} onChange={event => setSecond(event.target.value)}>
          {available.map(key => <option key={key} value={key}>{metricLabel(key)}</option>)}</select></label>
          <label>Align second metric<select value={lag} onChange={event => setLag(event.target.value)}><option value="0">Same date (sleep ends that day)</option>
            <option value="1">Next date (sleep ends next morning)</option><option value="-1">Previous date</option></select></label></div>
        <p>{result.count}/{current.length} aligned pairs · {current.length - result.count} unpaired or below coverage threshold</p>
        {result.r == null ? <Empty>{result.reason}. The current threshold is {settings.pairing} paired days.</Empty> :
          <p>Pearson r = {format(result.r, 3)} · {result.r > 0 ? 'Positive' : result.r < 0 ? 'Negative' : 'No linear'} association</p>}
        <p>Interval metrics require at least 10% recorded coverage. Missing days are omitted. Confounding, selection bias and wearable estimates make these patterns uncertain. Correlation does not establish cause.</p>
      </section>
      <section className="card form-card"><h2>Intake and recorded activity</h2>
        <p>Mean recorded calories on pickleball days {format(compare(pb))} kcal · Workout days {format(compare(active))} kcal · Covered days without a recorded workout {format(compare(rest))} kcal.</p>
        <p>Eligible complete diaries {pb.filter(([, row]) => row.energyKcal).length}/{pb.length} pickleball days · {active.filter(([, row]) => row.energyKcal).length}/{active.length} workout days · {rest.filter(([, row]) => row.energyKcal).length}/{rest.length} covered days without workouts.</p>
      </section>
    </> : <section className="card form-card printable">
      <h2>VitaTrack report</h2><p>{from} to {to} · {settings.zone} · Data through {through === undefined ? 'unknown' : new Date(through).toLocaleString()}</p>
      <p>Private health information. Wearable values and recorded intake may be incomplete or estimated.</p>
      <fieldset className="no-print"><legend>Metrics to include</legend><div className="checks">
        {[...new Set([...available, ...nutrientKeys])].map(key => <label key={key}><input type="checkbox" checked={reported.includes(key)} onChange={event =>
          setReported(event.target.checked ? [...reported, key] : reported.filter(metric => metric !== key))} />{metricLabel(key)}</label>)}
      </div></fieldset>
      <div className="actions no-print">
        <button disabled={!rows.length} onClick={() => { if (askPlaintext()) window.print() }}><Printer size={18} /> Print / save PDF</button>
        <button disabled={!rows.length} onClick={() => { if (askPlaintext()) downloadText(reportCsv(rows), 'vitatrack-report-' + from + '.csv', 'text/csv') }}><Download size={17} /> CSV</button>
        <button disabled={!rows.length} onClick={() => { if (askPlaintext()) downloadText(JSON.stringify({ from, to, timeZone: settings.zone, rows }, null, 2), 'vitatrack-report-' + from + '.json') }}><Download size={17} /> JSON</button>
      </div>
      {reported.slice(0, 4).map(metric => <Chart key={metric} kind={chartKind(metric)} unit={unitFor(metric)} label={metricLabel(metric)} data={dailyPoints(current, metric, today)} />)}
      <div className="table-scroll"><table><thead><tr><th>Date</th><th>Metric</th><th>Recorded value</th><th>Source, coverage and method</th></tr></thead>
        <tbody>{rows.filter(row => row.value !== null).map(row => <tr key={row.date + row.metric}><td>{row.date}</td><th>{metricLabel(row.metric)}</th>
          <td>{format(row.value)} {row.unit}</td><td>{row.sources} · {row.samples} records{row.coverage ? ' · ' + format(row.coverage * 100, 0) + '%' : ''} · {row.method}{row.estimated && ' · Estimate'}</td></tr>)}</tbody></table></div>
    </section>}
  </>
}
