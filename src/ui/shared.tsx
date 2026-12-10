import { liveQuery } from 'dexie'
import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { X, Minus, Database } from 'lucide-react'
import { db, defaults } from '../core/db'
import { localDay, shiftDay } from '../core/common'
import type { Settings } from '../core/model'
import type { DayQuality } from '../core/quality'
import type { Daily, MetricValue } from '../core/aggregate'

export const format = (value?: number | null, digits = 1) => value == null || !Number.isFinite(value) ? '—' :
  new Intl.NumberFormat(undefined, { maximumFractionDigits: digits }).format(value)
export const dateLabel = (date: string) => new Date(date + 'T12:00:00').toLocaleDateString(undefined, {
  weekday: 'long', month: 'long', day: 'numeric',
})
export const formatTimestamp = (timestamp: number, zone: string) => new Date(timestamp).toLocaleString(undefined, {
  timeZone: zone, year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', second: '2-digit', timeZoneName: 'short',
})
export const metricLabels: Record<string, string> = {
  steps: 'Steps', exercise: 'Exercise', active: 'Active energy', resting: 'Resting energy', total: 'Total energy burned',
  summary: 'Apple Activity Summary', workout: 'Workouts', standHour: 'Recorded stand hours',
  walkDistance: 'Walking and running distance', cycleDistance: 'Cycling distance', flights: 'Flights climbed', standHours: 'Stand hours',
  standMinutes: 'Stand time', walkingSpeed: 'Walking speed', stepLength: 'Walking step length', sleep: 'Sleep',
  'sleep:awake': 'Awake', 'sleep:in-bed': 'In-bed stage', 'sleep:core': 'Core', 'sleep:deep': 'Deep',
  'sleep:rem': 'REM', 'sleep:asleep': 'Unspecified asleep', 'sleep:naps': 'Likely naps', 'sleep:interruptions': 'Recorded awakenings',
  heartRate: 'Heart rate', restingHR: 'Resting heart rate', hrv: 'HRV SDNN', walkingHR: 'Walking heart rate',
  respiratory: 'Respiratory rate', oxygen: 'Oxygen saturation', vo2: 'Cardio fitness (VO₂ max)', hrRecovery: 'Recorded HR recovery',
  weight: 'Weight', height: 'Height', wristTemp: 'Sleeping wrist temperature', breathingDisturbances: 'Sleep breathing disturbances',
  systolic: 'Systolic blood pressure', diastolic: 'Diastolic blood pressure', water: 'Water', caffeine: 'Caffeine', alcohol: 'Alcohol',
  dietEnergy: 'Apple dietary energy', dietProtein: 'Apple dietary protein', dietCarbs: 'Apple dietary carbohydrates',
  dietFat: 'Apple dietary fat', dietFiber: 'Apple dietary fiber', dietSugar: 'Apple dietary sugar', dietSodium: 'Apple dietary sodium',
  energyKcal: 'Calories', proteinG: 'Protein', carbohydrateG: 'Carbs', fatG: 'Fat', fiberG: 'Fiber', waterMl: 'Water nutrient',
  caffeineMg: 'Caffeine', alcoholG: 'Alcohol', beverageMl: 'Beverage volume', workoutMinutes: 'Workout duration',
}
export const metricLabel = (key: string) => Object.hasOwn(metricLabels, key.replace(/^sleepCalendar/, 'sleep')) ?
  metricLabels[key.replace(/^sleepCalendar/, 'sleep')] :
  key.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/^./, c => c.toUpperCase())

export function useData<T>(query: () => Promise<T>, fallback: T, deps: unknown[] = []) {
  const [value, setValue] = useState(fallback)
  const [error, setError] = useState('')
  useEffect(() => {
    const subscription = liveQuery(query).subscribe({ next: result => { setValue(result); setError('') },
      error: () => setError('Unable to read local storage. Check browser storage access.') })
    return () => subscription.unsubscribe()
    // Query changes are tracked via its explicit dependencies.
  }, deps)
  return { value, error }
}

export function useDaily(from: string, to: string, settings: Settings, refresh: number, includeQuality = false) {
  const [daily, setDaily] = useState<Daily>({})
  const [quality, setQuality] = useState<DayQuality>()
  const [status, setStatus] = useState('')
  useEffect(() => {
    const worker = new Worker(new URL('../core/aggregate.worker.ts', import.meta.url), { type: 'module' })
    worker.onmessage = ({ data }) => { setDaily(data.daily ?? {}); setQuality(data.quality); setStatus(data.error ?? '') }
    worker.onerror = () => { setDaily({}); setStatus('Could not start local analysis.') }
    setDaily({})
    setQuality(undefined)
    setStatus('Analyzing local data…')
    worker.postMessage({ from, to, settings, includeQuality })
    return () => worker.terminate()
  }, [from, to, settings, refresh, includeQuality])
  return { daily, status, quality }
}

export async function updateSettings(changes: Partial<Settings>) {
  await db.transaction('rw', db.settings, async () => {
    const current = await db.settings.get('preferences') ?? defaults
    await db.settings.put({ ...current, ...changes, id: 'preferences', revision: current.revision + 1 })
  })
}

export function ErrorNote({ error }: { error: string }) {
  return error ? <p className="notice error" role="alert">{error}</p> : null
}

export function Modal({ title, children, close, locked = false }: { title: string; children: ReactNode; close: () => void; locked?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null)
  const titleId = useId()
  useEffect(() => {
    const dialog = ref.current
    dialog?.showModal()
    return () => dialog?.close()
  }, [])
  return <dialog ref={ref} aria-labelledby={titleId} onCancel={event => { event.preventDefault(); if (!locked) close() }}>
    <header className="modal-head"><h2 id={titleId}>{title}</h2><button className="icon-button" aria-label="Close" onClick={close} disabled={locked}><X /></button></header>
    {children}
  </dialog>
}

export function Empty({ children }: { children: ReactNode }) {
  return <div className="empty"><Database size={22} /><p>{children}</p></div>
}

export function Tile({ label, icon, tone, value, unit, detail, children }: {
  label: string; icon: ReactNode; tone: string; value?: number | string | null; unit?: string; detail?: string; children?: ReactNode
}) {
  return <article className={'card tile tone-' + tone}>
    <div className="tile-label"><span className="tile-icon">{icon}</span><h3>{label}</h3></div>
    <div className="tile-value">{value == null ? <Minus aria-label="Unknown" /> : typeof value === 'number' ? format(value) : value}{unit && <small>{unit}</small>}</div>
    <p>{detail ?? (value == null ? 'No recorded data' : '')}</p>{children}
  </article>
}

export function MetricTable({ metrics, values, units = 'metric' }: { metrics: string[]; values: Record<string, MetricValue>; units?: Settings['units'] }) {
  return <div className="table-scroll"><table><thead><tr><th>Metric</th><th>Value</th><th>Source and coverage</th></tr></thead>
    <tbody>{metrics.map(metric => {
      const row = values[metric]
      const weight = units === 'imperial' && row?.unit === 'kg'
      const distance = units === 'imperial' && row?.unit === 'km'
      const amount = row?.value
      return <tr key={metric}><th scope="row">{metricLabel(metric)}</th>
        <td>{format(amount == null ? null : amount * (weight ? 2.20462262 : distance ? 0.62137119 : 1))} {weight ? 'lb' : distance ? 'mi' : row?.unit}</td>
        <td>{row ? <>{row.sources.join(', ')} · {row.samples} records{row.coverage > 0 ? ' · ' + format(row.coverage * 100, 0) + '% interval coverage' : ''}<br />{row.method}{row.estimated ? ' · Prorated estimate' : ''}{row.conflicts ? ' · ' + row.conflicts + ' overlaps' : ''}</> : 'No observations'}</td>
      </tr>
    })}</tbody></table></div>
}

export function Range({ from, to, set, zone, earliest }: { from: string; to: string; set: (from: string, to: string) => void; zone: string; earliest?: string }) {
  const today = localDay(Date.now(), zone)
  const [choiceOverride, setChoice] = useState<'all' | 'custom'>()
  const days = ['1', '7', '30', '90', '365']
  const matching = to === today && days.find(n => shiftDay(today, 1 - Number(n)) === from)
  const preset = choiceOverride ?? (matching || (from === earliest && to === today ? 'all' : 'custom'))
  return <div className="range chart-range">
    <label>Period<select value={preset} onChange={event => {
      const choice = event.target.value
      setChoice(choice === 'all' || choice === 'custom' ? choice : undefined)
      if (choice === 'custom') return
      set(choice === 'all' ? earliest ?? today : shiftDay(today, 1 - Number(choice)), today)
    }}><option value="1">Today</option><option value="7">7 days</option><option value="30">30 days</option>
      <option value="90">90 days</option><option value="365">365 days</option><option value="all">All time</option><option value="custom">Custom</option></select></label>
    <label>From<input type="date" value={from} max={to} onChange={event => {
      if (event.target.value && event.target.value <= to) { setChoice('custom'); set(event.target.value, to) }
    }} /></label>
    <label>Through<input type="date" value={to} min={from} onChange={event => {
      if (event.target.value && event.target.value >= from) { setChoice('custom'); set(from, event.target.value) }
    }} /></label>
  </div>
}

export function askPlaintext() {
  return window.confirm('This export contains personal data without encryption. Continue only if you can store it privately.')
}
