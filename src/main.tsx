import { useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { Activity, Archive, ArrowDownToLine, ArrowRight, CalendarDays, ChartNoAxesCombined, ChevronLeft, ChevronRight,
  Droplets, Dumbbell, FileJson2, HeartPulse, House, LockKeyhole, Moon, Plus, Settings2, Utensils } from 'lucide-react'
import example from '../docs/nutrition-example-v1.json'
import { cleanupStages, db, defaults, withCommittedSamples } from './core/db'
import { localDay, shiftDay } from './core/common'
import { energyCoverage } from './core/aggregate'
import { comparisonDates } from './core/period'
import { subtotal } from './core/nutrition'
import type { Goal } from './core/model'
import { AppleDataDates, AppleQuality, EnergyExplanation } from './ui/apple-quality'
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
type Page = Tab | 'Settings' | 'Import' | 'Backup' | 'Apple Quality'
type Quick = 'menu' | 'food' | 'water' | 'workout' | 'checkin' | 'demo'

function ActivityCard({ day, goals, metrics, showEnergy }: {
  day: string; goals: Goal[]; metrics: Record<string, { value: number } | undefined>; showEnergy: boolean
}) {
  const items = [
    { key: 'active', label: 'Active energy', unit: 'kcal', color: 'rose', radius: 49 },
    { key: 'steps', label: 'Steps', unit: '', color: 'lime', radius: 36 },
    { key: 'exercise', label: 'Exercise', unit: 'min', color: 'blue', radius: 23 },
  ].filter(item => showEnergy || item.key !== 'active').map(item => ({
    ...item, value: metrics[item.key]?.value,
    goal: goals.filter(goal => goal.metric === item.key && goal.date <= day)
      .toSorted((a, b) => b.date.localeCompare(a.date))[0]?.value,
  }))
  const hasMeasurement = items.some(item => item.value !== undefined)
  const hasRing = items.some(item => item.value !== undefined && item.goal)
  return <section className="card activity-card">
    <h2>Daily activity</h2>
    <div className="activity-layout">
      {hasRing ? <svg className="activity-rings" width="112" height="112" viewBox="0 0 112 112" role="img" aria-label="Activity goal rings">
        {items.filter(item => item.goal && item.value !== undefined).map(({ key, value, goal, color, radius }) => <g key={key} className={'ring-' + color}>
          <circle className="ring-track" cx="56" cy="56" r={radius} />
          {goal && value != null && value > 0 &&
            <circle className="ring-value" cx="56" cy="56" r={radius} pathLength={100}
              strokeDasharray={Math.min(100, value / goal * 100) + ' 100'} transform="rotate(-90 56 56)" />}
        </g>)}
      </svg> : <p className="metric-goal">{hasMeasurement ? 'Set goals with measurements in Settings to see progress rings.' : 'No activity measurements for this day.'}</p>}
      <dl className="activity-metrics">{items.map(({ key, label, unit, value, goal, color }) =>
        <div key={key} className={'ring-' + color}><dt>{label}</dt>
          <dd>{format(value, 0)}{value != null && unit && <> <small>{unit}</small></>}</dd>
          {goal != null && <span className="metric-goal">Goal {format(goal, 0)} {unit}</span>}
        </div>)}</dl>
    </div>
  </section>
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
    const [apple, last, [first, workout, imported, latestMeasurement], manual, notes, goals, items, nutritionDay, firstDiary, firstCheckIn] = await Promise.all([
      db.imports.orderBy('at').reverse().filter(row => row.kind === 'apple').toArray(), db.imports.orderBy('at').last(),
      page === 'Import' ? [undefined, undefined, 0, undefined] as const : withCommittedSamples(db, visible => Promise.all([
        db.samples.orderBy('start').filter(visible).first(),
        db.samples.where('[metric+start]').between(['workout', -Infinity], ['workout', Infinity]).filter(visible).last(),
        db.samples.count(),
        db.samples.orderBy('end').filter(row => visible(row) && !row.summary).last(),
      ])),
      db.workouts.filter(row => !row.deleted).toArray(), db.annotations.toArray(), db.goals.toArray(),
      db.items.where('date').equals(date).toArray(), db.days.get(date),
      db.days.orderBy('date').first(), db.checkins.orderBy('date').filter(row => !row.deleted).first(),
    ])
    return { through: latestMeasurement?.end, appleImports: apple.length, appleDuplicates: apple.reduce((sum, row) => sum + row.skipped, 0),
      lastAppleAt: apple[0]?.at, last,
      first: first?.start, workout, imported, manual, notes, goals, items, nutritionDay, firstDiary: firstDiary?.date, firstCheckIn: firstCheckIn?.date }
  }, undefined, [date, page === 'Import'])
  const { value: savingApple } = useData(() => db.journals.where('status').anyOf('committing', 'discarding').count(), 0)
  const refresh = (info?.last?.id ?? '') + ':' + (savingApple ? 'pending' : info?.imported ?? 0)
  const selection = useDaily(date, date, settings, hashRefresh(refresh), page === 'Apple Quality')
  const appleStart = info?.first === undefined ? undefined : localDay(info.first, settings.zone)
  const suggestedStart = ['Insights', 'Fitness'].includes(page) ? comparisonDates(from, to, today).previousStart : from
  const analysisStart = appleStart && suggestedStart < appleStart && suggestedStart < from ?
    (appleStart < from ? appleStart : from) : suggestedStart
  const periodPage = ['Fitness', 'Health', 'Insights'].includes(page)
  const analysis = useDaily(periodPage ? analysisStart : date, periodPage ? to : date, settings, hashRefresh(refresh))
  const periodDaily = Object.fromEntries(Object.entries(analysis.daily).filter(([key]) => key >= from && key <= to))
  const metrics = selection.daily[date] ?? {}
  const entries = info?.items.flatMap(item => item.entry && item.date === date ? [item.entry] : []) ?? []
  const latestManual = info?.manual.toSorted((a, b) => b.start - a.start)[0]
  const candidateWorkout = info?.workout
  const latestApple = info?.notes.find(note => note.id === candidateWorkout?.id)?.hidden ? undefined : candidateWorkout
  const workoutLabel = latestManual && (!latestApple || latestManual.start > latestApple.start) ? latestManual.label :
    info?.notes.find(note => note.id === latestApple?.id)?.label ?? latestApple?.workout?.label
  const waterDiary = subtotal(entries, 'waterMl')
  const dashboard = [...new Set([...settings.dashboard, ...defaults.dashboard])]
    .filter(key => Object.hasOwn(cards, key) && !settings.hidden.includes(key))
  const showEnergy = dashboard.includes('energy')
  const showNutrition = dashboard.includes('nutrition')
  const intake = subtotal(entries, 'energyKcal')
  const burned = metrics.total?.value
  const balance = intake.value == null || burned == null ? null : intake.value - burned
  const coverage = energyCoverage(metrics, date, today)
  const diaryStatus = info?.nutritionDay?.date === date ? info.nutritionDay.status : undefined
  const sleepMinutes = metrics.sleep?.value == null ? null : Math.round(metrics.sleep.value)
  const needsImport = info?.first === undefined && !entries.length && !info?.manual.length
  const lastSaved = settings.lastSaved ? Date.parse(settings.lastSaved) : 0
  const backupDue = Date.now() - lastSaved > settings.reminderDays * 86_400_000
  const open = (next: Page) => { setPage(next); window.scrollTo(0, 0) }
  const openImport = (kind: string) => { setImportKind(kind); open('Import'); void navigator.storage?.persist?.().catch(() => undefined) }
  const setRange = (a: string, b: string) => { setPeriod([a, b]); setSelected(b) }
  const earliestManual = info?.manual.reduce<number | undefined>((start, row) => Math.min(start ?? Infinity, row.start), undefined)
  const manualStart = earliestManual === undefined ? undefined : localDay(earliestManual, settings.zone)
  const earliest = [appleStart, page === 'Health' ? info?.firstCheckIn : manualStart,
    ...(page === 'Insights' ? [info?.firstDiary, info?.firstCheckIn] : [])].filter((day): day is string => day !== undefined).sort()[0]
  useEffect(() => {
    document.documentElement.dataset.theme = settings.theme
    document.documentElement.dataset.text = String(settings.textSize)
  }, [settings.theme, settings.textSize])
  useEffect(() => {
    void cleanupStages(db).catch(() => setNotice('Unable to clear expired import staging. Check browser storage.'))
    if (!import.meta.env.PROD || !('serviceWorker' in navigator)) return
    let registration: ServiceWorkerRegistration | undefined
    const controller = navigator.serviceWorker.controller
    void navigator.serviceWorker.register(new URL('./sw.js', location.href), { updateViaCache: 'none' }).then(reg => {
      registration = reg
      setUpdate(reg.waiting ?? undefined)
      const trackInstallation = () => {
        const worker = reg.installing
        worker?.addEventListener('statechange', () => {
          if (worker.state === 'installed' && controller) setUpdate(worker)
        })
      }
      trackInstallation()
      reg.addEventListener('updatefound', trackInstallation)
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
        <div className="page-heading today-heading"><div><h1>Today</h1><p>Understand your health.</p></div>
          <button className="primary" onClick={() => setQuick('menu')}><Plus size={19} /> Quick log</button></div>
        <div className="grid three today-grid">{dashboard.map(key => {
          if (key === 'activity') return <ActivityCard key={key} day={date} goals={info?.goals ?? []} metrics={metrics} showEnergy={showEnergy} />
          if (key === 'energy' && showNutrition) return null
          if (key === 'energy' || key === 'nutrition') return <section key={key} className="card nutrition-summary">
            <h2><Utensils size={20} /> {key === 'energy' ? 'Energy' : showEnergy ? 'Nutrition & energy' : 'Nutrition'}</h2>
            <dl className="nutrition-totals">
              {showNutrition && <div className="consumed"><dt>Consumed</dt><dd>{format(intake.value, 0)}{intake.value != null && ' kcal'}</dd></div>}
              {showEnergy && <><div><dt>Total energy burned</dt><dd>{format(burned, 0)}{burned != null && ' kcal'}</dd></div>
                <div><dt>Active energy</dt><dd>{format(metrics.active?.value, 0)}{metrics.active && ' kcal'}</dd></div>
                <div><dt>Resting energy</dt><dd>{format(metrics.resting?.value, 0)}{metrics.resting && ' kcal'}</dd></div></>}
            </dl>
            {showEnergy && <div className="energy-coverage">
              <span className="pill">{coverage}</span>
              {coverage === 'Partial day' && <p>Today’s values reflect measurements recorded so far.</p>}
              {coverage === 'Daily coverage unverified' && <p>The total uses the records available for this date.</p>}
              <EnergyExplanation />
            </div>}
            {showNutrition && showEnergy && <div className="energy-balance">
              <span>{coverage === 'Complete daily coverage' && diaryStatus === 'complete' && intake.known === intake.total ? 'Estimated energy balance' : 'Provisional energy balance'}</span>
              <strong>{format(balance, 0)}{balance != null && ' kcal'}</strong>
            </div>}
            {showNutrition && <dl className="nutrition-macros">
              {([['Protein', 'proteinG', 'blue'], ['Carbs', 'carbohydrateG', 'amber'], ['Fat', 'fatG', 'lavender']] as const).map(([label, nutrient, color]) => {
                const value = subtotal(entries, nutrient).value
                return <div key={nutrient} className={'macro-' + color}><dt>{label}</dt><dd>{format(value)}{value != null && ' g'}</dd></div>
              })}
            </dl>}
          </section>
          if (key === 'sleep') return <Tile key={key} label="Sleep" icon={<Moon />} tone="lavender"
            value={sleepMinutes == null ? null : Math.floor(sleepMinutes / 60) + 'h ' + sleepMinutes % 60 + 'm'} />
          if (key === 'heart') return <div key={key} className="heart-tiles">
            <Tile label="Resting HR" icon={<HeartPulse />} tone="rose" value={metrics.restingHR?.value} unit="bpm" />
            <Tile label="HRV" icon={<Activity />} tone="blue" value={metrics.hrv?.value} unit="ms" detail={metrics.hrv ? 'SDNN' : undefined} />
          </div>
          if (key === 'water') return <Tile key={key} label="Hydration" icon={<Droplets />} tone="blue" unit="mL" value={settings.hydration === 'diary' ? waterDiary.value : metrics.water?.value}
            detail={settings.hydration === 'diary' ? 'Diary water · ' + waterDiary.known + '/' + waterDiary.total + ' entries with a value' : 'Preferred source · Apple Health'} />
          return <Tile key={key} label="Latest workout" icon={<Dumbbell />} tone="lime" value={workoutLabel} detail={workoutLabel ? 'Open Fitness to review your workouts' : undefined} />
        })}</div>
        {needsImport ? <section className="card form-card today-import">
          <h3>Connect your records</h3>
          <div className="actions">
            <button onClick={() => openImport('apple')}><ArrowDownToLine size={18} /> Import Apple Health</button>
            <button onClick={() => openImport('nutrition')}><FileJson2 size={18} /> Import nutrition</button>
          </div>
        </section> : <p className="today-coverage">Diary {diaryStatus ?? 'no coverage'}.</p>}
        <section className="card form-card">
          <h3><HeartPulse size={20} /> Apple Health data</h3>
          <AppleDataDates lastImportAt={info?.lastAppleAt} latestMeasurement={info?.through} zone={settings.zone} />
          <button onClick={() => open('Apple Quality')}>Apple Health Data Quality <ArrowRight size={17} /></button>
        </section>
        <div className="grid two tools"><section className="card form-card"><h3><Archive size={20} /> Encrypted backup</h3>
          <p>{lastSaved ? 'Last confirmed saved ' + new Date(lastSaved).toLocaleDateString() : 'No external backup confirmed.'}{lastSaved && backupDue ? ' Backup reminder due.' : ''}</p>
          <button onClick={() => open('Backup')}>Backup Centre <ArrowRight size={17} /></button></section>
          <section className="card form-card"><h3><ChartNoAxesCombined size={20} /> Recent insights</h3>
            <p>{metrics.steps ? format(metrics.steps.value, 0) + ' recorded steps for the selected day.' : 'Insights use your recorded data as it becomes available.'}</p>
            <button onClick={() => open('Insights')}>View insights <ArrowRight size={17} /></button></section></div>
      </>}
      {page === 'Fitness' && <Fitness settings={settings} from={from} to={to} range={setRange} earliest={earliest} date={date}
        daily={periodDaily} allDaily={{ ...analysis.daily, ...selection.daily }} quickWorkout={() => setQuick('workout')} configureGoals={() => open('Settings')} />}
      {page === 'Nutrition' && <Nutrition settings={settings} date={date} setDate={setSelected} daily={selection.daily}
        quickFood={() => setQuick('food')} importFood={() => openImport('nutrition')} />}
      {page === 'Health' && <Health date={date} settings={settings} daily={periodDaily} selected={selection.daily} from={from} to={to} range={setRange} earliest={earliest} checkin={() => setQuick('checkin')} />}
      {page === 'Insights' && <Insights daily={analysis.daily} from={from} to={to} range={setRange} earliest={earliest} settings={settings} through={info?.through} />}
      {page === 'Import' && <ImportCentre key={importKind} settings={settings} initial={importKind} backup={() => open('Backup')} quality={() => open('Apple Quality')} />}
      {page === 'Apple Quality' && <AppleQuality date={date} today={today} zone={settings.zone} setDate={setSelected}
        quality={selection.quality} values={metrics} status={selection.status} imports={info?.appleImports ?? 0}
        duplicates={info?.appleDuplicates ?? 0} lastImportAt={info?.lastAppleAt} latestMeasurement={info?.through} back={() => openImport('apple')} />}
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
