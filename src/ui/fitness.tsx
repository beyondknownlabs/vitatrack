import { useState, type FormEvent } from 'react'
import { Activity, Flame, Plus, Timer } from 'lucide-react'
import { aggregateMetric, currentVersions, energyCoverage, groupBy, workoutHeart, type Daily } from '../core/aggregate'
import { canonical, dayStart, instantFor, localDay, shiftDay, uid, zonedTime } from '../core/common'
import { EnergyExplanation } from './apple-quality'
import { db, withCommittedSamples } from '../core/db'
import type { Annotation, ManualWorkout, Sample, Settings } from '../core/model'
import { Bars, Empty, ErrorNote, format, MetricTable, Modal, Range, Tile, useData } from './shared'

interface Session { id: string; label: string; start: number; end: number; duration: number; sample?: Sample; manual?: ManualWorkout; annotation?: Annotation }
const minutes = (event: Session) => event.duration
const textError = (error: unknown) => error instanceof Error && error.name === 'Error' ? error.message : 'Unable to save this workout.'

export function WorkoutEditor({ event, settings, date, close }: { event?: Session; settings: Settings; date: string; close: () => void }) {
  const [label, setLabel] = useState(event?.label ?? '')
  const [startDate, setStartDate] = useState(event ? localDay(event.start, settings.zone) : date)
  const [startTime, setStartTime] = useState(event ? zonedTime(event.start, settings.zone) : '')
  const [duration, setDuration] = useState(event ? String(minutes(event)) : '')
  const [distance, setDistance] = useState(event?.manual?.distanceKm?.toString() ?? '')
  const [energy, setEnergy] = useState(event?.manual?.activeKcal?.toString() ?? '')
  const [notes, setNotes] = useState(event?.annotation?.notes ?? '')
  const [exertion, setExertion] = useState(event?.annotation?.exertion?.toString() ?? '')
  const [fatigue, setFatigue] = useState(event?.annotation?.fatigue ?? '')
  const [soreness, setSoreness] = useState(event?.annotation?.soreness ?? '')
  const [weather, setWeather] = useState(event?.annotation?.weather ?? '')
  const [favourite, setFavourite] = useState(!!event?.annotation?.favourite)
  const [error, setError] = useState('')
  const [working, setWorking] = useState(false)
  async function save(form: FormEvent) {
    form.preventDefault()
    setWorking(true); setError('')
    try {
      const id = event?.id ?? uid()
      const annotation: Annotation = { id, revision: (event?.annotation?.revision ?? 0) + 1, label: label.trim(), notes, exertion: exertion ? Number(exertion) : undefined, fatigue, soreness, weather, favourite }
      if (!annotation.label) throw new Error('Enter an activity name.')
      await db.transaction('rw', db.workouts, db.annotations, async () => {
        const [current, manual] = await Promise.all([db.annotations.get(id), db.workouts.get(id)])
        if (canonical(current) !== canonical(event?.annotation) || canonical(manual) !== canonical(event?.manual)) throw new Error('The workout changed. Open it again before editing.')
        if (!event?.sample) {
          const start = instantFor(startDate, startTime, settings.zone)
          const end = start + Number(duration) * 60_000
          await db.workouts.put({ id, revision: (manual?.revision ?? 0) + 1, label: annotation.label!, start, end,
            distanceKm: distance === '' ? undefined : Number(distance), activeKcal: energy === '' ? undefined : Number(energy) })
        }
        await db.annotations.put(annotation)
      })
      close()
    } catch (error) { setError(textError(error)) }
    finally { setWorking(false) }
  }
  return <Modal title={event ? 'Edit workout' : 'Log workout'} close={close} locked={working}><form className="stack" onSubmit={form => void save(form)}>
    <label>Activity name<input required value={label} onChange={event => setLabel(event.target.value)} placeholder="Pickleball, run, walk…" /></label>
    {event?.sample && <p>Source activity: {event.sample.type} · {event.sample.source}. Editing preserves the imported activity.</p>}
    {!event?.sample && <div className="range">
      <label>Date<input required type="date" value={startDate} onChange={event => setStartDate(event.target.value)} /></label>
      <label>Start in {settings.zone}<input required type="time" value={startTime} onChange={event => setStartTime(event.target.value)} /></label>
      <label>Duration (min)<input required type="number" min=".01" max="10080" step="any" value={duration} onChange={event => setDuration(event.target.value)} /></label>
      <label>Distance (km)<input type="number" step="any" min="0" value={distance} onChange={event => setDistance(event.target.value)} /></label>
      <label>Workout active energy (kcal)<input type="number" min="0" step="any" value={energy} onChange={event => setEnergy(event.target.value)} /></label></div>}
    <label>Notes<textarea rows={2} value={notes} onChange={event => setNotes(event.target.value)} /></label>
    <div className="range"><label>Exertion (1–10)<input min="1" max="10" type="number" value={exertion} onChange={event => setExertion(event.target.value)} /></label>
      <label>Fatigue<input value={fatigue} onChange={event => setFatigue(event.target.value)} /></label>
      <label>Soreness<input value={soreness} onChange={event => setSoreness(event.target.value)} /></label>
      <label>Weather or context<input value={weather} onChange={event => setWeather(event.target.value)} /></label></div>
    <label className="check"><input type="checkbox" checked={favourite} onChange={event => setFavourite(event.target.checked)} />Favourite</label>
    <ErrorNote error={error} /><button className="primary" disabled={working}>Save workout</button>
  </form></Modal>
}

const workoutEnergy = (row: Session) => row.sample?.workout?.activeKcal ?? row.manual?.activeKcal
const workoutDistance = (row: Session) => row.sample?.workout?.distanceKm ?? row.manual?.distanceKm
function WorkoutDetail({ session, settings, daily, close, edit }: {
  session: Session; settings: Settings; daily: Daily; close: () => void; edit: () => void
}) {
  const { value: samples } = useData(() => withCommittedSamples(db, visible => db.samples.where('[metric+start]').between(['heartRate', session.start], ['heartRate', session.end], true, true).filter(visible).limit(50_000).toArray()), [], [session.id])
  const hr = session.sample ? workoutHeart(session.sample, samples, settings.zones) : undefined
  const distance = workoutDistance(session)
  const energy = workoutEnergy(session)
  const date = localDay(session.start, settings.zone)
  const { value: observation } = useData(() => db.checkins.where('date').between(date, shiftDay(date, 1), true, true).filter(row => !row.deleted).toArray(), [], [date])
  const [error, setError] = useState('')
  return <Modal title={session.label} close={close}>
    <p>{date} · {zonedTime(session.start, settings.zone)} · {session.sample?.source ?? 'Manual'} · {session.sample?.type ?? 'Manual workout'}</p>
    <div className="grid two"><Tile label="Duration" value={minutes(session)} unit="min" icon={<Timer />} tone="lime" />
      <Tile label="Active energy" value={energy} unit="kcal" icon={<Flame />} tone="coral" /></div>
    <div className="table-scroll"><table><tbody>
      <tr><th>Total workout energy</th><td>{format(session.sample?.workout?.totalKcal)} kcal</td></tr>
      <tr><th>Distance</th><td>{format(distance)} km</td></tr>
      <tr><th>Average speed</th><td>{format(distance == null || !minutes(session) ? null : distance / (minutes(session) / 60))} km/h</td></tr>
      <tr><th>Pace</th><td>{format(distance ? minutes(session) / distance : null)} min/km</td></tr>
      <tr><th>Active energy per hour</th><td>{format(energy == null || !minutes(session) ? null : energy / (minutes(session) / 60))} kcal/h</td></tr>
      <tr><th>Average / max HR</th><td>{format(hr?.average)} / {format(hr?.maximum)} bpm {hr?.imported && '· Includes workout statistics'}</td></tr>
      <tr><th>Matched HR coverage</th><td>{hr?.points.length ? format(hr.coverage * 100, 0) + '% · ' + hr.points.length + ' samples' : 'No matched samples'}</td></tr>
      <tr><th>Sleep ending on workout day</th><td>{format(daily[date]?.sleep?.value)} min</td></tr>
    </tbody></table></div>
    {hr?.points.length ? <Bars label="Matched heart rate (bpm)" data={hr.points.map(point => ({ label: zonedTime(point.start, settings.zone), value: Number(point.value) }))} /> : null}
    {settings.zones.length > 0 && hr && <section><h3>Estimated time in zones</h3>
      <p>Each matched sample holds until the next sample for gaps up to 60 seconds. Longer gaps and unmatched time are excluded.</p>
      <ul>{hr.zoneMinutes.map((time, index) => <li key={index}>Zone {index + 1} · {format(hr.coverage ? time : null)} min</li>)}</ul></section>}
    <p>{session.annotation?.notes} {session.annotation?.weather && ' · ' + session.annotation.weather}</p>
    {session.annotation?.exertion && <p>Exertion {session.annotation.exertion}/10</p>}
    {(session.annotation?.soreness || session.annotation?.fatigue) && <p>Soreness {session.annotation?.soreness || '—'} · Fatigue {session.annotation?.fatigue || '—'}</p>}
    {observation.length > 0 && <details><summary>Check-ins on workout date and following day</summary>{observation.map(row =>
      <p key={row.id}>{row.date} · Energy {format(row.energy)} · Soreness {format(row.soreness)} · {row.symptoms}</p>)}</details>}
    <ErrorNote error={error} />
    <div className="actions"><button className="primary" onClick={edit}>Edit workout</button><button className="danger" onClick={() => {
      if (!window.confirm(session.sample ? 'Hide this workout from the library and comparisons?' : 'Delete this manual workout?')) return
      void db.transaction('rw', db.workouts, db.annotations, async () => {
        if (session.manual) await db.workouts.put({ ...session.manual, deleted: true, revision: session.manual.revision + 1 })
        else await db.annotations.put({ ...session.annotation, id: session.id, revision: (session.annotation?.revision ?? 0) + 1, hidden: true })
      }).then(close).catch(error => setError(textError(error)))
    }}>{session.sample ? 'Hide imported workout' : 'Delete workout'}</button></div>
  </Modal>
}

export function Fitness({ from, to, range, earliest, settings, daily, allDaily, date, quickWorkout }: {
  from: string; to: string; range: (from: string, to: string) => void; earliest?: string; settings: Settings; daily: Daily;
  allDaily: Daily; date: string; quickWorkout: () => void
}) {
  const [section, setSection] = useState('Workouts')
  const [sort, setSort] = useState('Latest')
  const [filter, setFilter] = useState('')
  const [favourite, setFavourite] = useState(false)
  const [selected, setSelected] = useState<string[]>([])
  const [detail, setDetail] = useState<Session>()
  const [edit, setEdit] = useState<Session>()
  const [manualSteps, setManualSteps] = useState('')
  const [manualEnergy, setManualEnergy] = useState('')
  const [compare, setCompare] = useState(false)
  const [workloadWindow, setWorkloadWindow] = useState('week')
  const { value: goals } = useData(() => db.goals.toArray(), [])
  const min = dayStart(from, settings.zone)
  const max = dayStart(shiftDay(to, 1), settings.zone)
  const { value: records } = useData(async () => ({
    imported: await withCommittedSamples(db, visible => db.samples.where('[metric+start]').between(['workout', min], ['workout', max], true, false).filter(visible).toArray()),
    workouts: await db.workouts.where('start').between(min, max, true, false).toArray(),
    annotations: await db.annotations.toArray(),
  }), { imported: [], workouts: [], annotations: [] } as { imported: Sample[]; workouts: ManualWorkout[]; annotations: Annotation[] }, [min, max])
  const annotations = new Map(records.annotations.map(row => [row.id, row]))
  const sessions: Session[] = [
    ...currentVersions(records.imported).map(row => ({ id: row.id, start: row.start, end: row.end, duration: Number(row.value),
      label: annotations.get(row.id)?.label ?? row.workout?.label ?? 'Other', sample: row, annotation: annotations.get(row.id) })),
    ...records.workouts.filter(row => !row.deleted).map(row => ({ id: row.id, start: row.start, end: row.end, duration: (row.end - row.start) / 60_000,
      label: row.label, manual: row, annotation: annotations.get(row.id) })),
  ].filter(row => !row.annotation?.hidden)
  const pickleball = sessions.filter(row => /pickle[ -]?ball/i.test(row.label))
  const overlapIds = new Set<string>()
  let longest: Session | undefined
  for (const row of sessions.toSorted((a, b) => a.start - b.start)) {
    if (longest && longest.end > row.start) { overlapIds.add(longest.id); overlapIds.add(row.id) }
    if (!longest || row.end > longest.end) longest = row
  }
  const results = (section === 'Pickleball' ? pickleball : sessions).filter(row => row.label.toLowerCase().includes(filter.toLowerCase()) && (!favourite || row.annotation?.favourite))
    .toSorted((a, b) => sort === 'Longest' ? minutes(b) - minutes(a) : sort === 'Oldest' ? a.start - b.start : b.start - a.start)
  const selection = sessions.filter(row => selected.includes(row.id))
  const summaryRows = Object.entries(daily)
  const steps = summaryRows.flatMap(([, row]) => row.steps ? [row.steps.value] : [])
  const totalMinutes = pickleball.reduce((sum, row) => sum + minutes(row), 0)
  const knownEnergy = pickleball.filter(row => workoutEnergy(row) != null)
  const totalEnergy = knownEnergy.reduce((sum, row) => sum + workoutEnergy(row)!, 0)
  const knownMinutes = knownEnergy.reduce((sum, row) => sum + minutes(row), 0)
  const pickleDates = groupBy(pickleball, row => localDay(row.start, settings.zone))
  const pbDays = new Set(pickleDates.keys())
  const workDates = new Set(sessions.map(row => localDay(row.start, settings.zone)))
  const pickleHeart = pickleball.flatMap(row => row.sample?.workout?.statistics.filter(stat => stat.type === 'HKQuantityTypeIdentifierHeartRate') ?? [])
  const avgHeart = pickleHeart.flatMap(stat => stat.average === undefined ? [] : [stat.average])
  const maxHeart = pickleHeart.flatMap(stat => stat.maximum === undefined ? [] : [stat.maximum])
  const coveredWithoutWorkouts = summaryRows.filter(([date, day]) => !workDates.has(date) && (day.active?.coverage ?? 0) >= .9 && (day.resting?.coverage ?? 0) >= .9)
  const average = (rows: number[]) => rows.length ? rows.reduce((sum, val) => sum + val / rows.length, 0) : null
  const sum = (rows: number[]) => rows.length ? rows.reduce((a, b) => a + b, 0) : null
  const totalDays = Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000) + 1
  const previousFrom = shiftDay(from, -totalDays)
  const previous = Object.entries(allDaily).filter(([date]) => date >= previousFrom && date < from)
  const previousSteps = previous.flatMap(([, row]) => row.steps ? [row.steps.value] : [])
  const goalVersions = goals.filter(row => row.metric === 'steps').toSorted((a, b) => b.date.localeCompare(a.date))
  const goalDays = summaryRows.flatMap(([date, day]) => {
    const goal = goalVersions.find(row => row.date <= date)
    return goal && day.steps ? [day.steps.value >= goal.value] : []
  })
  const weekdays = groupBy(summaryRows, ([date]) => new Date(date + 'T12:00:00Z').getUTCDay())
  const weekSeries = Array.from({ length: 7 }, (_, day) => {
    const rows = (weekdays.get(day) ?? []).flatMap(([, row]) => row.steps ? [row.steps.value] : [])
    const label = new Date(Date.UTC(2026, 0, 4 + day)).toLocaleDateString(undefined, { weekday: 'short', timeZone: 'UTC' })
    return { label, value: average(rows) }
  })
  const workload = groupBy(summaryRows, ([date]) => workloadWindow === 'month' ? date.slice(0, 7) :
    shiftDay(date, -((new Date(date + 'T12:00:00Z').getUTCDay() + 6) % 7)))
  const pickleTrend = [...workload].map(([label, days]) => {
    const values = days.flatMap(([date]) => (pickleDates.get(date) ?? []).map(minutes))
    return { label, value: sum(values) }
  })
  const { value: hourly } = useData(() => withCommittedSamples(db, visible => db.samples.where('[metric+start]').between(['steps', dayStart(date, settings.zone) - 86_400_000],
    ['steps', dayStart(shiftDay(date, 1), settings.zone)], true, false).filter(visible).limit(60_000).toArray()), [], [date, settings.zone])
  const hourFrom = dayStart(date, settings.zone)
  const hourThrough = dayStart(shiftDay(date, 1), settings.zone)
  const hours = []
  for (let at = hourFrom; at < hourThrough; at += 3_600_000) hours.push({ label: zonedTime(at, settings.zone), value: aggregateMetric(hourly, at, Math.min(at + 3_600_000, hourThrough), settings.priorities.steps ?? settings.priorities['*'])?.value })
  return <>
    <div className="page-heading"><h1>Fitness</h1><p>Explore activity, workouts and estimated expenditure.</p></div>
    <Range from={from} to={to} set={range} zone={settings.zone} earliest={earliest} />
    <div className="segmented">{['Workouts', 'Pickleball', 'Movement', 'Energy'].map(tab => <button key={tab} aria-pressed={section === tab}
      onClick={() => { setSection(tab); setFilter('') }}>{tab}</button>)}</div>
    {(section === 'Workouts' || section === 'Pickleball') && <>
      {section === 'Pickleball' && <><div className="grid three">
        <Tile label="Sessions" icon={<Activity />} tone="lime" value={pickleball.length || null} detail={pickleball.length ? pbDays.size + ' days with recorded sessions' : 'No recorded sessions'} />
        <Tile label="Recorded duration" icon={<Timer />} tone="lime" value={totalMinutes || null} unit="min" detail={pickleball.length ? format(totalMinutes / pickleball.length) + ' min per session · ' + format(pickleball.length * 7 / totalDays) + ' sessions per week' : undefined} />
        <Tile label="Active energy" icon={<Flame />} tone="coral" value={knownEnergy.length ? totalEnergy : null} unit="kcal"
          detail={knownEnergy.length + '/' + pickleball.length + ' sessions with energy · ' + format(knownMinutes ? totalEnergy / (knownMinutes / 60) : null) + ' kcal/h'} />
      </div><section className="card form-card"><h3>Pickleball workload</h3>
        <label>Group workload<select value={workloadWindow} onChange={event => setWorkloadWindow(event.target.value)}>
          <option value="week">Week</option><option value="month">Month</option></select></label>
        <Bars label="Recorded pickleball minutes" data={pickleTrend} />
        <p>{format(pickleball.length ? pickleball.reduce((max, row) => Math.max(max, minutes(row)), 0) : null)} min longest session · {pbDays.size} observed play days · {coveredWithoutWorkouts.length} covered days without a recorded workout.</p>
        <p>Mean recorded session HR {format(average(avgHeart))} bpm ({avgHeart.length}/{pickleball.length} sessions) · Highest recorded session HR {format(maxHeart.length ? Math.max(...maxHeart) : null)} bpm ({maxHeart.length}/{pickleball.length} sessions).</p>
        <p>Session details include source-matched heart rate, estimated zones and sleep ending on the workout date.</p></section></>}
      <section className="card form-card">
        <div className="section-head"><h2>Workout library</h2><button className="primary" onClick={quickWorkout}><Plus size={18} /> Workout</button></div>
        <div className="range"><label>Filter activity<input value={filter} onChange={event => setFilter(event.target.value)} /></label>
          <label>Sort<select value={sort} onChange={event => setSort(event.target.value)}>{['Latest','Oldest','Longest'].map(value => <option key={value}>{value}</option>)}</select></label>
          <label className="check"><input type="checkbox" checked={favourite} onChange={event => setFavourite(event.target.checked)} />Favourites only</label></div>
        <button disabled={selection.length < 2} onClick={() => setCompare(true)}>Compare selected ({selection.length})</button>
        {!results.length && <Empty>No recorded workouts match this period and filter.</Empty>}
        {results.map(row => {
          const overlap = overlapIds.has(row.id)
          const heart = row.sample?.workout?.statistics.find(stat => stat.type === 'HKQuantityTypeIdentifierHeartRate')
          return <div className="list-row" key={row.id}><div className="section-head"><strong>{row.label} {row.annotation?.favourite && '★'}</strong><button onClick={() => setDetail(row)}>Open workout</button></div>
            <span>{localDay(row.start, settings.zone)} · {format(minutes(row))} min · {row.sample?.source ?? 'Manual'}{overlap && ' · Overlaps another workout'}</span>
            <span>{format(workoutDistance(row))} km · {format(workoutEnergy(row))} active kcal · {format(row.sample?.workout?.totalKcal)} total kcal · {format(heart?.average)}/{format(heart?.maximum)} avg/max bpm</span>
            <label className="check"><input type="checkbox" checked={selected.includes(row.id)} onChange={event => setSelected(event.target.checked ? [...selected, row.id] : selected.filter(id => id !== row.id))} />Select {row.label} for comparison</label></div>
        })}
      </section>
    </>}
    {section === 'Movement' && <section className="card form-card">
      <h2>Steps and movement</h2>
      <Bars label="Recorded steps by date" data={summaryRows.map(([label, row]) => ({ label, value: row.steps?.value }))} />
      <p>{steps.length}/{totalDays} days with step data · Total {format(steps.length ? steps.reduce((a, b) => a + b, 0) : null, 0)} · Average {format(steps.length ? steps.reduce((a, b) => a + b, 0) / steps.length : null, 0)} · Best {format(steps.length ? Math.max(...steps) : null, 0)}</p>
      <p>Prior equal period mean {format(average(previousSteps), 0)} steps ({previousSteps.length}/{totalDays} days) · Step goal reached on {goalDays.filter(Boolean).length}/{goalDays.length} observed days with a goal.</p>
      <div className="calendar">{summaryRows.slice(-42).map(([label, row]) => {
        const target = goalVersions.find(goal => goal.date <= label)
        const hit = target && row.steps && row.steps.value >= target.value
        return <div key={label} className={hit ? 'complete' : row.steps ? 'partial' : ''} aria-label={label + ' ' + format(row.steps?.value, 0) + ' steps' + (hit ? ', goal reached' : '')}>{label.slice(5)}<small>{format(row.steps?.value, 0)}{hit ? ' ✓' : ''}</small></div>
      })}</div>
      <Bars label="Average steps by weekday" data={weekSeries} />
      <Bars label={'Hourly steps · ' + date} data={hours} />
      <MetricTable metrics={['steps','walkDistance','cycleDistance','flights','exercise','standHours','standMinutes','walkingSpeed','stepLength']} values={allDaily[date] ?? {}} units={settings.units} />
    </section>}
    {section === 'Energy' && <section className="card form-card">
      <h2>Energy expenditure</h2>
      <p>{date} · {energyCoverage(allDaily[date] ?? {}, date, localDay(Date.now(), settings.zone))}</p>
      <EnergyExplanation />
      <Bars label="Active energy · kcal" data={summaryRows.map(([label, row]) => ({ label, value: row.active?.value }))} />
      <Bars label="Resting energy · kcal" data={summaryRows.map(([label, row]) => ({ label, value: row.resting?.value }))} />
      <Bars label="Total energy burned · kcal" data={summaryRows.map(([label, row]) => ({ label, value: row.total?.value }))} />
      <p>Active energy on workout days {format(average(summaryRows.flatMap(([date, row]) => workDates.has(date) && row.active ? [row.active.value] : [])))} kcal · Covered days without workouts {format(average(coveredWithoutWorkouts.map(([, row]) => row.active.value)))} kcal.</p>
      <p>Prior equal period active energy mean {format(average(previous.flatMap(([, row]) => row.active ? [row.active.value] : [])))} kcal.</p>
      <MetricTable metrics={['active','resting','total']} values={allDaily[date] ?? {}} />
    </section>}
    {(section === 'Movement' || section === 'Energy') && <section className="card form-card">
      <h3>Compare with Apple Health or Fitness</h3><p>Enter the totals displayed by Apple for the selected day ({date}). Differences may reflect sources, coverage, units or Apple’s aggregation.</p>
      <div className="range"><label>Apple steps<input type="number" min="0" value={manualSteps} onChange={event => setManualSteps(event.target.value)} /></label>
        <label>Apple active kcal<input type="number" min="0" value={manualEnergy} onChange={event => setManualEnergy(event.target.value)} /></label></div>
      <p>VitaTrack − Apple · Steps {format(manualSteps && allDaily[date]?.steps ? allDaily[date].steps.value - Number(manualSteps) : null)} · Active kcal {format(manualEnergy && allDaily[date]?.active ? allDaily[date].active.value - Number(manualEnergy) : null)}</p>
    </section>}
    {detail && <WorkoutDetail session={detail} settings={settings} daily={allDaily} close={() => setDetail(undefined)} edit={() => { setEdit(detail); setDetail(undefined) }} />}
    {edit && <WorkoutEditor event={edit} settings={settings} date={date} close={() => setEdit(undefined)} />}
    {compare && <Modal title="Compare workouts" close={() => setCompare(false)}>
      <div className="table-scroll"><table><thead><tr><th>Workout</th><th>Duration</th><th>Active energy</th><th>Distance</th><th>Source</th></tr></thead><tbody>{selection.map(row => <tr key={row.id}>
        <th>{row.label} · {localDay(row.start, settings.zone)}</th><td>{format(minutes(row))} min</td><td>{format(workoutEnergy(row))} kcal</td>
        <td>{format(workoutDistance(row))} km</td><td>{row.sample?.source ?? 'Manual'}</td></tr>)}</tbody></table></div>
    </Modal>}
  </>
}
