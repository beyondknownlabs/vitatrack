import { useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { Activity, Archive, ArrowDownToLine, ArrowRight, CalendarDays, ChartNoAxesCombined, ChevronLeft, ChevronRight,
  Droplets, Dumbbell, FileJson2, Flame, Footprints, HeartPulse, House, LockKeyhole, Moon, Plus, Settings2, Utensils } from 'lucide-react'
import example from '../docs/nutrition-example-v1.json'
import { cleanupStages, db, defaults } from './core/db'
import { localDay, shiftDay } from './core/common'
import { subtotal } from './core/nutrition'
import type { Goal } from './core/model'
import { Fitness, WorkoutEditor } from './ui/fitness'
import { CheckInEditor, Health } from './ui/health'
import { Insights } from './ui/insights'
import { FoodEditor, Nutrition, WaterEditor } from './ui/nutrition'
import { cards, Settings } from './ui/settings'
import { dateLabel, ErrorNote, format, Modal, Tile, useDaily, useData } from './ui/shared'
import { BackupCentre, ImportCentre } from './ui/transfer'
import './style.css'

const tabs = [
  ['Today', House], ['Fitness', Dumbbell], ['Nutrition', Utensils], ['Health', HeartPulse], ['Insights', ChartNoAxesCombined],
] as const
type Tab = typeof tabs[number][0]
type Page = Tab | 'Settings' | 'Import' | 'Backup'
type Quick = 'menu' | 'food' | 'water' | 'workout' | 'checkin' | 'demo'

function GoalProgress({ metric, value, day, goals }: { metric: string; value?: number; day: string; goals: Goal[] }) {
  const goal = goals.filter(row => row.metric === metric && row.date <= day).toSorted((a, b) => b.date.localeCompare(a.date))[0]
  if (!goal) return null
  return <div className="goal-progress"><span>{format(value, 0)} / {format(goal.value, 0)} goal</span>
    {value !== undefined && <progress aria-label={metric + ' goal progress'} value={Math.min(value, goal.value)} max={goal.value} />}</div>
}

function App() {
  const { value: preferences, error: storageError } = useData(() => db.settings.get('preferences'), undefined)
  const settings = preferences ?? defaults
  const today = localDay(Date.now(), settings.zone)
  const [selected, setSelected] = useState('')
  const date = selected || today
  const [page, setPage] = useState<Page>('Today')
  const [quick, setQuick] = useState<Quick>()
  const [importKind, setImportKind] = useState('apple')
  const [period, setPeriod] = useState<[string, string]>()
  const [update, setUpdate] = useState<ServiceWorker>()
  const [notice, setNotice] = useState('')
  const [from, to] = period ?? [shiftDay(today, -6), today]
  const { value: info } = useData(async () => {
    const [apple, last, first, workout, imported, manual, notes, goals, items, nutritionDay] = await Promise.all([
      db.imports.filter(row => row.kind === 'apple' && row.through !== undefined).toArray(), db.imports.orderBy('at').last(),
      db.samples.orderBy('start').first(), db.samples.where('[metric+start]').between(['workout', -Infinity], ['workout', Infinity]).last(),
      db.samples.count(), db.workouts.filter(row => !row.deleted).toArray(), db.annotations.toArray(), db.goals.toArray(),
      db.items.where('date').equals(date).toArray(), db.days.get(date),
    ])
    return { through: apple.length ? Math.max(...apple.map(row => row.through!)) : undefined, last,
      first: first?.start, workout, imported, manual, notes, goals, items, nutritionDay }
  }, undefined, [date])
  const refresh = (info?.last?.id ?? '') + ':' + (info?.imported ?? 0)
  const selection = useDaily(date, date, settings, refresh.length ? hashRefresh(refresh) : 0)
  const span = Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000) + 1
  const analysisStart = span <= 3660 ? (['Insights','Fitness'].includes(page) ? shiftDay(from, -span) : from) : shiftDay(to, -3659)
  const analysis = useDaily(analysisStart, to, settings, hashRefresh(refresh))
  const periodDaily = Object.fromEntries(Object.entries(analysis.daily).filter(([key]) => key >= from && key <= to))
  const metrics = selection.daily[date] ?? {}
  const entries = info?.items.flatMap(item => item.entry && item.date === date ? [item.entry] : []) ?? []
  const latestManual = info?.manual.toSorted((a, b) => b.start - a.start)[0]
  const candidateWorkout = info?.workout
  const latestApple = info?.notes.find(note => note.id === candidateWorkout?.id)?.hidden ? undefined : candidateWorkout
  const workoutLabel = latestManual && (!latestApple || latestManual.start > latestApple.start) ? latestManual.label :
    info?.notes.find(note => note.id === latestApple?.id)?.label ?? latestApple?.workout?.label
  const waterDiary = subtotal(entries, 'waterMl')
  const lastSaved = settings.lastSaved ? Date.parse(settings.lastSaved) : 0
  const backupDue = Date.now() - lastSaved > settings.reminderDays * 86_400_000
  const open = (next: Page) => { setPage(next); window.scrollTo(0, 0) }
  const openImport = (kind: string) => { setImportKind(kind); open('Import'); void navigator.storage?.persist?.().catch(() => undefined) }
  const setRange = (a: string, b: string) => { setPeriod([a, b]); setSelected(b) }
  const earliest = info?.first === undefined ? undefined : localDay(info.first, settings.zone)
  useEffect(() => {
    document.documentElement.dataset.theme = settings.theme
    document.documentElement.dataset.text = String(settings.textSize)
  }, [settings.theme, settings.textSize])
  useEffect(() => {
    void cleanupStages(db).catch(() => setNotice('Unable to clear expired import staging. Check browser storage.'))
    if (!import.meta.env.PROD || !('serviceWorker' in navigator)) return
    let registration: ServiceWorkerRegistration | undefined
    const controller = navigator.serviceWorker.controller
    void navigator.serviceWorker.register(new URL('./sw.js', location.href)).then(reg => {
      registration = reg
      setUpdate(reg.waiting ?? undefined)
      reg.addEventListener('updatefound', () => {
        const worker = reg.installing
        worker?.addEventListener('statechange', () => {
          if (worker.state === 'installed' && controller) setUpdate(worker)
        })
      })
    }).catch(() => setNotice('Offline setup failed. VitaTrack can still run while this page is open.'))
    const checkUpdate = () => { if (document.visibilityState === 'visible') void registration?.update().catch(() => undefined) }
    document.addEventListener('visibilitychange', checkUpdate)
    return () => document.removeEventListener('visibilitychange', checkUpdate)
  }, [])
  const applyUpdate = () => {
    if (!update || !window.confirm('Install the update and reload this page? Save any open edits first.')) return
    update.addEventListener('statechange', () => { if (update.state === 'activated') location.reload() })
    update.postMessage('activate-update')
  }
  return <>
    <a className="skip-link" href="#main">Skip to content</a>
    <header className="topbar"><div className="shell topbar-inner">
      <button className="brand" aria-label="VitaTrack home" onClick={() => open('Today')}><span className="logo"><HeartPulse size={24} /></span><span>VitaTrack<small>Understand your health.</small></span></button>
      <div className="header-actions"><span className="privacy-chip"><LockKeyhole size={14} /> On this device</span>
        <button className="top-import" onClick={() => openImport('apple')} aria-label="Import Centre"><ArrowDownToLine size={18} /><span>Import Centre</span></button>
        <button className="icon-button" aria-label="Settings" onClick={() => open('Settings')}><Settings2 size={21} /></button></div>
    </div></header>
    <main className="shell main" id="main">
      <ErrorNote error={storageError || notice} />
      {['Today','Fitness','Nutrition','Health','Insights'].includes(page) && <div className="date-strip no-print">
        <div><CalendarDays size={17} /><span>{date === today ? 'Today' : 'Selected day'} · {dateLabel(date)}</span></div>
        <div className="actions small"><button className="icon-button" aria-label="Previous day" onClick={() => setSelected(shiftDay(date, -1))}><ChevronLeft size={20} /></button>
          <button className="icon-button" aria-label="Next day" onClick={() => setSelected(shiftDay(date, 1))}><ChevronRight size={20} /></button></div>
      </div>}
      {page === 'Today' && <>
        <div className="page-heading today-heading"><div><h1>Today</h1><p>Your activity, nutrition and health at a glance.</p></div>
          <button className="primary" onClick={() => setQuick('menu')}><Plus size={19} /> Quick log</button></div>
        {(!info?.imported && !entries.length && !info?.manual.length) ? <section className="welcome">
          <div className="welcome-content"><div className="welcome-icon"><HeartPulse size={26} /></div><h2>Start with your health data</h2>
            <p>Import an Apple Health export or add a nutrition diary. VitaTrack keeps your records and analysis in this browser.</p>
            <div className="actions"><button className="primary" onClick={() => openImport('apple')}><ArrowDownToLine size={18} /> Import Apple Health</button>
              <button onClick={() => openImport('nutrition')}><FileJson2 size={18} /> Import nutrition</button></div>
          </div>
          <div className="pulse-art" aria-hidden="true"><div className="pulse-orbit orbit-one" /><div className="pulse-orbit orbit-two" /><div className="pulse-orbit orbit-three" /><HeartPulse strokeWidth={1.3} /></div>
        </section> : <div className="notice status"><Activity size={18} /> <span>{date >= today ? 'Today’s records can be incomplete. ' : ''}Apple data through {info?.through ? new Date(info.through).toLocaleString() : 'unknown'} · Diary {info?.nutritionDay?.status ?? 'no coverage'}.</span></div>}
        <div className="section-head dashboard-title"><div><h2>Daily overview</h2><p>{dateLabel(date)} · {settings.zone}</p></div>
          <button onClick={() => open('Settings')}>Customize <ArrowRight size={16} /></button></div>
        <div className="grid three today-grid">{[...new Set([...settings.dashboard, ...defaults.dashboard])].filter(key => Object.hasOwn(cards, key) && !settings.hidden.includes(key)).map(key => {
          if (key === 'activity') return <Tile key={key} label="Steps" icon={<Footprints />} tone="lime" value={metrics.steps?.value} unit="steps"
            detail={metrics.steps ? metrics.steps.sources.join(', ') : undefined}>
            <GoalProgress metric="steps" value={metrics.steps?.value} day={date} goals={info?.goals ?? []} />
            <div className="tile-sub"><span>Exercise</span><strong>{format(metrics.exercise?.value)} min</strong></div>
            <GoalProgress metric="exercise" value={metrics.exercise?.value} day={date} goals={info?.goals ?? []} />
          </Tile>
          if (key === 'energy') return <Tile key={key} label="Active energy" icon={<Flame />} tone="coral" value={metrics.active?.value} unit="kcal"
            detail={metrics.active ? metrics.active.sources.join(', ') : undefined}>
            <GoalProgress metric="active" value={metrics.active?.value} day={date} goals={info?.goals ?? []} />
            <div className="tile-sub"><span>Total energy</span><strong>{format(metrics.total?.value)} kcal</strong></div></Tile>
          if (key === 'nutrition') return <Tile key={key} label="Nutrition" icon={<Utensils />} tone="amber" value={subtotal(entries, 'energyKcal').value} unit="kcal"
            detail={info?.nutritionDay?.status ? info.nutritionDay.status + ' diary' : undefined}>
            <div className="tile-sub"><span>Protein / Carbs / Fat</span><strong>{['proteinG','carbohydrateG','fatG'].map(metric => format(subtotal(entries, metric).value)).join(' / ')} g</strong></div></Tile>
          if (key === 'sleep') return <Tile key={key} label="Sleep" icon={<Moon />} tone="lavender" value={metrics.sleep?.value} unit="min" detail={metrics.sleep ? 'Wake-up day · ' + metrics.sleep.sources.join(', ') : undefined} />
          if (key === 'heart') return <Tile key={key} label="Resting heart rate" icon={<HeartPulse />} tone="rose" value={metrics.restingHR?.value} unit="bpm" detail={metrics.restingHR?.sources.join(', ')}>
            <div className="tile-sub"><span>HRV SDNN</span><strong>{format(metrics.hrv?.value)} ms</strong></div></Tile>
          if (key === 'water') return <Tile key={key} label="Hydration" icon={<Droplets />} tone="blue" unit="mL" value={settings.hydration === 'diary' ? waterDiary.value : metrics.water?.value}
            detail={settings.hydration === 'diary' ? 'Diary water · ' + waterDiary.known + '/' + waterDiary.total + ' entries with a value' : 'Preferred source · Apple Health'} />
          return <Tile key={key} label="Latest workout" icon={<Dumbbell />} tone="lime" value={workoutLabel} detail={workoutLabel ? 'Open Fitness to review your workouts' : undefined} />
        })}</div>
        <div className="grid two tools"><section className="card form-card"><h3><Archive size={20} /> Encrypted backup</h3>
          <p>{lastSaved ? 'Last confirmed saved ' + new Date(lastSaved).toLocaleDateString() : 'No external backup confirmed.'}{lastSaved && backupDue ? ' Backup reminder due.' : ''}</p>
          <button onClick={() => open('Backup')}>Backup Centre <ArrowRight size={17} /></button></section>
          <section className="card form-card"><h3><ChartNoAxesCombined size={20} /> Recent insights</h3>
            <p>{metrics.steps ? format(metrics.steps.value, 0) + ' recorded steps for the selected day.' : 'Insights use your recorded data as it becomes available.'}</p>
            <button onClick={() => open('Insights')}>View insights <ArrowRight size={17} /></button></section></div>
      </>}
      {page === 'Fitness' && <Fitness settings={settings} from={from} to={to} range={setRange} earliest={earliest} date={date}
        daily={periodDaily} allDaily={{ ...analysis.daily, ...selection.daily }} quickWorkout={() => setQuick('workout')} />}
      {page === 'Nutrition' && <Nutrition settings={settings} date={date} setDate={setSelected} daily={selection.daily}
        quickFood={() => setQuick('food')} importFood={() => openImport('nutrition')} />}
      {page === 'Health' && <Health date={date} settings={settings} daily={periodDaily} selected={selection.daily} from={from} to={to} range={setRange} earliest={earliest} checkin={() => setQuick('checkin')} />}
      {page === 'Insights' && <Insights daily={analysis.daily} from={from} to={to} range={setRange} earliest={earliest} settings={settings} through={info?.through} />}
      {page === 'Import' && <ImportCentre key={importKind} settings={settings} initial={importKind} backup={() => open('Backup')} />}
      {page === 'Backup' && <BackupCentre settings={settings} />}
      {page === 'Settings' && <Settings settings={settings} backup={() => open('Backup')} imports={() => openImport('apple')} updateReady={!!update} applyUpdate={applyUpdate} demo={() => setQuick('demo')} />}
      {['Fitness','Insights','Health'].includes(page) && analysis.status && <p className="notice" role="status">{analysis.status}</p>}
      {['Today','Nutrition','Health'].includes(page) && selection.status && <p className="muted" role="status">{selection.status}</p>}
      <footer className="footer no-print"><span><LockKeyhole size={14} /> Stored on this device</span><span>VitaTrack 1.0.0</span></footer>
    </main>
    <div className="bottom-shell"><nav className="shell bottom-nav" aria-label="Main navigation">{tabs.map(([name, Icon]) => <button key={name}
      aria-current={page === name ? 'page' : undefined} onClick={() => open(name)}><Icon size={21} /><span>{name}</span></button>)}
      <button className="nav-log" onClick={() => setQuick('menu')} aria-label="Quick log"><Plus size={22} /><span>Quick log</span></button>
    </nav></div>
    {quick === 'menu' && <Modal title="Quick log" close={() => setQuick(undefined)}>
      <div className="quick-grid"><button onClick={() => setQuick('food')}><Utensils /> Food or drink</button>
        <button onClick={() => setQuick('water')}><Droplets /> Water</button>
        <button onClick={() => setQuick('workout')}><Dumbbell /> Workout</button>
        <button onClick={() => setQuick('checkin')}><Activity /> Check-in</button></div>
    </Modal>}
    {quick === 'food' && <FoodEditor date={date} settings={settings} close={() => setQuick(undefined)} />}
    {quick === 'water' && <WaterEditor date={date} settings={settings} close={() => setQuick(undefined)} />}
    {quick === 'workout' && <WorkoutEditor settings={settings} date={date} close={() => setQuick(undefined)} />}
    {quick === 'checkin' && <CheckInEditor date={date} close={() => setQuick(undefined)} />}
    {quick === 'demo' && <Modal title="Synthetic diary demo" close={() => setQuick(undefined)}>
      <p>This separate demo uses the bundled fictional fixture. Closing it clears the demo view.</p>
      {example.days[0].entries.map(entry => <div className="list-row" key={entry.id}><strong>{entry.name}</strong><span>{entry.localTime} · {entry.nutrients.energyKcal} kcal · Synthetic example</span></div>)}
    </Modal>}
  </>
}

function hashRefresh(text: string) {
  return [...text].reduce((hash, ch) => (Math.imul(hash, 31) + ch.charCodeAt(0)) | 0, 0)
}
createRoot(document.getElementById('root')!).render(<App />)
