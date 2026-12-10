import { useState } from 'react'
import { Archive, Shield, Target } from 'lucide-react'
import { dayStart, localDay, now, shiftDay, uid, validZone } from '../core/common'
import { assertNoPendingAppleSave, db, defaults, persistentStores, snapshot, withCommittedSamples } from '../core/db'
import { cumulative, metrics } from '../core/apple-map'
import { nutrientKeys } from '../core/nutrition'
import type { Settings as Preferences } from '../core/model'
import { ErrorNote, format, metricLabel, updateSettings, useData } from './shared'

export const cards: Record<string, string> = { activity: 'Activity goals', energy: 'Energy', nutrition: 'Nutrition', sleep: 'Sleep', heart: 'Heart', water: 'Hydration', workout: 'Latest workout' }
const healthMetrics = [...new Set([...Object.values(metrics).map(map => map[0]), 'sleep', 'standHour', 'workout', 'summary'])]
const goalKeys = ['steps','active','exercise', ...nutrientKeys]
export function Settings({ settings, backup, imports, demo, updateReady, applyUpdate }: {
  settings: Preferences; backup: () => void; imports: () => void; demo: () => void; updateReady: boolean; applyUpdate: () => void
}) {
  const [zone, setZone] = useState(settings.zone)
  const [priorityMetric, setPriorityMetric] = useState('*')
  const [priority, setPriority] = useState(settings.priorities['*']?.join('\n') ?? '')
  const [hrZones, setHRZones] = useState(settings.zones.join(', '))
  const [goal, setGoal] = useState('steps')
  const [amount, setAmount] = useState('')
  const [effective, setEffective] = useState(localDay(Date.now(), settings.zone))
  const [status, setStatus] = useState('')
  const [error, setError] = useState('')
  const [working, setWorking] = useState(false)
  const [confirm, setConfirm] = useState('')
  const [deleteMetric, setDeleteMetric] = useState('steps')
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const { value: goalHistory } = useData(() => db.goals.toArray(), [])
  const { value: sources } = useData(async () => [...new Set((await withCommittedSamples(db, visible => db.samples.filter(visible).limit(3000).toArray())).map(row => row.source))].sort(), [])
  async function run(task: () => Promise<void>, success = 'Saved on this device.') {
    setError(''); setStatus(''); setWorking(true)
    try { await task(); setStatus(success) }
    catch (error) { setError(error instanceof Error && error.name === 'Error' ? error.message : 'Unable to update local storage.') }
    finally { setWorking(false) }
  }
  const save = (changes: Partial<Preferences>) => void run(() => updateSettings(changes))
  const order = [...new Set([...settings.dashboard, ...defaults.dashboard])].filter(key => Object.hasOwn(cards, key))
  function move(index: number, offset: number) {
    const changed = [...order]
    const target = index + offset
    ;[changed[target], changed[index]] = [changed[index], changed[target]]
    save({ dashboard: changed })
  }
  return <>
    <div className="page-heading"><h1>Settings</h1><p>Customize VitaTrack and manage data on this device.</p></div>
    <div className="actions"><button className="primary" onClick={backup}><Archive size={18} /> Backup Centre</button><button onClick={imports}>Import Centre</button></div>
    <ErrorNote error={error} />{status && <p className="notice" role="status">{status}</p>}
    <section className="card form-card"><h2>Appearance and time</h2>
      <div className="range"><label>Theme<select aria-label="Theme" disabled={working} value={settings.theme} onChange={event => save({ theme: event.target.value as Preferences['theme'] })}>
        <option value="dark">Dark</option><option value="light">Light</option><option value="system">System</option></select></label>
        <label>Text size<select aria-label="Text size" disabled={working} value={settings.textSize} onChange={event => save({ textSize: Number(event.target.value) })}>
          {[90,100,110,125,150].map(value => <option value={value} key={value}>{value}%</option>)}</select></label>
        <label>Measurement display<select disabled={working} value={settings.units} onChange={event => save({ units: event.target.value as Preferences['units'] })}>
          <option value="metric">Metric</option><option value="imperial">Imperial</option></select></label></div>
      <form className="range" onSubmit={event => { event.preventDefault(); void run(async () => {
        if (!validZone(zone.trim())) throw new Error('Use an IANA time zone such as Asia/Manila or America/New_York.')
        await updateSettings({ zone: zone.trim() })
      }) }}><label>Time zone<input required value={zone} onChange={event => setZone(event.target.value)} /></label><button disabled={working}>Save time zone</button></form>
      <div className="range"><label>Preferred water source<select disabled={working} value={settings.hydration} onChange={event => save({ hydration: event.target.value as Preferences['hydration'] })}>
        <option value="diary">Nutrition diary</option><option value="apple">Apple Health</option></select></label>
        <label className="check"><input type="checkbox" disabled={working} checked={settings.bloodPressure} onChange={event => save({ bloodPressure: event.target.checked })} />Show blood pressure</label></div>
    </section>
    <section className="card form-card"><h2>Today cards</h2>
      {order.map((key, index) => <div className="setting-row" key={key}>
        <label className="check"><input type="checkbox" disabled={working} checked={!settings.hidden.includes(key)} onChange={event => save({ hidden: event.target.checked ? settings.hidden.filter(k => k !== key) : [...settings.hidden, key] })} />{cards[key]}</label>
        <div className="actions"><button aria-label={'Move ' + cards[key] + ' up'} disabled={index === 0 || working} onClick={() => move(index, -1)}>↑</button>
          <button aria-label={'Move ' + cards[key] + ' down'} disabled={index === order.length - 1 || working} onClick={() => move(index, 1)}>↓</button></div>
      </div>)}
    </section>
    <section className="card form-card"><h2><Target size={22} /> Goals and analysis</h2>
      <p>Goals are personal preferences. Each effective date preserves the previous goal history.</p>
      <form className="range" onSubmit={event => { event.preventDefault(); void run(async () => {
        const value = Number(amount)
        if (!Number.isFinite(value) || value <= 0) throw new Error('Enter a positive goal.')
        const id = goal + ':' + effective
        await db.transaction('rw', db.goals, db.audit, async () => {
          const prior = await db.goals.get(id)
          if (prior) await db.audit.add({ id: uid(), at: now(), item: id, action: 'goal edit', previous: prior })
          await db.goals.put({ id, metric: goal, date: effective, value, revision: (prior?.revision ?? 0) + 1 })
        })
      }) }}>
        <label>Goal metric<select value={goal} onChange={event => setGoal(event.target.value)}>{goalKeys.map(key => <option key={key} value={key}>{metricLabel(key)} ({key})</option>)}</select></label>
        <label>Target<input required type="number" min=".000001" value={amount} step="any" onChange={event => setAmount(event.target.value)} /></label>
        <label>Effective from<input required type="date" value={effective} onChange={event => setEffective(event.target.value)} /></label>
        <button disabled={working}>Save goal</button>
      </form>
      <details><summary>Goal history</summary>{goalHistory.filter(row => row.metric === goal).toSorted((a, b) => b.date.localeCompare(a.date)).map(row => <p key={row.id}>{row.date} · {format(row.value)} · Revision {row.revision}</p>)}</details>
      <form className="range" onSubmit={event => { event.preventDefault(); void run(async () => {
        const values = hrZones.trim() ? hrZones.split(',').map(value => Number(value.trim())) : []
        if (values.length > 9 || values.some((value, index) => !Number.isInteger(value) || value <= 0 || (index && value <= values[index - 1]))) throw new Error('Enter up to nine increasing BPM boundaries, separated by commas.')
        await updateSettings({ zones: values })
      }) }}><label>HR zone boundaries (BPM)<input value={hrZones} onChange={event => setHRZones(event.target.value)} placeholder="Comma-separated boundaries" /></label><button disabled={working}>Save zones</button></form>
      <div className="range"><label>Minimum aligned days<select disabled={working} value={settings.pairing} onChange={event => save({ pairing: Number(event.target.value) })}>
        {[14,21,30,60,90].map(n => <option key={n}>{n}</option>)}</select></label>
        <label>Backup reminder (days)<select disabled={working} value={settings.reminderDays} onChange={event => save({ reminderDays: Number(event.target.value) })}>
          {[7,14,30,60,90].map(n => <option key={n}>{n}</option>)}</select></label></div>
    </section>
    <section className="card form-card"><h2>Data-source priority</h2>
      <p>List sources in preferred order, one per line. Names are case-sensitive. Observed sources: {sources.length ? sources.join(', ') : 'none in the inspected records'}.</p>
      <form className="stack" onSubmit={event => { event.preventDefault(); save({ priorities: { ...settings.priorities, [priorityMetric]: [...new Set(priority.split('\n').map(s => s.trim()).filter(Boolean))] } }) }}>
        <label>Metric<select value={priorityMetric} onChange={event => { const key = event.target.value; setPriorityMetric(key); setPriority(settings.priorities[key]?.join('\n') ?? '') }}>
          <option value="*">Default priority</option>{[...new Set([...cumulative,...healthMetrics])].map(key => <option key={key} value={key}>{metricLabel(key)}</option>)}</select></label>
        <label>Preferred sources<textarea rows={3} value={priority} onChange={event => setPriority(event.target.value)} /></label><button disabled={working}>Save priority</button>
      </form>
    </section>
    <section className="card form-card"><h2><Shield size={22} /> Privacy and storage</h2>
      <p>VitaTrack stores health records in this browser’s IndexedDB and processes imports here. Clearing website data, changing origins or using a different browser context can isolate or erase records. Backups are encrypted. Live browser storage and local snapshots are readable to scripts on the same origin.</p>
      <p>GitHub Pages projects under the same account can share an origin. Use a dedicated trusted origin for sensitive use and trust whoever controls the published app and updates. Sending diary details to ChatGPT happens separately and is optional.</p>
      <form className="stack" onSubmit={event => { event.preventDefault(); if (!window.confirm('Delete this Apple Health metric for the selected date range? A local snapshot will be created first.')) return
        void run(async () => {
          await db.transaction('rw', [...persistentStores.map(name => db.table(name)), db.snapshots, db.journals], async () => {
            await assertNoPendingAppleSave(db)
            await snapshot(db)
            const count = await db.samples.where('[metric+start]').between([deleteMetric, dayStart(from, settings.zone)], [deleteMetric, dayStart(shiftDay(to, 1), settings.zone)], true, false).delete()
            await db.audit.add({ id: uid(), at: now(), item: deleteMetric, action: 'delete ' + count + ' records from ' + from + ' to ' + to })
          })
        }, 'Selected records deleted.')
      }}>
        <div className="range"><label>Delete Apple metric<select value={deleteMetric} onChange={event => setDeleteMetric(event.target.value)}>
          {healthMetrics.map(key => <option value={key} key={key}>{metricLabel(key)}</option>)}</select></label>
          <label>From<input required type="date" value={from} max={to || undefined} onChange={event => setFrom(event.target.value)} /></label>
          <label>Through<input required type="date" value={to} min={from || undefined} onChange={event => setTo(event.target.value)} /></label></div>
        <button className="danger" disabled={working || !from || !to || from > to}>Delete selected records</button>
      </form>
      <label>Type RESET to clear all VitaTrack records<input value={confirm} onChange={event => setConfirm(event.target.value)} /></label>
      <button className="danger" disabled={working || confirm !== 'RESET'} onClick={() => {
        if (!window.confirm('Permanently erase all VitaTrack records and local recovery snapshots in this browser?')) return
        void run(async () => {
          const tables = [...persistentStores.map(name => db.table(name)), db.snapshots, db.stage, db.journals]
          await db.transaction('rw', tables, async () => { for (const table of tables) await table.clear() })
          setConfirm('')
        }, 'Local VitaTrack data cleared.')
      }}>Reset VitaTrack</button>
    </section>
    <section className="card form-card"><h2>VitaTrack 1.0.0</h2>
      <p>To install on iPhone, open VitaTrack in Safari, choose Share, then Add to Home Screen. Confirm that your installed app can see your data and keep a verified external backup.</p>
      <p>Version 1 includes local Apple Health and nutrition imports, workout analytics, reports and encrypted portable backups.</p>
      <div className="actions"><button onClick={demo}>View synthetic demo</button>
        {updateReady && <button className="primary" onClick={applyUpdate}>Install available update</button>}</div>
    </section>
  </>
}
