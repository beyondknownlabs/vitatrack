import { appleDate, canonical, MAX_REVISION, now, uid, validDate, validZone } from './common'
import { assertNoPendingAppleSave, DATASET_BYTES_LIMIT, persistentStores, readDataset, snapshot, type StoreName, type VitaDB } from './db'
import { metrics } from './apple-map'
import { entryIssues } from './nutrition'
import { validateDay, validateTombstone } from './generated/nutrition.js'

const iterations = 600_000
export const BACKUP_LIMIT = DATASET_BYTES_LIMIT
const FILE_LIMIT = BACKUP_LIMIT + 4096
const encoder = new TextEncoder()
type Dataset = Record<StoreName, unknown[]>
export interface BackupData {
  format: 'vitatrack.dataset'; version: 1; createdAt: string; counts: Record<StoreName, number>; data: Dataset
}

const isRecord = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value)
const identifier = (value: unknown): value is string => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$/.test(value)
const date = (value: unknown): value is string => typeof value === 'string' && validDate(value)
const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value)
const integer = (value: unknown): value is number => finite(value) && Number.isSafeInteger(value) && value > 0
const text = (value: unknown): value is string => typeof value === 'string'
const nonnegative = (value: unknown): value is number => finite(value) && value >= 0
const optional = (value: unknown, test: (input: unknown) => boolean) => value === undefined || test(value)
const timestamp = (value: unknown): value is string => text(value) && appleDate(value) !== null
const hex = (value: unknown) => text(value) && /^[0-9a-f]{64}$/.test(value)
const listOfText = (value: unknown) => Array.isArray(value) && value.every(text)
const metricUnits: Map<string, string> = new Map([
  ...Object.values(metrics).map(([metric, unit]): [string, string] => [metric, unit]),
  ['workout', 'min'], ['summary', 'day'], ['sleep', 'stage'], ['standHour', 'status'],
])

function key(name: StoreName, row: Record<string, unknown>) {
  return String(name === 'days' ? row.date : name === 'recipes' ? row.storageKey : row.id)
}

function validRow(name: StoreName, row: Record<string, unknown>) {
  if (name !== 'days' && !identifier(row.id)) return false
  if (name === 'days') return validateDay({ ...row, entries: [], deletedEntries: [] })
  if (name === 'samples') {
    const { start, end, originalStart, originalEnd, metric, unit, value, type, source } = row
    if (!hex(row.id) || !hex(row.identity) || !text(metric) || !metricUnits.has(metric) || metricUnits.get(metric) !== unit ||
        !text(type) || !type || !text(source) || !source || !finite(start) || !finite(end) || end < start ||
        !text(originalStart) || !text(originalEnd) || appleDate(originalStart) !== start || appleDate(originalEnd) !== end ||
        !optional(row.creation, timestamp) || !optional(row.batch, identifier) || !optional(row.syncVersion, integer) ||
        !optional(row.metadata, value => isRecord(value) && Object.values(value).every(text))) return false
    if (metric === 'summary') return date(value) && isRecord(row.summary) && row.summary.date === value &&
      Object.entries(row.summary).every(([key, value]) => key === 'date' || optional(value, nonnegative))
    if (metric === 'sleep') return end > start && ['in-bed', 'asleep', 'awake', 'core', 'deep', 'rem'].includes(String(value))
    if (metric === 'standHour') return value === 'stood' || value === 'idle'
    if (metric === 'workout') {
      const data = row.workout
      return nonnegative(value) && isRecord(data) && text(data.label) && optional(data.distanceKm, nonnegative) &&
        optional(data.activeKcal, nonnegative) && optional(data.totalKcal, nonnegative) && Array.isArray(data.statistics) &&
        data.statistics.every(stat => isRecord(stat) && text(stat.type) && text(stat.unit) &&
          ['sum', 'average', 'minimum', 'maximum'].every(key => optional(stat[key], finite)))
    }
    return finite(value) && Math.abs(value) <= 1e12 && (value >= 0 || metric === 'wristTemp') && (metric !== 'oxygen' || value <= 100)
  }
  if (name === 'imports') return ['apple', 'nutrition', 'restore'].includes(String(row.kind)) &&
    timestamp(row.at) && nonnegative(row.added) && nonnegative(row.skipped) && optional(row.through, finite)
  if (name === 'audit') return timestamp(row.at) && text(row.action) && identifier(row.item)
  if (!integer(row.revision)) return false
  if (name === 'items') {
    if (!date(row.date) || Boolean(row.entry) === Boolean(row.deleted)) return false
    const payload = row.entry ?? row.deleted
    return isRecord(payload) && payload.id === row.id && payload.revision === row.revision &&
      (row.entry ? entryIssues(row.entry).length === 0 : validateTombstone(payload))
  }
  if (name === 'settings') {
    return row.id === 'preferences' && ['dark', 'light', 'system'].includes(String(row.theme)) &&
      text(row.zone) && validZone(row.zone) && finite(row.textSize) && row.textSize >= 85 && row.textSize <= 150 &&
      ['metric', 'imperial'].includes(String(row.units)) && listOfText(row.dashboard) && listOfText(row.hidden) &&
      isRecord(row.priorities) && Object.values(row.priorities).every(listOfText) && Array.isArray(row.zones) &&
      row.zones.every((value, index, zones) => finite(value) && value > 0 && (!index || value > zones[index - 1])) &&
      integer(row.pairing) && row.pairing >= 14 && integer(row.reminderDays) && ['diary', 'apple'].includes(String(row.hydration)) &&
      typeof row.bloodPressure === 'boolean' && optional(row.lastGenerated, timestamp) && optional(row.lastSaved, timestamp)
  }
  if (name === 'annotations') return ['label', 'notes', 'soreness', 'fatigue', 'weather'].every(key => optional(row[key], text)) &&
    optional(row.exertion, value => integer(value) && value <= 10) &&
    ['favourite', 'hidden'].every(key => optional(row[key], value => typeof value === 'boolean'))
  if (name === 'workouts') return text(row.label) && finite(row.start) && finite(row.end) && row.end >= row.start &&
    optional(row.distanceKm, nonnegative) && optional(row.activeKcal, nonnegative)
  if (name === 'checkins') return date(row.date) && ['mood', 'symptoms', 'vaping', 'phone'].every(key => optional(row[key], text)) &&
    ['stress', 'energy', 'soreness'].every(key => optional(row[key], value => integer(value) && value <= 10))
  if (name === 'goals') return text(row.metric) && date(row.date) && finite(row.value) && row.value > 0
  if (name === 'recipes') return text(row.name) && finite(row.servings) && row.servings > 0 && row.storageKey === row.id + ':' + row.revision &&
    Array.isArray(row.ingredients) && row.ingredients.length > 0 && row.ingredients.every(entry => entryIssues(entry).length === 0)
  if (name === 'favourites') return text(row.name) && Array.isArray(row.entries) && row.entries.length > 0 &&
    row.entries.every(entry => entryIssues(entry).length === 0)
  return false
}

export function validateDataset(input: unknown): BackupData {
  if (!isRecord(input) || input.format !== 'vitatrack.dataset' || input.version !== 1 || !timestamp(input.createdAt) ||
      !isRecord(input.counts) || !isRecord(input.data) || Object.keys(input.data).length !== persistentStores.length ||
      Object.keys(input.counts).length !== persistentStores.length) throw new Error('Unsupported or malformed backup dataset version.')
  const batches = new Set<string>()
  for (const name of persistentStores) {
    const rows = input.data[name]
    if (!Array.isArray(rows) || rows.length !== input.counts[name]) throw new Error('Backup record counts do not agree.')
    const seen = new Set<string>()
    for (const row of rows) {
      if (!isRecord(row) || !validRow(name, row)) throw new Error('Invalid record in backup store ' + name + '.')
      const id = key(name, row)
      if (seen.has(id)) throw new Error('Duplicate record in backup store ' + name + '.')
      seen.add(id)
      if (name === 'samples' && typeof row.batch === 'string') batches.add(row.batch)
      if (name === 'imports') batches.delete(id)
    }
  }
  if (batches.size) throw new Error('Backup contains missing import references.')
  return input as unknown as BackupData
}

export function dataset(data: Dataset): BackupData {
  return { format: 'vitatrack.dataset', version: 1, createdAt: now(),
    counts: Object.fromEntries(persistentStores.map(name => [name, data[name].length])) as BackupData['counts'], data }
}

function derive(password: string, salt: Uint8Array<ArrayBuffer>, count: number) {
  if (!password || password.length > 1024) throw new Error('Enter a passphrase up to 1,024 characters.')
  return crypto.subtle.importKey('raw', encoder.encode(password), 'PBKDF2', false, ['deriveKey']).then(material =>
    crypto.subtle.deriveKey({ name: 'PBKDF2', salt, iterations: count, hash: 'SHA-256' }, material,
      { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']))
}

export async function encryptBackup(data: BackupData, password: string) {
  validateDataset(data)
  if (password.length < 12) throw new Error('Use a passphrase of at least 12 characters.')
  const plaintext = encoder.encode(JSON.stringify(data))
  if (plaintext.length > BACKUP_LIMIT) throw new Error('This dataset exceeds the 32 MiB backup limit.')
  const salt = crypto.getRandomValues(new Uint8Array(16))
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const header = { format: 'vitatrack.backup', version: 1, kdf: 'PBKDF2-HMAC-SHA-256', iterations, cipher: 'AES-256-GCM',
    salt: btoa(String.fromCharCode(...salt)), nonce: btoa(String.fromCharCode(...iv)), bytes: plaintext.length + 16 }
  const aad = encoder.encode(JSON.stringify(header) + '\n')
  const key = await derive(password, salt, iterations)
  const encrypted = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: aad }, key, plaintext)
  return new Blob([aad, encrypted], { type: 'application/octet-stream' })
}

export async function makeBackup(database: VitaDB, password: string) {
  const data = await database.transaction('r', persistentStores.map(name => database.table(name)), () => readDataset(database))
  return encryptBackup(dataset(data), password)
}

export async function decryptBackup(file: Blob, password: string) {
  if (file.size > FILE_LIMIT) throw new Error('Backup exceeds the 32 MiB payload limit.')
  const prefix = new Uint8Array(await file.slice(0, 4096).arrayBuffer())
  const end = prefix.indexOf(10) + 1
  if (end < 2) throw new Error('Invalid backup header.')
  const decoder = new TextDecoder('utf-8', { fatal: true })
  const headerBytes = prefix.slice(0, end)
  let h
  try { h = JSON.parse(decoder.decode(headerBytes)) } catch { throw new Error('Invalid backup header.') }
  if (!h || h.format !== 'vitatrack.backup' || h.version !== 1 || h.kdf !== 'PBKDF2-HMAC-SHA-256' ||
      h.cipher !== 'AES-256-GCM' || !integer(h.iterations) || h.iterations < iterations || h.iterations > 2_000_000 ||
      h.bytes !== file.size - end || h.bytes < 17 || h.bytes > BACKUP_LIMIT + 16 ||
      !/^[A-Za-z0-9+/]{22}==$/.test(h.salt) || !/^[A-Za-z0-9+/]{16}$/.test(h.nonce)) throw new Error('Invalid or unsupported backup header.')
  const salt = Uint8Array.from(atob(h.salt), char => char.charCodeAt(0))
  const iv = Uint8Array.from(atob(h.nonce), char => char.charCodeAt(0))
  const key = await derive(password, salt, h.iterations)
  let plaintext
  try {
    plaintext = await crypto.subtle.decrypt({ name: 'AES-GCM', iv, additionalData: headerBytes },
      key, await file.slice(end).arrayBuffer())
  } catch { throw new Error('Backup authentication failed. Check the passphrase or file integrity.') }
  let parsed: unknown
  try { parsed = JSON.parse(decoder.decode(plaintext)) } catch { throw new Error('Backup content is not readable.') }
  return validateDataset(parsed)
}

interface BackupChange { store: StoreName; id: string; status: 'new' | 'update' | 'conflict' | 'restore'; row: Record<string, unknown>; previous?: Record<string, unknown> }
export async function planRestore(database: VitaDB, data: BackupData) {
  const changes: BackupChange[] = []
  let skipped = 0
  for (const name of persistentStores) {
    const rows = data.data[name] as Record<string, unknown>[]
    const existing = await database.table(name).bulkGet(rows.map(row => key(name, row)))
    for (const [index, row] of rows.entries()) {
      const previous = existing[index] as Record<string, unknown> | undefined
      const id = key(name, row)
      if (!previous) changes.push({ store: name, id, status: 'new', row })
      else if (canonical(row) === canonical(previous) || (integer(row.revision) && integer(previous.revision) && row.revision < previous.revision)) skipped++
      else if (name === 'samples') {
        // Reimports may produce a distinct provenance batch for the same content ID.
        const shared = ['type', 'metric', 'value', 'unit', 'source', 'start', 'end', 'identity']
        if (shared.every(field => canonical(row[field]) === canonical(previous[field]))) skipped++
        else changes.push({ store: name, id, status: 'conflict', row, previous })
      } else if (name === 'items' && previous.deleted && row.entry) {
        if (row.revision === previous.revision) skipped++
        else changes.push({ store: name, id, status: 'restore', row, previous })
      } else if (integer(row.revision) && integer(previous.revision) && row.revision > previous.revision) {
        changes.push({ store: name, id, status: 'update', row, previous })
      } else changes.push({ store: name, id, status: 'conflict', row, previous })
    }
  }
  return { changes, skipped }
}

export async function restoreBackup(database: VitaDB, data: BackupData, mode: 'merge' | 'replace', options: {
  expected?: Awaited<ReturnType<typeof planRestore>>; allow?: string[]; confirmed?: boolean; verifiedExternal?: boolean; signal?: AbortSignal
} = {}) {
  validateDataset(data)
  if (mode === 'replace' && !options.confirmed) throw new Error('Confirm replacement before continuing.')
  return database.transaction('rw', [...persistentStores.map(name => database.table(name)), database.snapshots, database.journals], async () => {
    await assertNoPendingAppleSave(database)
    const plan = mode === 'merge' ? await planRestore(database, data) : undefined
    if (plan && options.expected && canonical(plan) !== canonical(options.expected)) throw new Error('Local records changed. Verify and preview again.')
    options.signal?.throwIfAborted()
    if (mode === 'replace' && !options.verifiedExternal) await snapshot(database)
    let added = 0
    if (plan) {
      const allow = new Set(options.allow)
      for (const change of plan.changes) {
        options.signal?.throwIfAborted()
        if (change.status === 'restore' && !allow.has(change.store + ':' + change.id)) continue
        let row = change.row
        if (change.status === 'conflict') {
          if (!allow.has(change.store + ':' + change.id) || !integer(row.revision) || row.revision >= MAX_REVISION || change.store === 'recipes') continue
          const revision = row.revision + 1
          row = { ...row, revision }
          for (const field of ['entry', 'deleted']) if (isRecord(row[field])) row[field] = { ...row[field], revision }
        }
        if (change.previous) await database.audit.add({ id: uid(), at: now(), item: change.id, action: 'backup ' + change.status, previous: change.previous })
        await database.table(change.store).put(row)
        added++
      }
    } else {
      for (const name of persistentStores) {
        options.signal?.throwIfAborted()
        await database.table(name).clear()
        await database.table(name).bulkPut(data.data[name])
        added += data.data[name].length
      }
    }
    options.signal?.throwIfAborted()
    if (added) await database.imports.add({ id: uid(), kind: 'restore', at: now(), added, skipped: plan?.skipped ?? 0 })
    return added
  })
}
