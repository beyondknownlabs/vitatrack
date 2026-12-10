import { useState, type FormEvent } from 'react'
import { Coffee, Droplets, Flame, Plus, Utensils, FileJson2, Bookmark } from 'lucide-react'
import diaryPrompt from '../../docs/ChatGPT-Nutrition-Diary-prompt.md?raw'
import { canonical, localDay, now, shiftDay, uid } from '../core/common'
import { db } from '../core/db'
import { commitNutrition, coreNutrients, entryIssues, envelope, exportDays, kinds, meals, nutrientKeys, planNutrition, recipeServing, scaleEntry, subtotal } from '../core/nutrition'
import { downloadText } from '../core/reports'
import type { DayMeta, Entry, Favourite, Item, Recipe, Settings } from '../core/model'
import { chartKind, nutrientUnit } from '../core/chart'
import { Chart } from './chart'
import { StatCard } from './stat-card'
import { energyCoverage, groupBy, type Daily } from '../core/aggregate'
import { askPlaintext, Empty, ErrorNote, format, metricLabel, Modal, Range, Tile, useData } from './shared'

export const emptyNutrients = () => Object.fromEntries(coreNutrients.map(key => [key, null]))
const optionalNumber = (value: string) => value === '' ? undefined : Number(value)
const errorText = (error: unknown) => error instanceof Error && error.name === 'Error' ? error.message : 'Unable to save this diary change.'

export function foodTemplate(name = '', kind = 'food'): Entry {
  return { id: uid(), revision: 1, meal: kind === 'beverage' ? 'drink' : 'other', localTime: null, name, kind,
    quantity: { amount: null, unit: 'serving', confidence: 'unknown' }, nutrients: emptyNutrients(),
    estimationMethod: 'user_report', confidence: 'unknown', sources: [{ kind: 'user_report', title: 'Manually reported' }] }
}

async function saveEntries(settings: Settings, date: string, entries: Entry[], deletedEntries: { id: string; revision: number }[] = [], expected?: Item) {
  const current = await db.days.get(date)
  const value = envelope([{ ...(current ?? { date, revision: 1, status: 'partial' }), entries, deletedEntries }], settings.zone)
  const preview = await planNutrition(db, value)
  if (expected && canonical(preview.rows[0]?.current) !== canonical(expected)) throw new Error('This entry changed. Reopen it before editing.')
  const conflicts = preview.rows.some(row => row.status === 'conflict' || row.status === 'stale')
  if (conflicts) throw new Error('One or more entries changed. Refresh the diary and retry.')
  await commitNutrition(db, value, preview, { useIncoming: [], restore: entries.map(entry => entry.id), keepComplete: false })
}

export function WaterEditor({ date, settings, close }: { date: string; settings: Settings; close: () => void }) {
  const [day, setDay] = useState(date)
  const [time, setTime] = useState('')
  const [amount, setAmount] = useState('')
  const [error, setError] = useState('')
  const [working, setWorking] = useState(false)
  async function save(event: FormEvent) {
    event.preventDefault()
    setWorking(true); setError('')
    try {
      const volume = Number(amount)
      if (!Number.isFinite(volume) || volume <= 0) throw new Error('Enter the millilitres of plain water consumed.')
      const entry = foodTemplate('Plain water', 'beverage')
      const current = await db.items.where('date').equals(day).toArray()
      if (time && current.some(item => item.entry?.localTime?.slice(0, 5) === time &&
          item.entry.name.toLowerCase() === 'plain water' && item.entry.quantity.volumeMl === volume) &&
          !window.confirm('A plain-water log at this time has the same volume. Log another drink anyway?')) return
      await saveEntries(settings, day, [{
        ...entry, localTime: time || null,
        quantity: { amount: volume, volumeMl: volume, unit: 'mL', confidence: 'reported' },
        nutrients: { energyKcal: 0, proteinG: 0, carbohydrateG: 0, fatG: 0, waterMl: volume, caffeineMg: 0, alcoholG: 0 },
      }])
      close()
    } catch (error) { setError(errorText(error)) }
    finally { setWorking(false) }
  }
  return <Modal title="Log plain water" close={close} locked={working}>
    <form className="stack" onSubmit={event => void save(event)}>
      <label>Amount (mL)<input required type="number" min=".01" step="any" inputMode="decimal" value={amount} onChange={event => setAmount(event.target.value)} /></label>
      <div className="range"><label>Date<input required type="date" value={day} onChange={event => setDay(event.target.value)} /></label>
        <label>Time (optional)<input type="time" value={time} onChange={event => setTime(event.target.value)} /></label></div>
      <p>{settings.hydration === 'apple' ? 'Apple Health is the preferred source for the Today tile. This water log goes to the diary only.' :
        'This water log goes to the diary. Today uses the diary water value and keeps Apple Health water separate.'}</p>
      <ErrorNote error={error} /><button className="primary" disabled={working}>Save water log</button>
    </form>
  </Modal>
}

export function FoodEditor({ date, settings, existing, seed, close, saveDraft }: {
  date: string; settings: Settings; existing?: Item; seed?: Entry; close: () => void; saveDraft?: (entry: Entry) => void
}) {
  const [entry, setEntry] = useState(() => existing?.entry ?? seed ?? foodTemplate())
  const [day, setDay] = useState(date)
  const [error, setError] = useState('')
  const [working, setWorking] = useState(false)
  const [nutrient, setNutrient] = useState('energyKcal')
  const [copied, setCopied] = useState(false)
  const field = <K extends keyof Entry,>(key: K, value: Entry[K]) => setEntry(previous => ({ ...previous, [key]: value }))
  const quantity = (key: string, value: string | number | null | undefined) =>
    setEntry(previous => ({ ...previous, quantity: { ...previous.quantity, [key]: value } }))
  async function submit(event: FormEvent) {
    event.preventDefault()
    setError('')
    setWorking(true)
    try {
      const updated = { ...entry, name: entry.name.trim(), revision: existing ? existing.revision + 1 : 1 }
      const issues = entryIssues(updated)
      if (issues.length) throw new Error(issues.join(' · '))
      if (saveDraft) saveDraft(updated)
      else await saveEntries(settings, day, [updated], [], existing)
      close()
    } catch (error) { setError(errorText(error)) }
    finally { setWorking(false) }
  }
  const setNutrientAmount = (key: string, input: string) => field('nutrients', { ...entry.nutrients, [key]: optionalNumber(input) ?? null })
  return <Modal title={saveDraft ? 'Add recipe ingredient' : existing ? 'Edit diary entry' : 'Log food or drink'} close={close} locked={working}>
    <form className="stack" onSubmit={event => void submit(event)}>
      {!saveDraft && <div className="range"><label>Date<input required type="date" value={day} onChange={event => setDay(event.target.value)} /></label>
        <label>Time (optional)<input type="time" value={entry.localTime ?? ''} onChange={event => field('localTime', event.target.value || null)} /></label></div>}
      <label>Name<input required maxLength={300} value={entry.name} onChange={event => field('name', event.target.value)} /></label>
      <div className="range"><label>Kind<select value={entry.kind} onChange={event => field('kind', event.target.value)}>{kinds.map(kind => <option key={kind}>{kind}</option>)}</select></label>
        <label>Meal<select value={entry.meal} onChange={event => field('meal', event.target.value)}>{meals.map(meal => <option key={meal}>{meal}</option>)}</select></label>
        <label>Meal ID (optional)<input maxLength={128} value={entry.mealId ?? ''} onChange={event => field('mealId', event.target.value || undefined)} /></label></div>
      <div className="range"><label>Amount<input type="number" step="any" min="0.000001" value={entry.quantity.amount ?? ''} onChange={event => quantity('amount', optionalNumber(event.target.value) ?? null)} /></label>
        <label>Unit<input required maxLength={64} value={entry.quantity.unit} onChange={event => quantity('unit', event.target.value)} /></label>
        <label>Portion confidence<select value={entry.quantity.confidence} onChange={event => quantity('confidence', event.target.value)}>
          {['unknown', 'reported', 'measured', 'estimated'].map(value => <option key={value}>{value}</option>)}</select></label>
        <label>Mass (g)<input type="number" min="0" step="any" value={entry.quantity.massG ?? ''} onChange={event => quantity('massG', optionalNumber(event.target.value))} /></label>
        <label>Beverage volume (mL)<input type="number" min="0" step="any" value={entry.quantity.volumeMl ?? ''} onChange={event => quantity('volumeMl', optionalNumber(event.target.value))} /></label></div>
      {existing?.entry?.quantity.amount != null && existing.entry.quantity.unit === entry.quantity.unit && entry.quantity.amount != null &&
        <button type="button" onClick={() => {
          const scaled = scaleEntry(existing.entry!, entry.quantity.amount!)
          setEntry({ ...entry, quantity: scaled.quantity, nutrients: scaled.nutrients, notes: scaled.notes })
        }}>Scale from original serving</button>}
      <label>Brand or preparation<input value={entry.quantity.description ?? ''} onChange={event => quantity('description', event.target.value || undefined)} /></label>
      <fieldset><legend>Consumed-portion nutrients</legend><p>Leave unknown values blank. Enter 0 for a known zero.</p>
        <div className="range">{[...coreNutrients, 'fiberG', 'waterMl', 'caffeineMg', 'alcoholG'].map(key => <label key={key}>{metricLabel(key)}
          <input min="0" step="any" type="number" value={entry.nutrients[key] ?? ''} onChange={event => setNutrientAmount(key, event.target.value)} /></label>)}</div>
        <details><summary>All nutrients and provenance</summary><div className="range">
          <label>Nutrient<select value={nutrient} onChange={event => setNutrient(event.target.value)}>{nutrientKeys.map(key => <option key={key} value={key}>{key}</option>)}</select></label>
          <label>Value<input min="0" step="any" type="number" value={entry.nutrients[nutrient] ?? ''} onChange={event => setNutrientAmount(nutrient, event.target.value)} /></label>
          <label>Provenance method<input value={entry.nutrientOverrides?.[nutrient]?.method ?? ''} onChange={event => {
            const overrides = { ...entry.nutrientOverrides }
            if (event.target.value.trim()) overrides[nutrient] = { ...overrides[nutrient], method: event.target.value }
            else delete overrides[nutrient]
            field('nutrientOverrides', overrides)
          }} /></label>
        </div></details>
      </fieldset>
      <div className="range"><label>Estimate method<select value={entry.estimationMethod} onChange={event => field('estimationMethod', event.target.value)}>
        {['label_scaled','database_scaled','recipe_calculation','restaurant_data','rough_estimate','user_report','mixed','unknown'].map(value => <option key={value}>{value}</option>)}</select></label>
        <label>Confidence<select value={entry.confidence} onChange={event => field('confidence', event.target.value)}>
          {['high','medium','low','unknown'].map(value => <option key={value}>{value}</option>)}</select></label>
        <label>Primary source<input value={entry.sources[0]?.title ?? ''} onChange={event => field('sources',
          [{ ...entry.sources[0], kind: entry.sources[0]?.kind ?? 'user_report', title: event.target.value }, ...entry.sources.slice(1)])} /></label></div>
      <label>Notes<textarea rows={2} value={entry.notes ?? ''} onChange={event => field('notes', event.target.value || undefined)} /></label>
      {!saveDraft && <button type="button" onClick={() => void navigator.clipboard.writeText(
        'Estimate the nutrients of this consumed portion. State assumptions and sources and leave unsupported values unknown. Use the VitaTrack nutrition v1 schema. Food: ' +
        entry.name + '. Amount: ' + (entry.quantity.amount ?? 'unknown') + ' ' + entry.quantity.unit + '. Preparation: ' +
        (entry.quantity.description ?? 'unknown') + '.'
      ).then(() => setCopied(true)).catch(() => setError('Clipboard unavailable.'))}>Copy a nutrition estimate request</button>}
      {copied && <p role="status">Estimate request copied.</p>}
      <ErrorNote error={error} />
      <div className="actions"><button className="primary" disabled={working} type="submit">Save {saveDraft ? 'ingredient' : 'entry'}</button><button type="button" onClick={close} disabled={working}>Cancel</button></div>
    </form>
  </Modal>
}

function Recipes({ settings, date }: { settings: Settings; date: string }) {
  const { value: revisions } = useData(() => db.recipes.toArray(), [])
  const { value: favourites } = useData(() => db.favourites.toArray(), [])
  const recipes = [...new Map(revisions.toSorted((a, b) => a.revision - b.revision).map(recipe => [recipe.id, recipe])).values()].filter(recipe => !recipe.deleted)
  const [draft, setDraft] = useState<Recipe>()
  const [ingredient, setIngredient] = useState(false)
  const [chosen, setChosen] = useState<Recipe>()
  const [servings, setServings] = useState('1')
  const [log, setLog] = useState<Entry>()
  const [error, setError] = useState('')
  async function save(recipe: Recipe) {
    setError('')
    try {
      const revisions = await db.recipes.where('id').equals(recipe.id).toArray()
      const revision = Math.max(0, ...revisions.map(row => row.revision)) + 1
      if (revision !== recipe.revision) throw new Error('This recipe changed. Reopen it before saving.')
      await db.recipes.add({ ...recipe, storageKey: recipe.id + ':' + revision } as Recipe)
      setDraft(undefined)
    } catch (error) { setError(errorText(error)) }
  }
  async function logMeal(favourite: Favourite) {
    setError('')
    try {
      const mealId = uid()
      await saveEntries(settings, date, favourite.entries.map(entry => ({ ...entry, id: uid(), revision: 1, localTime: null, mealId })))
    } catch (error) { setError(errorText(error)) }
  }
  return <section className="card form-card">
    <div className="section-head"><h2>Recipes and favourites</h2><button onClick={() => setDraft({ id: uid(), revision: 1, name: '', servings: 1, ingredients: [] })}><Plus size={17} /> Recipe</button></div>
    {!recipes.length && !favourites.some(row => !row.deleted) && <Empty>Save frequently used foods or meals from your timeline, or build a recipe from ingredient portions.</Empty>}
    {recipes.map(recipe => <div className="list-row" key={recipe.id}><strong>{recipe.name} · {recipe.servings} servings</strong>
      <span>{recipe.ingredients.length} ingredients · Revision {recipe.revision}</span>
      <div className="actions"><button onClick={() => { setChosen(recipe); setServings('1') }}>Log serving</button>
        <button onClick={() => setDraft({ ...recipe, revision: recipe.revision + 1 })}>Edit</button>
        <button onClick={() => { if (window.confirm('Remove this recipe from the library?')) void save({ ...recipe, deleted: true, revision: recipe.revision + 1 }) }}>Remove</button></div>
    </div>)}
    {favourites.filter(row => !row.deleted).map(favourite => <div className="list-row" key={favourite.id}><strong><Bookmark size={14} /> {favourite.name}</strong>
      <div className="actions"><button onClick={() => {
        if (favourite.entries.length === 1) setLog({ ...favourite.entries[0], id: uid(), revision: 1, mealId: undefined, localTime: null })
        else if (window.confirm('Log the saved portions on ' + date + ' with unknown times?')) void logMeal(favourite)
      }}>Log {favourite.entries.length === 1 ? 'food' : 'meal'}</button>
      <button onClick={() => { if (window.confirm('Remove this favourite?')) void db.favourites.update(favourite.id, { deleted: true, revision: favourite.revision + 1 }).catch(error => setError(errorText(error))) }}>Remove</button></div>
    </div>)}
    <ErrorNote error={error} />
    {draft && !ingredient && <Modal title="Recipe" close={() => setDraft(undefined)}>
      <form className="stack" onSubmit={event => { event.preventDefault(); if (draft.ingredients.length) void save(draft) }}>
        <label>Name<input required value={draft.name} onChange={event => setDraft({ ...draft, name: event.target.value })} /></label>
        <label>Servings in cooked yield<input required type="number" min=".000001" step="any" value={draft.servings || ''} onChange={event => setDraft({ ...draft, servings: Number(event.target.value) })} /></label>
        <label>Yield and cooking notes<textarea value={draft.notes ?? ''} onChange={event => setDraft({ ...draft, notes: event.target.value })} /></label>
        {draft.ingredients.map(entry => <div className="list-row" key={entry.id}>{entry.name} · {entry.quantity.amount ?? 'unknown'} {entry.quantity.unit}
          <button type="button" onClick={() => setDraft({ ...draft, ingredients: draft.ingredients.filter(row => row.id !== entry.id) })}>Remove ingredient</button></div>)}
        <button type="button" onClick={() => setIngredient(true)}>Add ingredient</button>
        <ErrorNote error={error} />
        <button className="primary" disabled={!draft.ingredients.length} type="submit">Save recipe revision</button>
      </form>
    </Modal>}
    {draft && ingredient && <FoodEditor date={date} settings={settings} close={() => setIngredient(false)}
      saveDraft={entry => setDraft({ ...draft, ingredients: [...draft.ingredients, entry] })} />}
    {chosen && <Modal title={'Log ' + chosen.name} close={() => setChosen(undefined)}>
      <form className="stack" onSubmit={event => { event.preventDefault(); try { setLog(recipeServing(chosen, Number(servings))); setChosen(undefined) } catch (error) { setError(errorText(error)) } }}>
        <p>Serving calculation uses the reported cooked yield and known ingredient amounts. Unknown nutrients stay unknown.</p>
        <label>Servings eaten<input required type="number" min=".000001" step="any" value={servings} onChange={event => setServings(event.target.value)} /></label>
        <button className="primary">Review serving</button>
      </form>
    </Modal>}
    {log && <FoodEditor seed={log} date={date} settings={settings} close={() => setLog(undefined)} />}
  </section>
}

export function Nutrition({ settings, date, setDate, daily, importFood, quickFood }: {
  settings: Settings; date: string; setDate: (date: string) => void; daily: Daily; importFood: () => void; quickFood: () => void
}) {
  const month = date.slice(0, 7)
  const first = month + '-01'
  const last = shiftDay(first, 32).slice(0, 7) + '-01'
  const { value: diary } = useData(async () => ({
    days: await db.days.where('date').between(first, last, true, false).toArray(),
    items: await db.items.where('date').between(first, last, true, false).toArray(),
  }), { days: [], items: [] } as { days: DayMeta[]; items: Item[] }, [first, last])
  const { value: goals } = useData(() => db.goals.toArray(), [])
  const meta = diary.days.find(day => day.date === date)
  const active = diary.items.filter(item => item.date === date && item.entry)
  const entries = active.flatMap(item => item.entry ? [item.entry] : [])
  const [editing, setEditing] = useState<Item>()
  const [undo, setUndo] = useState<Item>()
  const [error, setError] = useState('')
  const [dateFrom, setDateFrom] = useState('')
  const [dateTo, setDateTo] = useState('')
  const [trend, setTrend] = useState('energyKcal')
  const [completeOnly, setCompleteOnly] = useState(true)
  const [status, setStatus] = useState('')
  const [notes, setNotes] = useState(false)
  const [draft, setDraft] = useState('')
  const beverage = entries.filter(entry => entry.kind === 'beverage')
  const fluid = beverage.reduce((result, entry) => {
    const volume = entry.quantity.volumeMl
    return volume == null ? result : { total: (result.total ?? 0) + volume, known: result.known + 1 }
  }, { total: null as number | null, known: 0 })
  const plain = beverage.filter(entry => /^(?:plain |drinking |tap |still |bottled )?water$/i.test(entry.name.trim()))
  const plainWater = subtotal(plain, 'waterMl')
  const calories = subtotal(entries, 'energyKcal')
  const expenditure = daily[date]?.total
  const expenditureCoverage = energyCoverage(daily[date] ?? {}, date, localDay(Date.now(), settings.zone))
  const enough = meta?.status === 'complete' && expenditureCoverage === 'Complete daily coverage' && calories.known === entries.length
  const dates: string[] = []
  for (let day = first; day < last; day = shiftDay(day, 1)) dates.push(day)
  const [trendRange, setTrendRange] = useState<[string, string]>()
  const [trendFrom, trendTo] = trendRange ?? [shiftDay(date, -6), date]
  const { value: trendEarliest } = useData(async () => (await db.days.orderBy('date').first())?.date, undefined)
  const { value: trendData } = useData(async () => ({
    days: await db.days.where('date').between(trendFrom, trendTo, true, true).toArray(),
    items: await db.items.where('date').between(trendFrom, trendTo, true, true).toArray(),
  }), { days: [], items: [] } as { days: DayMeta[]; items: Item[] }, [trendFrom, trendTo])
  const trendDays = new Map(trendData.days.map(day => [day.date, day.status]))
  const trendItems = groupBy(trendData.items, item => item.date)
  const dailyTrend = []
  for (let day = trendFrom; day <= trendTo; day = shiftDay(day, 1)) {
    const status = trendDays.get(day)
    const recorded = (trendItems.get(day) ?? []).flatMap(row => row.entry ? [row.entry] : [])
    const value = completeOnly && status !== 'complete' ? null : subtotal(recorded, trend).value
    dailyTrend.push({ label: day, value, partial: value !== null && status !== 'complete' })
  }
  const knownTrend = dailyTrend.flatMap(row => row.value === null ? [] : [row.value])
  const trendTotal = knownTrend.reduce((sum, n) => sum + n, 0)
  const groups = new Map<string, Item[]>()
  for (const item of active.toSorted((a, b) => (a.entry?.localTime ?? '99').localeCompare(b.entry?.localTime ?? '99'))) {
    const key = item.entry?.mealId ?? item.entry!.meal
    groups.set(key, [...(groups.get(key) ?? []), item])
  }
  async function changeDay(status: DayMeta['status'], dayNotes = meta?.notes) {
    setError('')
    try {
      await db.transaction('rw', db.days, db.audit, async () => {
        const current = await db.days.get(date)
        if (canonical(current) !== canonical(meta)) throw new Error('This diary day changed. Review it again.')
        if (current) await db.audit.add({ id: uid(), at: now(), action: 'day edit', item: date, previous: current })
        await db.days.put({ ...meta, date, revision: (meta?.revision ?? 0) + 1, status, notes: dayNotes })
      })
    } catch (error) { setError(errorText(error)) }
  }
  async function doWork(task: () => Promise<void>) {
    setError('')
    setStatus('')
    try { await task() } catch (error) { setError(errorText(error)) }
  }
  const saveFavourite = (entries: Entry[], name: string) => doWork(async () => {
    await db.favourites.add({ id: uid(), revision: 1, entries, name }); setStatus('Saved to favourites.')
  })
  const timed = entries.flatMap(entry => entry.localTime ? [entry.localTime] : []).sort()
  return <>
    <div className="page-heading"><h1>Nutrition</h1><p>Meals, nutrients and hydration in one diary.</p></div>
    <div className="actions"><button className="primary" onClick={quickFood}><Plus size={19} /> Log food</button>
      <button onClick={importFood}><FileJson2 size={18} /> Import JSON</button>
      <label className="inline-label">Diary day<input type="date" value={date} onChange={event => event.target.value && setDate(event.target.value)} /></label></div>
    <div className="grid three">
      <Tile label="Calories consumed" icon={<Flame size={19} />} tone="amber" value={calories.value} unit="kcal" detail={calories.known + '/' + calories.total + ' entries with energy'} />
      <Tile label="Beverage volume" icon={<Droplets size={19} />} tone="blue" value={fluid.total} unit="mL" detail={fluid.known + '/' + beverage.length + ' drinks with volume'} />
      <Tile label="Caffeine" icon={<Coffee size={19} />} tone="coral" value={subtotal(entries, 'caffeineMg').value} unit="mg" />
    </div>
    <section className="card form-card">
      <div className="section-head"><h2>Meal timeline</h2><span className="pill">{meta?.status ?? 'No diary'}</span></div>
      <p>{timed.length ? 'First reported time ' + timed[0] + ' · Last ' + timed.at(-1) : 'Meal times remain unknown until entered.'}</p>
      <div className="actions"><button onClick={() => {
        if (meta?.status === 'complete' || window.confirm('Confirm that you recorded your full intake for this date?')) void changeDay(meta?.status === 'complete' ? 'partial' : 'complete')
      }}>{meta?.status === 'complete' ? 'Reopen day' : 'Mark day complete'}</button>
      <button onClick={() => { setNotes(true); setDraft(meta?.notes ?? '') }}>Day notes</button>
      {undo?.entry && <button onClick={() => void doWork(async () => {
        await saveEntries(settings, undo.date, [{ ...undo.entry!, revision: undo.revision + 2 }]); setUndo(undefined)
      })}>Undo deletion</button>}</div>
      {meta?.notes && <p>{meta.notes}</p>}
      <ErrorNote error={error} />
      {status && <p role="status">{status}</p>}
      {!active.length && <Empty>Log a food or drink, or import a diary to start your timeline.</Empty>}
      {[...groups].map(([key, items]) => <div className="meal-group" key={key}>
        <div className="section-head"><h3><Utensils size={17} /> {items[0].entry?.meal}</h3>
          {items.length > 1 && <button onClick={() => void saveFavourite(items.map(row => row.entry!), items[0].entry!.meal + ' meal')}>Favourite meal</button>}</div>
        {items.map(item => <div className="list-row" key={item.id}><strong>{item.entry!.name}</strong>
          <span>{item.entry?.localTime ?? 'Time unknown'} · {item.entry?.kind} · {format(item.entry?.quantity.amount)} {item.entry?.quantity.unit} · {format(item.entry?.nutrients.energyKcal)} kcal</span>
          <span>{item.entry?.estimationMethod} · {item.entry?.confidence} confidence · {item.entry?.sources.map(source => source.title).join(', ')}</span>
          {item.entry?.notes && <span>{item.entry.notes}</span>}
          <div className="actions"><button onClick={() => setEditing(item)}>Edit</button>
            <button onClick={() => void saveFavourite([item.entry!], item.entry!.name)}>Favourite</button>
            <button onClick={() => { if (window.confirm('Delete this entry?')) void doWork(async () => {
              await saveEntries(settings, date, [], [{ id: item.id, revision: item.revision + 1 }], item); setUndo(item)
            }) }}>Delete</button></div></div>)}
      </div>)}
    </section>
    <section className="card form-card">
      <h2>Nutrients and energy</h2>
      <p>Coverage is the share of entries with a known value. It does not estimate the share of intake. Plain-water nutrient subtotal {format(plainWater.value)} mL.</p>
      <p>Hydration source preference: {settings.hydration === 'diary' ? 'Diary water nutrient' : 'Apple Health water'}. The sources are shown separately.</p>
      <p>Recorded expenditure {format(expenditure?.value)} kcal · {enough ? 'Estimated balance' : 'Provisional balance'} {format(calories.value == null || !expenditure ? null : calories.value - expenditure.value)} kcal</p>
      {meta?.reportedTotals && <details><summary>Reported totals from the imported diary</summary><pre>{JSON.stringify(meta.reportedTotals, null, 2)}</pre></details>}
      <details open><summary>Macronutrients and micronutrients</summary><div className="table-scroll">
        <table><thead><tr><th>Nutrient (canonical unit)</th><th>Known subtotal</th><th>Coverage</th><th>Goal</th></tr></thead><tbody>
          {nutrientKeys.map(key => {
            const total = subtotal(entries, key)
            const goal = goals.filter(goal => goal.metric === key && goal.date <= date).toSorted((a, b) => b.date.localeCompare(a.date))[0]
            return <tr key={key}><th scope="row">{key}</th><td>{format(total.value)}</td><td>{total.known}/{total.total}</td>
              <td>{goal ? format(goal.value) + (total.value === null ? '' : ' · ' + format(total.value / goal.value * 100, 0) + '% known') : '—'}</td></tr>
          })}
        </tbody></table>
      </div></details>
    </section>
    <section className="card form-card">
      <h2>Diary calendar</h2><p>Partial and complete labels describe the diary, with coverage shown separately.</p>
      <div className="calendar">{dates.map(day => {
        const status = diary.days.find(row => row.date === day)?.status
        const rows = diary.items.flatMap(row => row.date === day && row.entry ? [row.entry] : [])
        const known = subtotal(rows, 'energyKcal').known
        return <button key={day} className={status ?? ''} aria-pressed={day === date} aria-label={day + ', ' + (status ?? 'no diary') + ', ' + known + ' of ' + rows.length + ' with calories'} onClick={() => setDate(day)}>
          {Number(day.slice(-2))}<small>{status === 'complete' ? 'C' : status === 'partial' ? 'P' : '—'}</small></button>
      })}</div>
      <div className="range"><label>Trend nutrient<select value={trend} onChange={event => setTrend(event.target.value)}>{nutrientKeys.map(key => <option key={key} value={key}>{metricLabel(key)}</option>)}</select></label>
        <label className="check"><input type="checkbox" checked={completeOnly} onChange={event => setCompleteOnly(event.target.checked)} />Complete days only</label></div>
      <Range from={trendFrom} to={trendTo} set={(from, to) => setTrendRange([from, to])}
        zone={settings.zone} earliest={trendEarliest} />
      <Chart kind={chartKind(trend)} unit={nutrientUnit(trend)} label={metricLabel(trend) + ' · recorded subtotal'} data={dailyTrend} />
      <div className="stat-grid">
        <StatCard label="Days with eligible data" value={knownTrend.length + ' / ' + dailyTrend.length} />
        <StatCard label="Recorded total" value={knownTrend.length ? format(trendTotal) + ' ' + nutrientUnit(trend) : '—'} />
        <StatCard label="Daily average" value={knownTrend.length ? format(trendTotal / knownTrend.length) + ' ' + nutrientUnit(trend) : '—'} />
      </div>
    </section>
    <Recipes date={date} settings={settings} />
    <section className="card form-card">
      <h2>Diary interchange</h2>
      <div className="range"><label>Export from<input type="date" value={dateFrom || date} onChange={event => setDateFrom(event.target.value)} /></label>
        <label>Through<input type="date" min={dateFrom || date} value={dateTo || date} onChange={event => setDateTo(event.target.value)} /></label></div>
      <div className="actions"><button onClick={() => {
        if (askPlaintext()) void doWork(async () => {
          const result = await exportDays(db, settings.zone, dateFrom || date, dateTo || date)
          downloadText(JSON.stringify(result, null, 2), 'vitatrack-nutrition-' + (dateFrom || date) + ((dateTo || date) !== (dateFrom || date) ? '--' + (dateTo || date) : '') + '.json')
        })
      }}>Export diary JSON</button>
      <button onClick={() => void doWork(async () => { await navigator.clipboard.writeText(diaryPrompt); setStatus('ChatGPT diary instructions copied.') })}>Copy ChatGPT instructions</button>
      <a href="./nutrition-schema-v1.json" download>Download official schema</a></div>
      <p>Sending food information to ChatGPT is a separate, optional action outside VitaTrack’s local privacy boundary.</p>
      <ErrorNote error={error} />{status && <p role="status">{status}</p>}
    </section>
    {editing && <FoodEditor date={date} settings={settings} existing={editing} close={() => setEditing(undefined)} />}
    {notes && <Modal title="Diary day notes" close={() => setNotes(false)}><div className="stack">
      <label>Notes<textarea value={draft} onChange={event => setDraft(event.target.value)} /></label>
      <button className="primary" onClick={() => { void changeDay(meta?.status ?? 'partial', draft); setNotes(false) }}>Save notes</button></div></Modal>}
  </>
}
