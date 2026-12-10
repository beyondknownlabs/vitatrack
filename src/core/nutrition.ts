import schema from '../../docs/nutrition-schema-v1.json'
import { canonical, MAX_REVISION, now, uid, validZone } from './common'
import type { VitaDB } from './db'
import { validate, validateDay, validateEntry, validateTombstone } from './generated/nutrition.js'
import type { Day, DayMeta, Entry, Envelope, Item, Nutrients, Recipe } from './model'

export const nutrientKeys = Object.keys(schema.$defs.nutrients.properties)
export const coreNutrients = schema.$defs.nutrients.required
export const meals = schema.$defs.entry.properties.meal.enum
export const kinds = schema.$defs.entry.properties.kind.enum
export const MAX_NUTRITION_SIZE = 8 * 1024 * 1024

export function envelope(days: Day[], timeZone: string): Envelope {
  return { format: 'vitatrack.nutrition', schemaVersion: '1.0.0', exportId: uid(), exportedAt: now(), timeZone, source: 'vitatrack', days }
}

export function entryIssues(entry: unknown) {
  if (!validateEntry(entry)) return (validateEntry.errors ?? []).slice(0, 12).map(error => (error.instancePath || '/') + ' ' + error.message)
  const typed = entry as Entry
  const issues: string[] = []
  if (!typed.name.trim() || !typed.quantity.unit.trim()) issues.push('Name and portion unit must contain text.')
  for (const [key, override] of Object.entries(typed.nutrientOverrides ?? {})) {
    if (override.sourceIndex !== undefined && override.sourceIndex >= typed.sources.length) issues.push(key + ' sourceIndex is out of bounds.')
  }
  return issues
}

export function parseNutrition(input: string): { value: Envelope; rejected: string[] } {
  if (new TextEncoder().encode(input).length > MAX_NUTRITION_SIZE) throw new Error('Nutrition imports are limited to 8 MiB.')
  const clean = input.trim().replace(/^```(?:json)?\s*\r?\n([\s\S]*?)\r?\n```$/i, '$1')
  let parsed: Envelope
  try { parsed = JSON.parse(clean) } catch { throw new Error('Invalid JSON. Copy the complete export or select its JSON file.') }
  if (!parsed || typeof parsed !== 'object' || parsed.format !== 'vitatrack.nutrition' || parsed.schemaVersion !== '1.0.0') {
    throw new Error('Use a vitatrack.nutrition 1.0.0 export with the bundled schema.')
  }
  if (!Array.isArray(parsed.days) || !parsed.days.length || parsed.days.length > 3660) throw new Error('Provide between 1 and 3,660 diary days.')
  const dates = new Set<string>()
  const ids = new Set<string>()
  const rejected: string[] = []
  const days = parsed.days.map((day, index) => {
    if (!day || !Array.isArray(day.entries) || !Array.isArray(day.deletedEntries) ||
        !validateDay({ ...day, entries: [], deletedEntries: [] })) throw new Error('Invalid day metadata at day ' + (index + 1) + '.')
    if (dates.has(day.date)) throw new Error('Each day must appear only once in an export.')
    dates.add(day.date)
    function unique(item: { id: string }) {
      if (!item || typeof item.id !== 'string') return
      if (ids.has(item.id)) throw new Error('An item ID appears more than once in this export.')
      ids.add(item.id)
    }
    const entries = day.entries.filter((entry, index) => {
      unique(entry)
      const issues = entryIssues(entry)
      if (issues.length) rejected.push(day.date + ' entry ' + (index + 1) + ' ' + issues.join(' · '))
      return issues.length === 0
    })
    const deletedEntries = day.deletedEntries.filter((item, index) => {
      unique(item)
      if (validateTombstone(item)) return true
      rejected.push(day.date + ' deletion ' + (index + 1) + ' is invalid.')
      return false
    })
    return { ...day, ...(entries.length !== day.entries.length || deletedEntries.length !== day.deletedEntries.length
      ? { status: 'partial' as const } : {}), entries, deletedEntries }
  })
  const value = { ...parsed, days }
  if (!validate(value)) throw new Error((validate.errors ?? []).slice(0, 8).map(error => (error.instancePath || '/') + ' ' + error.message).join(' · '))
  if (!validZone(value.timeZone)) throw new Error('The timeZone must be a valid IANA time zone.')
  return { value, rejected }
}

export type Status = 'new' | 'identical' | 'update' | 'stale' | 'conflict' | 'deletion' | 'restore'
export interface ItemChange { incoming: Item; current?: Item; status: Status; possibleDuplicate: boolean }
export interface DayChange { incoming: DayMeta; current?: DayMeta; status: Status }
export interface NutritionPreview { rows: ItemChange[]; days: DayChange[]; completeDays: string[]; warnings: string[] }

function compare<T extends { revision: number }>(incoming: T, current?: T): Status {
  if (!current) return 'new'
  if (incoming.revision < current.revision) return 'stale'
  if (incoming.revision > current.revision) return 'update'
  return canonical(incoming) === canonical(current) ? 'identical' : 'conflict'
}

function similarity(item: Item) {
  const e = item.entry
  return e?.localTime && e.quantity.amount !== null ? canonical([
    item.date, e.localTime.slice(0, 5), e.name.trim().toLowerCase(), e.quantity.amount, e.quantity.unit.toLowerCase(),
  ]) : undefined
}

export async function planNutrition(database: VitaDB, value: Envelope): Promise<NutritionPreview> {
  const rows: ItemChange[] = []
  const days: DayChange[] = []
  const completeDays = new Set<string>()
  const warnings: string[] = []
  for (const day of value.days) {
    const { entries, deletedEntries, ...incoming } = day
    const current = await database.days.get(day.date)
    const status = compare(incoming, current)
    days.push({ incoming, current, status })
    if (incoming.status === 'complete' && status !== 'stale' && status !== 'identical') completeDays.add(day.date)
    const items: Item[] = [
      ...entries.map(entry => ({ id: entry.id, date: day.date, revision: entry.revision, entry })),
      ...deletedEntries.map(deleted => ({ id: deleted.id, date: day.date, revision: deleted.revision, deleted })),
    ]
    const [existing, localItems] = await Promise.all([
      database.items.bulkGet(items.map(item => item.id)), database.items.where('date').equals(day.date).toArray(),
    ])
    const candidates = new Map<string, Set<string>>()
    for (const item of [...localItems, ...items]) {
      const key = similarity(item)
      if (!key) continue
      if (!candidates.has(key)) candidates.set(key, new Set())
      candidates.get(key)!.add(item.id)
    }
    for (const [index, incomingItem] of items.entries()) {
      const prior = existing[index]
      let result = compare(incomingItem, prior)
      if (incomingItem.deleted && (result === 'new' || result === 'update')) result = 'deletion'
      if (incomingItem.entry && prior?.deleted && result === 'update') result = 'restore'
      const key = similarity(incomingItem)
      rows.push({ incoming: incomingItem, current: prior, status: result, possibleDuplicate: key ? candidates.get(key)!.size > 1 : false })
      if (result !== 'identical' && result !== 'stale') {
        if (current?.status === 'complete') completeDays.add(day.date)
        if (prior && prior.date !== day.date && (await database.days.get(prior.date))?.status === 'complete') completeDays.add(prior.date)
      }
      const n = incomingItem.entry?.nutrients
      if (n && n.energyKcal != null && n.carbohydrateG != null && n.proteinG != null && n.fatG != null) {
        const estimate = n.carbohydrateG * 4 + n.proteinG * 4 + n.fatG * 9 + (n.alcoholG ?? 0) * 7
        if (Math.abs(estimate - n.energyKcal) > Math.max(50, n.energyKcal * 0.2)) warnings.push(day.date + ' has an item with a material energy-to-macro difference.')
      }
    }
    for (const [key, value] of Object.entries(day.reportedTotals ?? {})) {
      const computed = subtotal(entries, key)
      if (value != null && computed.value != null && Math.abs(value - computed.value) > Math.max(0.05, Math.abs(value) * 0.01)) {
        warnings.push(day.date + ' reported ' + key + ' differs from the imported item subtotal.')
      }
    }
  }
  return { rows, days, completeDays: [...completeDays].sort(), warnings: [...new Set(warnings)] }
}

export interface Decisions { useIncoming: string[]; restore: string[]; keepComplete: boolean; skip?: string[] }
export async function commitNutrition(database: VitaDB, value: Envelope, expected: NutritionPreview, decisions: Decisions, kind: 'nutrition' | 'restore' = 'nutrition') {
  return database.transaction('rw', database.items, database.days, database.imports, database.audit, async () => {
    const preview = await planNutrition(database, value)
    if (canonical(preview) !== canonical(expected)) throw new Error('The diary changed. Refresh the import preview before confirming.')
    const choose = new Set(decisions.useIncoming)
    const restore = new Set(decisions.restore)
    const skip = new Set(decisions.skip)
    const touched = new Set<string>()
    let added = 0
    for (const row of preview.rows) {
      const { incoming, current, status } = row
      if (skip.has(incoming.id) || status === 'stale' || status === 'identical') continue
      if (status === 'conflict' && (!choose.has('item:' + incoming.id) || incoming.revision === MAX_REVISION)) continue
      if (incoming.entry && current?.deleted && !restore.has(incoming.id)) continue
      const revision = incoming.revision + (status === 'conflict' ? 1 : 0)
      const replacement: Item = incoming.entry
        ? { ...incoming, revision, entry: { ...incoming.entry, revision } }
        : { ...incoming, revision, deleted: { ...incoming.deleted, revision } }
      if (current) await database.audit.add({ id: uid(), at: now(), item: incoming.id, action: status, previous: current })
      await database.items.put(replacement)
      touched.add(incoming.date)
      if (current) touched.add(current.date)
      added++
    }
    for (const row of preview.days) {
      const { incoming, current, status } = row
      if (status === 'identical' || status === 'stale' ||
          (status === 'conflict' && (!choose.has('day:' + incoming.date) || incoming.revision === MAX_REVISION))) continue
      let meta = { ...incoming, revision: incoming.revision + (status === 'conflict' ? 1 : 0) }
      if (meta.status === 'complete' && !decisions.keepComplete) {
        if (meta.revision === MAX_REVISION) throw new Error('This day has reached the maximum revision.')
        meta = { ...meta, status: 'partial', revision: meta.revision + 1 }
      }
      if (current) await database.audit.add({ id: uid(), at: now(), item: incoming.date, action: 'day ' + status, previous: current })
      await database.days.put(meta)
    }
    if (!decisions.keepComplete) for (const date of touched) {
      const day = await database.days.get(date)
      if (day?.status === 'complete') {
        if (day.revision === MAX_REVISION) throw new Error('This day has reached the maximum revision.')
        await database.audit.add({ id: uid(), at: now(), item: date, action: 'day reopened', previous: day })
        await database.days.put({ ...day, revision: day.revision + 1, status: 'partial' })
      }
    }
    await database.imports.add({ id: uid(), at: now(), kind, added, skipped: preview.rows.length - added })
    return added
  })
}

export async function exportDays(database: VitaDB, zone: string, from: string, to: string) {
  return database.transaction('r', database.days, database.items, async () => {
    const days = await database.days.where('date').between(from, to, true, true).toArray()
    const items = await database.items.where('date').between(from, to, true, true).toArray()
    const grouped = new Map(days.map(day => [day.date, { ...day, entries: [] as Entry[], deletedEntries: [] as Day['deletedEntries'] }]))
    for (const item of items) {
      if (!grouped.has(item.date)) grouped.set(item.date, { date: item.date, revision: 1, status: 'partial', entries: [], deletedEntries: [] })
      const target = grouped.get(item.date)!
      if (item.entry) target.entries.push(item.entry)
      else target.deletedEntries.push(item.deleted)
    }
    if (!grouped.size) throw new Error('There are no diary days in this range.')
    return envelope([...grouped.values()].sort((a, b) => a.date.localeCompare(b.date)), zone)
  })
}

export function subtotal(entries: Entry[], nutrient: string) {
  let value = 0
  let known = 0
  for (const entry of entries) {
    const amount = entry.nutrients[nutrient]
    if (amount == null) continue
    known++
    value += amount
  }
  return { value: known && Number.isFinite(value) ? value : null, known, total: entries.length }
}

export function scaleEntry(entry: Entry, amount: number) {
  const prior = entry.quantity.amount
  if (prior === null || !Number.isFinite(amount) || amount <= 0) throw new Error('Scaling requires a known original and positive new serving.')
  const ratio = amount / prior
  const scale = (value: number | null | undefined) => value == null ? value : value * ratio
  return { ...entry, quantity: { ...entry.quantity, amount, massG: scale(entry.quantity.massG), volumeMl: scale(entry.quantity.volumeMl) },
    nutrients: Object.fromEntries(Object.entries(entry.nutrients).map(([key, value]) => [key, scale(value)])),
    notes: [entry.notes, 'Nutrients and known weights scaled proportionally from ' + prior + ' ' + entry.quantity.unit + '.'].filter(Boolean).join(' ') }
}

export function recipeServing(recipe: Recipe, servings: number): Entry {
  if (!Number.isFinite(servings) || servings <= 0 || !Number.isFinite(recipe.servings) || recipe.servings <= 0) throw new Error('Use a positive serving count.')
  const partial = nutrientKeys.filter(key => {
    const totals = subtotal(recipe.ingredients, key)
    return totals.known > 0 && totals.known < totals.total
  })
  const nutrients: Nutrients = {}
  for (const key of nutrientKeys) {
    const total = subtotal(recipe.ingredients, key)
    nutrients[key] = total.value == null ? null : total.value * servings / recipe.servings
  }
  return {
    id: uid(), revision: 1, kind: 'food', meal: 'other', localTime: null, name: recipe.name,
    quantity: { amount: servings, unit: 'serving', confidence: 'reported' }, nutrients, recipeId: recipe.id,
    estimationMethod: 'recipe_calculation', confidence: 'unknown',
    sources: [{ kind: 'recipe_calculation', title: recipe.name, referenceId: recipe.id + ':' + recipe.revision }],
    notes: 'Scaled from recipe revision ' + recipe.revision + ' and ' + recipe.servings + ' reported servings.' +
      (partial.length ? ' Ingredient coverage is partial for ' + partial.join(', ') + '.' : ''),
  }
}
