import { useState, type FormEvent } from 'react'
import { Activity, HeartPulse, Moon, Plus, Scale } from 'lucide-react'
import { canonical, localDay, uid, zonedTime } from '../core/common'
import { dailyPoints } from '../core/chart'
import { Chart } from './chart'
import { db } from '../core/db'
import type { CheckIn, Settings } from '../core/model'
import type { Daily } from '../core/aggregate'
import { Empty, ErrorNote, format, MetricTable, Modal, Range, Tile, useData } from './shared'

export function CheckInEditor({ date, existing, close }: { date: string; existing?: CheckIn; close: () => void }) {
  const [draft, setDraft] = useState(existing ?? { id: uid(), revision: 0, date })
  const [error, setError] = useState('')
  const [working, setWorking] = useState(false)
  async function save(event: FormEvent) {
    event.preventDefault()
    setError(''); setWorking(true)
    try {
      await db.transaction('rw', db.checkins, async () => {
        if (canonical(await db.checkins.get(draft.id)) !== canonical(existing)) throw new Error('This check-in changed. Open it again before editing.')
        await db.checkins.put({ ...draft, revision: draft.revision + 1 })
      })
      close()
    } catch (error) { setError(error instanceof Error && error.name === 'Error' ? error.message : 'Unable to save this check-in.') }
    finally { setWorking(false) }
  }
  return <Modal title="Daily check-in" close={close} locked={working}><form className="stack" onSubmit={event => void save(event)}>
    <label>Date<input required type="date" value={draft.date} onChange={event => setDraft({ ...draft, date: event.target.value })} /></label>
    <p>Each observation is optional.</p>
    <label>Mood<input value={draft.mood ?? ''} onChange={event => setDraft({ ...draft, mood: event.target.value })} /></label>
    <div className="range">{(['stress','energy','soreness'] as const).map(key => <label key={key}>{key} (1–10)
      <input type="number" min="1" max="10" value={draft[key] ?? ''} onChange={event => setDraft({ ...draft, [key]: event.target.value ? Number(event.target.value) : undefined })} /></label>)}</div>
    <label>Symptoms or notes<textarea rows={2} value={draft.symptoms ?? ''} onChange={event => setDraft({ ...draft, symptoms: event.target.value })} /></label>
    <div className="range"><label>Vaping (optional)<input value={draft.vaping ?? ''} onChange={event => setDraft({ ...draft, vaping: event.target.value })} /></label>
      <label>Phone before bed (optional)<input value={draft.phone ?? ''} onChange={event => setDraft({ ...draft, phone: event.target.value })} /></label></div>
    <ErrorNote error={error} /><button className="primary" disabled={working}>Save check-in</button>
  </form></Modal>
}

export function Health({ date, settings, daily, selected, from, to, range, earliest, checkin }: {
  date: string; settings: Settings; daily: Daily; selected: Daily; from: string; to: string; range: (from: string, to: string) => void; earliest?: string; checkin: () => void
}) {
  const [section, setSection] = useState('Sleep')
  const [calendarSleep, setCalendarSleep] = useState(false)
  const [editor, setEditor] = useState<CheckIn>()
  const [error, setError] = useState('')
  const { value: checks } = useData(() => db.checkins.where('date').between(from, to, true, true).reverse().filter(row => !row.deleted).toArray(), [], [from, to])
  const value = selected[date] ?? {}
  const time = (key: string) => value[key] ? zonedTime(value[key].value, settings.zone) : '—'
  const values = (key: string) => dailyPoints(Object.entries(daily), key, localDay(Date.now(), settings.zone))
  const hasPressure = settings.bloodPressure || !!value.systolic || !!value.diastolic ||
    Object.values(daily).some(row => row.systolic || row.diastolic)
  const sleepKey = calendarSleep ? 'sleepCalendar' : 'sleep'
  const sleepFields = ['awake','in-bed','rem','core','deep','asleep'].map(key => sleepKey + ':' + key)
  const hrvRows = values('hrv').filter(row => row.value != null && row.label < date)
  const baseline = hrvRows.length ? hrvRows.reduce((sum, row) => sum + row.value!, 0) / hrvRows.length : null
  const bmi = value.weight?.value && value.height?.value ? value.weight.value / value.height.value ** 2 : null
  return <>
    <div className="page-heading"><h1>Health</h1><p>Review sleep, heart measurements and daily observations.</p></div>
    <Range from={from} to={to} set={range} zone={settings.zone} earliest={earliest} />
    <div className="segmented">{['Sleep','Heart','Body','Check-ins', ...(hasPressure ? ['Blood pressure'] : [])].map(tab =>
      <button key={tab} aria-pressed={section === tab} onClick={() => setSection(tab)}>{tab}</button>)}</div>
    {section === 'Sleep' && <section className="card form-card">
      <label className="check"><input type="checkbox" checked={calendarSleep} onChange={event => setCalendarSleep(event.target.checked)} />Split at calendar midnight</label>
      <Tile label="Recorded sleep" icon={<Moon />} tone="lavender" value={value[sleepKey]?.value} unit="min"
        detail={calendarSleep ? 'Calendar day ' + date : 'Wake-up day ' + date + ' · Bedtime ' + time('sleep:bedtime') + ' · Wake ' + time('sleep:wake')} />
      <Chart kind="line" unit="min" label={'Sleep duration by ' + (calendarSleep ? 'calendar' : 'wake-up') + ' day'} data={values(sleepKey)} />
      <MetricTable metrics={[...sleepFields, ...(!calendarSleep ? ['sleep:naps','sleep:interruptions'] : []),'wristTemp','breathingDisturbances']} values={value} />
      <p>Wearable sleep stages are estimates. In-bed time can overlap other stages. Likely naps are recorded sleep clusters of up to two hours.</p>
    </section>}
    {section === 'Heart' && <section className="card form-card">
      <div className="grid two"><Tile label="Resting heart rate" icon={<HeartPulse />} tone="rose" value={value.restingHR?.value} unit="bpm" />
        <Tile label="HRV SDNN" icon={<Activity />} tone="rose" value={value.hrv?.value} unit="ms"
          detail={hrvRows.length + ' prior days in selected range · Baseline mean ' + format(baseline) + ' ms'} /></div>
      <Chart kind="line" unit="bpm" label="Resting heart rate" data={values('restingHR')} />
      <Chart kind="line" unit="ms" label="HRV SDNN" data={values('hrv')} />
      <MetricTable metrics={['heartRate','restingHR','hrv','walkingHR','hrRecovery','respiratory','oxygen','vo2','breathingDisturbances']} values={value} />
    </section>}
    {section === 'Body' && <section className="card form-card">
      <Tile label="Weight" icon={<Scale />} tone="blue" unit={settings.units === 'imperial' ? 'lb' : 'kg'}
        value={value.weight ? value.weight.value * (settings.units === 'imperial' ? 2.20462262 : 1) : null}
        detail={'BMI with same-day recorded height and weight · ' + format(bmi)} />
      <Chart kind="line" unit={settings.units === 'imperial' ? 'lb' : 'kg'} label="Recorded weight" data={values('weight').map(point =>
        ({ ...point, value: point.value == null ? undefined : point.value * (settings.units === 'imperial' ? 2.20462262 : 1) }))} />
      <MetricTable metrics={['weight','height','water','caffeine','alcohol']} values={value} units={settings.units} />
      <p>Water, caffeine and alcohol in this table are Apple Health observations. Diary totals are in Nutrition.</p>
    </section>}
    {section === 'Blood pressure' && hasPressure && <section className="card form-card">
      <h2>Recorded blood pressure</h2><p>Measurements come from Apple Health when available. VitaTrack does not estimate blood pressure or interpret readings.</p>
      <MetricTable metrics={['systolic','diastolic']} values={value} />
      <Chart kind="line" unit="mmHg" label="Systolic blood pressure" data={values('systolic')} /><Chart kind="line" unit="mmHg" label="Diastolic blood pressure" data={values('diastolic')} />
    </section>}
    {section === 'Check-ins' && <section className="card form-card">
      <div className="section-head"><h2>Daily check-ins</h2><button className="primary" onClick={checkin}><Plus size={18} /> Check in</button></div>
      <ErrorNote error={error} />
      {!checks.length && <Empty>No check-ins in this period.</Empty>}
      {checks.map(row => <div className="list-row" key={row.id}>
        <strong>{row.date}{row.date === localDay(Date.now(), settings.zone) ? ' · Today' : ''} · {row.mood || 'Mood unknown'}</strong>
        <span>Energy {format(row.energy)} · Stress {format(row.stress)} · Soreness {format(row.soreness)}</span>
        <span>{row.symptoms} {row.vaping && ' · Vaping ' + row.vaping} {row.phone && ' · Phone before bed ' + row.phone}</span>
        <div className="actions"><button onClick={() => setEditor(row)}>Edit</button><button onClick={() => {
          if (window.confirm('Delete this check-in?')) void db.checkins.put({ ...row, revision: row.revision + 1, deleted: true }).catch(() => setError('Unable to delete this check-in.'))
        }}>Delete</button></div>
      </div>)}
    </section>}
    {editor && <CheckInEditor date={editor.date} existing={editor} close={() => setEditor(undefined)} />}
  </>
}
