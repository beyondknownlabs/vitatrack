import Dexie, { type EntityTable } from 'dexie'
import type { ApplePreview } from './apple'
import { DEFAULT_ZONE, now, uid } from './common'
import type { Annotation, Audit, CheckIn, DayMeta, Favourite, Goal, ImportLog, Item, ManualWorkout, Recipe, Sample, Settings } from './model'

export const persistentStores = ['samples', 'items', 'days', 'imports', 'settings', 'annotations', 'workouts', 'checkins', 'recipes', 'favourites', 'goals', 'audit'] as const
export type StoreName = typeof persistentStores[number]
export interface Staged { key: string; batch: string; metric: string; start: number; identity: string; sample: Sample }
export interface Journal {
  id: string
  updated: number
  status: 'parsing' | 'ready' | 'committing' | 'discarding'
  preview?: ApplePreview
  token?: string
  progress?: { total: number; processed: number; added: number; duplicates: number }
}
interface Snapshot { id: string; at: string; data: Record<StoreName, unknown[]> }

export class VitaDB extends Dexie {
  samples!: EntityTable<Sample, 'id'>
  items!: EntityTable<Item, 'id'>
  days!: EntityTable<DayMeta, 'date'>
  imports!: EntityTable<ImportLog, 'id'>
  settings!: EntityTable<Settings, 'id'>
  annotations!: EntityTable<Annotation, 'id'>
  workouts!: EntityTable<ManualWorkout, 'id'>
  checkins!: EntityTable<CheckIn, 'id'>
  recipes!: EntityTable<Recipe, 'id'>
  favourites!: EntityTable<Favourite, 'id'>
  goals!: EntityTable<Goal, 'id'>
  audit!: EntityTable<Audit, 'id'>
  stage!: EntityTable<Staged, 'key'>
  journals!: EntityTable<Journal, 'id'>
  snapshots!: EntityTable<Snapshot, 'id'>

  constructor(name = 'vitatrack-v1-local') {
    super(name)
    this.version(1).stores({
      samples: '&id, identity, [metric+start], start, end',
      items: '&id, date', days: '&date', imports: '&id, at', settings: '&id',
      annotations: '&id', workouts: '&id, start', checkins: '&id, date',
      recipes: '&storageKey, id', favourites: '&id', goals: '&id, [metric+date]',
      audit: '&id, at', stage: '&key, batch, [batch+metric+start], [batch+identity]', journals: '&id, updated', snapshots: '&id, at',
    })
    this.version(2).stores({ samples: '&id, identity, [metric+start], start, end, batch', journals: '&id, updated, status' })
  }
}

export const db = new VitaDB()
export const defaults: Settings = {
  id: 'preferences', revision: 1, theme: 'dark', zone: DEFAULT_ZONE, textSize: 100, units: 'metric',
  priorities: {}, dashboard: ['activity', 'energy', 'nutrition', 'sleep', 'heart', 'water', 'workout'],
  hidden: [], zones: [], pairing: 14, reminderDays: 14, hydration: 'diary', bloodPressure: false,
}

export async function committedSampleFilter(database: VitaDB) {
  const ids = new Set(await database.imports.orderBy('at').filter(row => row.kind === 'apple').primaryKeys())
  return (sample: Sample) => !sample.batch || ids.has(sample.batch)
}

export function withCommittedSamples<T>(database: VitaDB, query: (visible: (sample: Sample) => boolean) => Promise<T>) {
  return database.transaction('r', database.samples, database.imports, async () => query(await committedSampleFilter(database)))
}

export async function assertNoPendingAppleSave(database: VitaDB) {
  const pending = await database.journals.where('status').anyOf('committing', 'discarding').first()
  if (pending) throw new Error('Finish or discard the pending Apple Health import in Import Centre first.')
}

export async function dropStage(database: VitaDB, id: string, staleBefore?: number) {
  const claim = await database.transaction('rw', database.journals, database.imports, async () => {
    const journal = await database.journals.get(id)
    if (!journal || (staleBefore !== undefined && journal.updated >= staleBefore) || await database.imports.get(id)) return false
    await database.journals.update(id, { status: 'discarding', token: undefined })
    return true
  })
  if (!claim) return
  for (;;) {
    const count = await database.transaction('rw', database.samples, database.stage, database.journals, async () => {
      if ((await database.journals.get(id))?.status !== 'discarding') return 0
      const [staged, copied] = await Promise.all([
        database.stage.where('batch').equals(id).limit(1200).primaryKeys(),
        database.samples.where('batch').equals(id).limit(1200).primaryKeys(),
      ])
      await database.stage.bulkDelete(staged)
      await database.samples.bulkDelete(copied)
      if (!staged.length && !copied.length) await database.journals.delete(id)
      return staged.length + copied.length
    })
    if (!count) break
  }
}

export async function cleanupStages(database: VitaDB) {
  const now = Date.now()
  const stale = await database.journals.where('updated').below(now - 30 * 60_000).toArray()
  for (const row of stale) {
    const keep = ['ready', 'committing'].includes(row.status) ? 24 * 60 * 60_000 : 30 * 60_000
    if (row.updated < now - keep) await dropStage(database, row.id, now - keep)
  }
}

export const DATASET_BYTES_LIMIT = 32 * 1024 * 1024
export async function readDataset(database: VitaDB) {
  const encoder = new TextEncoder()
  let size = 4096
  const data = {} as Record<StoreName, unknown[]>
  const visible = await committedSampleFilter(database)
  for (const name of persistentStores) {
    const rows: unknown[] = []
    const records = name === 'samples' ? database.samples.filter(visible) : database.table(name).toCollection()
    await records.each(row => {
      size += encoder.encode(JSON.stringify(row)).length + 1
      if (size > DATASET_BYTES_LIMIT) throw new Error('The local dataset exceeds the 32 MiB backup and snapshot limit.')
      rows.push(row)
    })
    data[name] = rows
  }
  return data
}

export async function snapshot(database: VitaDB) {
  const existing = await database.snapshots.orderBy('at').primaryKeys()
  await database.snapshots.bulkDelete(existing.slice(0, Math.max(0, existing.length - 1)))
  await database.snapshots.add({ id: uid(), at: now(), data: await readDataset(database) })
}
