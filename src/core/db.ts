import Dexie, { type EntityTable } from 'dexie'
import { DEFAULT_ZONE, now, uid } from './common'
import type { Annotation, Audit, CheckIn, DayMeta, Favourite, Goal, ImportLog, Item, ManualWorkout, Recipe, Sample, Settings } from './model'

export const persistentStores = ['samples', 'items', 'days', 'imports', 'settings', 'annotations', 'workouts', 'checkins', 'recipes', 'favourites', 'goals', 'audit'] as const
export type StoreName = typeof persistentStores[number]
export interface Staged { key: string; batch: string; metric: string; start: number; identity: string; sample: Sample }
interface Journal { id: string; updated: number; status: 'parsing' | 'ready' }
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
  }
}

export const db = new VitaDB()
export const defaults: Settings = {
  id: 'preferences', revision: 1, theme: 'dark', zone: DEFAULT_ZONE, textSize: 100, units: 'metric',
  priorities: {}, dashboard: ['activity', 'energy', 'nutrition', 'sleep', 'heart', 'water', 'workout'],
  hidden: [], zones: [], pairing: 14, reminderDays: 14, hydration: 'diary', bloodPressure: false,
}

export async function dropStage(database: VitaDB, id: string) {
  await database.transaction('rw', database.stage, database.journals, async () => {
    await database.stage.where('batch').equals(id).delete()
    await database.journals.delete(id)
  })
}

export async function cleanupStages(database: VitaDB) {
  const stale = await database.journals.where('updated').below(Date.now() - 30 * 60_000).primaryKeys()
  for (const id of stale) await dropStage(database, id)
}

export const DATASET_BYTES_LIMIT = 32 * 1024 * 1024
export async function readDataset(database: VitaDB) {
  const encoder = new TextEncoder()
  let size = 4096
  const data = {} as Record<StoreName, unknown[]>
  for (const name of persistentStores) {
    const rows: unknown[] = []
    await database.table(name).toCollection().each(row => {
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
