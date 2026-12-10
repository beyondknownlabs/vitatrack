import { Reader, configure, ZipReader } from '@zip.js/zip.js/lib/zip-core-custom.js'
import { Inflate } from 'pako'
import { SaxesParser } from 'saxes'
import { appleDate, canonical, dayStart, digest, now, uid, validDate } from './common'
import { cumulative, metrics, normalize, sleepStages } from './apple-map'
import { committedSampleFilter, dropStage, persistentStores, snapshot, type Staged, type VitaDB } from './db'
import type { Sample, Statistic } from './model'

export const APPLE_LIMITS = {
  fileBytes: 256 * 1024 * 1024, xmlBytes: 512 * 1024 * 1024, entries: 4096,
  ratio: 300, recordChars: 128 * 1024, depth: 48, records: 1_000_000, batch: 400,
}
type Attributes = Record<string, string>
interface Raw { tag: string; attributes: Attributes; metadata: Attributes; statistics: Attributes[] }
export interface AppleOptions { categories: string[]; zone: string; from?: string; to?: string; reconcile?: boolean }
export interface ApplePreview {
  id: string; counts: Record<string, number>; sources: string[]; from?: number; through?: number;
  added: number; duplicates: number; conflicts: number; overlaps: number; invalid: number;
  unsupported: number; excluded: number; estimatedBytes: number;
  stale?: { id: string; source: string; type: string; start: number }[];
  staleLimited?: boolean; baselineImport?: string; recovered?: boolean;
}
export type AppleProgress = (stage: string, bytes: number, total: number) => void
export interface AppleSource {
  size: number
  read(offset: number, length: number): Promise<Uint8Array>
}

function duration(attributes: Attributes, elapsed: number) {
  return normalize(attributes.duration, attributes.durationUnit ?? 'min', 'min') ?? elapsed / 60_000
}

function stats(rows: Attributes[]) {
  return rows.flatMap((row): Statistic[] => {
    const type = row.type ?? ''
    const key = type.replace(/^HKQuantityTypeIdentifier/, '')
    const map = Object.hasOwn(metrics, key) ? metrics[key as keyof typeof metrics] : undefined
    if (!map) return []
    const [, unit] = map
    return [{
      type, unit, sum: normalize(row.sum, row.unit, unit), average: normalize(row.average, row.unit, unit),
      minimum: normalize(row.minimum, row.unit, unit), maximum: normalize(row.maximum, row.unit, unit),
    }]
  })
}

async function adapt(raw: Raw, options: AppleOptions, min: number, max: number): Promise<Sample | 'invalid' | 'unsupported' | 'excluded'> {
  const a = raw.attributes
  const type = raw.tag === 'Workout' ? a.workoutActivityType : raw.tag === 'ActivitySummary' ? 'ActivitySummary' : a.type
  if (!type) return 'invalid'
  const key = type.replace(/^HKQuantityTypeIdentifier/, '')
  const mapping = Object.hasOwn(metrics, key) ? metrics[key as keyof typeof metrics] : undefined
  const sleep = type === 'HKCategoryTypeIdentifierSleepAnalysis'
  const stand = type === 'HKCategoryTypeIdentifierAppleStandHour'
  const workout = raw.tag === 'Workout'
  const summary = raw.tag === 'ActivitySummary'
  const category = mapping?.[2] ?? (sleep ? 'sleep' : stand ? 'movement' : workout ? 'workouts' : summary ? 'energy' : undefined)
  if (!category) return 'unsupported'
  if (!options.categories.includes(category)) return 'excluded'

  const validSummary = summary && validDate(a.dateComponents ?? '')
  const originalStart = validSummary ? a.dateComponents + 'T00:00:00Z' : a.startDate
  const originalEnd = validSummary ? originalStart : a.endDate
  const start = appleDate(originalStart)
  const end = appleDate(originalEnd)
  if (start === null || end === null || end < start || end - start > 7 * 86_400_000) return 'invalid'
  const outside = summary ? (options.from && a.dateComponents < options.from) || (options.to && a.dateComponents >= options.to) :
    (end > start ? end <= min : end < min) || start >= max
  if (outside) return 'excluded'
  const source = a.sourceName?.slice(0, 256) || (summary ? 'Apple Activity Summary' : 'Unknown Apple source')
  const originalUnit = a.unit
  const originalValue = a.value
  const metadata = raw.metadata
  let metric: string
  let unit: string
  let value: string | number | undefined
  let workoutInfo: Sample['workout']
  let summaryInfo: Sample['summary']
  if (workout) {
    metric = 'workout'
    unit = 'min'
    const statistics = stats(raw.statistics)
    const name = type.replace(/^HKWorkoutActivityType/, '').replace(/([a-z])([A-Z])/g, '$1 $2')
    const label = /pickle[ -]?ball/i.test(name) ? 'Pickleball' : name || 'Other'
    value = duration(a, end - start)
    const activeKcal = statistics.find(row => row.type === 'HKQuantityTypeIdentifierActiveEnergyBurned')?.sum
    const restingKcal = statistics.find(row => row.type === 'HKQuantityTypeIdentifierBasalEnergyBurned')?.sum
    const totalKcal = normalize(a.totalEnergyBurned, a.totalEnergyBurnedUnit, 'kcal') ??
      (activeKcal !== undefined && restingKcal !== undefined ? activeKcal + restingKcal : undefined)
    workoutInfo = {
      label, activeKcal, totalKcal, statistics,
      distanceKm: statistics.find(row => row.type.includes('Distance') && row.sum !== undefined)?.sum ??
        normalize(a.totalDistance, a.totalDistanceUnit, 'km'),
    }
  } else if (summary && validSummary) {
    metric = 'summary'
    unit = 'day'
    value = a.dateComponents
    summaryInfo = {
      date: a.dateComponents,
      activeKcal: normalize(a.activeEnergyBurned, a.activeEnergyBurnedUnit, 'kcal'),
      activeGoalKcal: normalize(a.activeEnergyBurnedGoal, a.activeEnergyBurnedUnit, 'kcal'),
      exerciseMinutes: normalize(a.appleExerciseTime, 'min', 'min'),
      exerciseGoal: normalize(a.appleExerciseTimeGoal, 'min', 'min'),
      standHours: normalize(a.appleStandHours, 'count', 'count'),
      standGoal: normalize(a.appleStandHoursGoal, 'count', 'count'),
    }
  } else if (sleep) {
    metric = 'sleep'
    unit = 'stage'
    const stage = (originalValue ?? '').replace(/^HKCategoryValueSleepAnalysis/, '')
    value = Object.hasOwn(sleepStages, stage) && end > start ? sleepStages[stage] : undefined
  } else if (stand) {
    metric = 'standHour'
    unit = 'status'
    value = ['HKCategoryValueAppleStandHourStood', '0'].includes(originalValue ?? '') ? 'stood' :
      ['HKCategoryValueAppleStandHourIdle', '1'].includes(originalValue ?? '') ? 'idle' : undefined
  } else {
    if (!mapping) return 'invalid'
    ;[metric, unit] = mapping
    value = normalize(originalValue, originalUnit ?? (metric === 'oxygen' ? 'fraction' : undefined), unit)
  }

  if (value === undefined) return 'invalid'
  const device = a.device?.match(/(?:hardware|model):[^,>]+/gi)?.join(', ').slice(0, 256)
  const stable = a.uuid || metadata.HKMetadataKeySyncIdentifier || metadata.SyncIdentifier
  const version = Number(metadata.HKMetadataKeySyncVersion ?? metadata.SyncVersion)
  const identifying = { type, source, device, start, end }
  const identity = await digest(stable ? { type, source, stable } : identifying)
  const precision = typeof value === 'number' ? Number(value.toPrecision(12)) : value
  const id = await digest({ identity, start, end, value: precision, unit, workoutInfo, summaryInfo })
  return {
    id, identity, metric, type, source, sourceVersion: a.sourceVersion, device, start, end, originalStart, originalEnd,
    originalUnit, originalValue, creation: appleDate(a.creationDate) !== null ? a.creationDate : undefined,
    unit, value, workout: workoutInfo, summary: summaryInfo, metadata,
    syncVersion: Number.isSafeInteger(version) && version >= 1 ? version : undefined,
  }
}

const metadataKeys = new Set([
  'HKMetadataKeySyncIdentifier', 'SyncIdentifier', 'HKMetadataKeySyncVersion', 'SyncVersion',
  'HKMetadataKeyIndoorWorkout', 'IndoorWorkout', 'HKMetadataKeyWasUserEntered', 'WasUserEntered',
  'HKMetadataKeyTimeZone', 'HKTimeZone', 'HKMetadataKeyWorkoutBrandName', 'WorkoutBrandName',
])

// Use the same bounded decoder on Safari and Chromium. The ZIP reader still
// validates the entry's CRC and declared output size before the preview is saved.
class AppleDeflateStream extends TransformStream<Uint8Array, Uint8Array> {
  constructor(format: string) {
    if (format !== 'deflate-raw') throw new Error('This ZIP uses an unsupported compression method.')
    const decoder = new Inflate({ raw: true, chunkSize: 16 * 1024 })
    let completed = false
    let size = 0
    super({
      start(controller) {
        decoder.onData = chunk => {
          size += chunk.byteLength
          if (size > APPLE_LIMITS.xmlBytes) throw new Error('ZIP exceeds the XML extraction limit.')
          controller.enqueue(chunk instanceof Uint8Array ? chunk : new Uint8Array(chunk))
        }
        decoder.onEnd = status => {
          if (status !== 0) throw new Error('The compressed ZIP data is incomplete or damaged.')
          completed = true
        }
      },
      transform(chunk) {
        if (completed || !decoder.push(chunk)) throw new Error('The compressed ZIP data is incomplete or damaged.')
      },
      flush() {
        if (!completed) decoder.push(new Uint8Array(), true)
        if (!completed) throw new Error('The compressed ZIP data is incomplete or damaged.')
      },
    })
  }
}

configure({ chunkSize: 16 * 1024, DecompressionStreamFallback: AppleDeflateStream })

class BoundedReader extends Reader<AppleSource> {
  constructor(private readonly source: AppleSource) {
    super(source)
    this.size = source.size
  }

  override async readUint8Array(index: number, length: number) {
    if (!Number.isSafeInteger(index) || !Number.isSafeInteger(length) || index < 0 || length < 0 ||
        length > 8 * 1024 * 1024 || index > this.size) {
      throw new Error('ZIP directory or read request exceeds the archive limit.')
    }
    const expected = Math.min(length, this.size - index)
    if (!expected) return new Uint8Array()
    const bytes = await this.source.read(index, expected)
    if (bytes.byteLength !== expected) throw new Error('The selected file ended unexpectedly. Download or export it again.')
    return bytes
  }
}

async function streamArchive(file: AppleSource, write: (part: Uint8Array, total: number) => Promise<void>, signal: AbortSignal) {
  if (file.size > APPLE_LIMITS.fileBytes) throw new Error('File exceeds the 256 MiB import limit.')
  if (!file.size) throw new Error('The selected file is empty.')
  const input = new BoundedReader(file)
  const signature = await input.readUint8Array(0, 4)
  if (signature[0] !== 0x50 || signature[1] !== 0x4b) {
    const chunkSize = 64 * 1024
    for (let offset = 0; offset < file.size; offset += chunkSize) {
      signal.throwIfAborted()
      await write(await input.readUint8Array(offset, chunkSize), file.size)
    }
    return
  }

  const reader = new ZipReader(input, { useWebWorkers: false })
  try {
    let chosen: Awaited<ReturnType<typeof reader.getEntries>>[number] | undefined
    let entryCount = 0
    for await (const entry of reader.getEntriesGenerator()) {
      signal.throwIfAborted()
      const path = entry.filename
      if (++entryCount > APPLE_LIMITS.entries) throw new Error('Archive has too many entries.')
      if (path.startsWith('/') || /[\\:\u0000-\u001f]/.test(path) || path.split('/').includes('..')) {
        throw new Error('Archive contains an unsafe path.')
      }
      if (entry.directory || !/(^|\/)export\.xml$/i.test(path) || path.startsWith('__MACOSX/')) continue
      if (chosen) throw new Error('Archive contains multiple export.xml files.')
      chosen = entry
    }
    if (!chosen || chosen.directory) throw new Error('Apple Health export.xml was not found in this ZIP.')
    if (chosen.encrypted || chosen.uncompressedSize > APPLE_LIMITS.xmlBytes ||
        chosen.uncompressedSize > Math.max(1, chosen.compressedSize) * APPLE_LIMITS.ratio) {
      throw new Error('Archive is encrypted or exceeds the extraction limits.')
    }

    let extracted = 0
    await chosen.getData(new WritableStream<Uint8Array>({
      async write(part) {
        extracted += part.byteLength
        if (extracted > chosen!.uncompressedSize || extracted > APPLE_LIMITS.xmlBytes) throw new Error('ZIP size exceeds its declared bounds.')
        await write(part, chosen!.uncompressedSize)
      },
    }), { signal, checkSignature: true, useWebWorkers: false, useCompressionStream: false })
    if (extracted !== chosen.uncompressedSize) throw new Error('ZIP content is incomplete.')
  } finally {
    await reader.close()
  }
}

export async function stageApple(database: VitaDB, file: Blob | AppleSource, options: AppleOptions, signal: AbortSignal, progress: AppleProgress = () => {}, id: string = uid()) {
  const preview: ApplePreview = {
    id, counts: {}, sources: [], added: 0, duplicates: 0, conflicts: 0, overlaps: 0, invalid: 0,
    unsupported: 0, excluded: 0, estimatedBytes: 0,
  }
  if ((options.from && !validDate(options.from)) || (options.to && !validDate(options.to)) ||
      (options.from && options.to && options.from >= options.to)) throw new Error('Select a valid import date range.')
  const min = options.from ? dayStart(options.from, options.zone) : -Infinity
  const max = options.to ? dayStart(options.to, options.zone) : Infinity
  if (options.reconcile && (!options.from || !options.to)) throw new Error('Select a bounded range for reconciliation.')
  const observedSources = new Set<string>()
  const observedTypes = new Set<string>()
  const sourceType = (record: Sample) => JSON.stringify([record.source, record.device, record.type])
  if (options.reconcile) preview.baselineImport = (await database.imports.orderBy('at').last())?.id
  const hasPrior = (await database.samples.count()) > 0
  const recentIdentities = new Set<string>()
  const recentIntervals = new Map<string, { start: number; end: number }[]>()
  const isInterval = (sample: Sample) => sample.end > sample.start &&
    (cumulative.has(sample.metric) || sample.metric === 'sleep' || sample.metric === 'workout')
  const parser = new SaxesParser()
  let raw: Raw | undefined
  let rawStart = 0
  let lastEvent = 0
  let depth = 0
  let seenRoot = false
  let seenRecords = 0
  let bytes = 0
  let candidates: Raw[] = []
  const decoder = new TextDecoder('utf-8', { fatal: true })
  parser.on('error', () => { throw new Error('Malformed Apple Health XML.') })
  parser.on('doctype', declaration => {
    lastEvent = parser.position
    // Apple's inline ELEMENT/ATTLIST declarations are inert. Entity and external declarations are disabled.
    if (!/^\s*HealthData(?:\s*\[[\s\S]*\])?\s*$/.test(declaration) || /<!ENTITY|\b(?:SYSTEM|PUBLIC)\b|%/i.test(declaration)) {
      throw new Error('External DTDs and XML entities are disabled.')
    }
  })
  parser.on('opentag', tag => {
    lastEvent = parser.position
    if (++depth > APPLE_LIMITS.depth) throw new Error('XML nesting exceeds the import limit.')
    if (depth === 1) {
      if (tag.name !== 'HealthData') throw new Error('The XML root must be HealthData.')
      seenRoot = true
    }
    if (depth === 2 && ['Record', 'Workout', 'ActivitySummary'].includes(tag.name)) {
      rawStart = parser.position
      raw = { tag: tag.name, attributes: tag.attributes, metadata: {}, statistics: [] }
    }
    if (raw && depth === 3 && tag.name === 'MetadataEntry') {
      const { key, value } = tag.attributes
      if (metadataKeys.has(key) && value && value.length <= 256) raw.metadata[key] = value
    }
    if (raw && depth === 3 && tag.name === 'WorkoutStatistics' && raw.statistics.length < 80) raw.statistics.push(tag.attributes)
  })
  parser.on('closetag', () => {
    lastEvent = parser.position
    if (raw && parser.position - rawStart > APPLE_LIMITS.recordChars) throw new Error('An XML record exceeds the size limit.')
    if (depth-- === 2 && raw) {
      if (++seenRecords > APPLE_LIMITS.records) throw new Error('XML has more than one million records.')
      candidates.push(raw)
      raw = undefined
    }
  })

  await database.journals.add({ id, updated: Date.now(), status: 'parsing' })
  async function flush() {
    const pending = candidates
    candidates = []
    for (let offset = 0; offset < pending.length; offset += APPLE_LIMITS.batch) {
      signal.throwIfAborted()
      const records = pending.slice(offset, offset + APPLE_LIMITS.batch)
      const normalized: Awaited<ReturnType<typeof adapt>>[] = []
      // Bound concurrent Web Crypto operations on mobile.
      for (let i = 0; i < records.length; i += 32) {
        signal.throwIfAborted()
        normalized.push(...await Promise.all(records.slice(i, i + 32).map(record => adapt(record, options, min, max))))
      }
      const batch: Sample[] = []
      for (const sample of normalized) {
        if (typeof sample === 'string') { preview[sample]++; continue }
        batch.push(sample)
        const countsKey = sample.type.slice(0, 256)
        if (Object.hasOwn(preview.counts, countsKey) || Object.keys(preview.counts).length < 250) {
          const safeKey = /^[A-Za-z][A-Za-z0-9_ ]*$/.test(countsKey) ? countsKey : 'Other'
          preview.counts[safeKey] = (Object.hasOwn(preview.counts, safeKey) ? preview.counts[safeKey] : 0) + 1
        }
        if (observedSources.size < 250) observedSources.add(sample.source)
        preview.from = Math.min(preview.from ?? Infinity, sample.start)
        preview.through = Math.max(preview.through ?? -Infinity, sample.end)
        if (options.reconcile && observedTypes.size < 2000) observedTypes.add(sourceType(sample))
      }
      if (!batch.length) continue
      await database.transaction('rw', database.stage, database.journals, database.samples, database.imports, async () => {
        const ids = batch.map(sample => sample.id)
        const keys = ids.map(key => id + ':' + key)
        const [staged, stored] = await Promise.all([
          database.stage.bulkGet(keys),
          hasPrior ? database.samples.bulkGet(ids) : Promise.resolve([]),
        ])
        const visible = await committedSampleFilter(database)
        const storedIdentities = hasPrior ?
          await database.samples.where('identity').anyOf([...new Set(batch.map(sample => sample.identity))]).filter(visible).toArray() : []
        const knownIdentities = new Set(storedIdentities.map(sample => sample.identity))
        const seenKeys = new Set<string>()
        const additions: Staged[] = []
        for (const [index, sample] of batch.entries()) {
          const key = keys[index]
          if (seenKeys.has(key) || staged[index]) { preview.duplicates++; continue }
          seenKeys.add(key)
          const saved = stored[index]
          if (saved && visible(saved)) {
            preview.duplicates++
            if (!options.reconcile) continue
          } else {
            const previous = knownIdentities.has(sample.identity) || recentIdentities.has(sample.identity)
            if (previous) preview.conflicts++
            if (isInterval(sample)) {
              const recent = recentIntervals.get(sample.metric) ?? []
              const intersects = (row: { start: number; end: number }) => row.start < sample.end && row.end > sample.start
              if (!previous && (recent.some(intersects) || (hasPrior &&
                  (await database.samples.where('[metric+start]').between([sample.metric, sample.start - 7 * 86_400_000],
                    [sample.metric, sample.end], true, false).reverse().limit(32).toArray()).some(row => visible(row) && intersects(row))))) preview.overlaps++
              if (recent.length === 128) recent.shift()
              recent.push({ start: sample.start, end: sample.end })
              recentIntervals.set(sample.metric, recent)
            }
            preview.estimatedBytes += canonical(sample).length * 2
            if (preview.estimatedBytes > 768 * 1024 * 1024) throw new Error('The normalized dataset exceeds the import storage limit. Narrow the date range.')
            preview.added++
          }
          recentIdentities.add(sample.identity)
          if (recentIdentities.size > 4096) recentIdentities.delete(recentIdentities.values().next().value!)
          additions.push({ key, batch: id, metric: sample.metric, start: sample.start,
            identity: sample.identity, sample: { ...sample, batch: id } })
        }
        await database.stage.bulkAdd(additions)
        await database.journals.put({ id, updated: Date.now(), status: 'parsing' })
      })
    }
  }

  const source = 'read' in file ? file : {
    size: file.size,
    read: async (offset: number, length: number) => new Uint8Array(await file.slice(offset, offset + length).arrayBuffer()),
  }
  let reportedAt = 0
  try {
    progress('Opening export', 0, 0)
    await streamArchive(source, async (part, total) => {
      for (let offset = 0; offset < part.length; offset += 16 * 1024) {
        signal.throwIfAborted()
        const block = part.subarray(offset, offset + 16 * 1024)
        bytes += block.length
        if (bytes > APPLE_LIMITS.xmlBytes) throw new Error('XML exceeds the 512 MiB extraction limit.')
        parser.write(decoder.decode(block, { stream: true }))
        if (parser.position - lastEvent > APPLE_LIMITS.recordChars || (raw && parser.position - rawStart > APPLE_LIMITS.recordChars)) {
          throw new Error('An XML record or token exceeds the size limit.')
        }
        if (candidates.length >= APPLE_LIMITS.batch) await flush()
      }
      if (bytes === total || Date.now() - reportedAt >= 180) {
        progress('Reading and staging records', bytes, total)
        reportedAt = Date.now()
      }
    }, signal)
    parser.write(decoder.decode()).close()
    if (!seenRoot) throw new Error('No Apple Health data was found.')
    await flush()
    signal.throwIfAborted()
    preview.sources = [...observedSources].sort()
    if (options.reconcile && preview.invalid === 0) {
      const candidates = await database.transaction('r', database.samples, database.imports, async () => {
        const visible = await committedSampleFilter(database)
        return database.samples.where('start').between(min, max, true, false).filter(row =>
          visible(row) && !!row.batch && !row.summary && row.end < max && observedTypes.has(sourceType(row))).limit(20_001).toArray()
      })
      preview.stale = []
      if (candidates.length > 20_000) preview.staleLimited = true
      else for (let index = 0; index < candidates.length; index += 200) {
        signal.throwIfAborted()
        const rows = candidates.slice(index, index + 200)
        const found = await database.stage.where('[batch+identity]').anyOf(rows.map(row => [id, row.identity])).toArray()
        const identities = new Set(found.map(row => row.identity))
        for (const row of rows) {
          if (identities.has(row.identity)) continue
          preview.stale.push({ id: row.id, source: row.source, type: row.type, start: row.start })
          if (preview.stale.length > 200) {
            preview.staleLimited = true
            break
          }
        }
        if (preview.staleLimited) break
      }
      if (preview.staleLimited) preview.stale = []
    }
    await database.journals.put({ id, updated: Date.now(), status: 'ready', preview })
    return preview
  } catch (error) {
    await dropStage(database, id).catch(() => { /* Expired staging is cleaned on startup. */ })
    throw error
  }
}

const SAVE_BATCH = 1200
const LEASE_MS = 30_000

export async function recoverApplePreview(database: VitaDB, id: string): Promise<ApplePreview> {
  const journal = await database.journals.get(id)
  if (!journal || !['ready', 'committing'].includes(journal.status)) throw new Error('This import is no longer available.')
  if (journal.preview) return journal.preview
  // A v1 preview still has verified records even if its UI summary was lost.
  const count = await database.stage.where('batch').equals(id).count()
  return { id, added: count, duplicates: 0, conflicts: 0, overlaps: 0, invalid: 0,
    unsupported: 0, excluded: 0, estimatedBytes: 0, counts: {}, sources: [], recovered: true }
}

export async function commitApple(database: VitaDB, preview: ApplePreview, signal: AbortSignal, removeMissing = false,
  progress: AppleProgress = () => {}) {
  signal.throwIfAborted()
  const id = preview.id
  const token = uid()
  const tables = [database.samples, database.stage, database.journals, database.imports]
  const plan = await database.transaction('rw', tables, async () => {
    const journal = await database.journals.get(id)
    if (!journal || !['ready', 'committing'].includes(journal.status)) throw new Error('This preview expired. Please import the file again.')
    if (journal.token && Date.now() - journal.updated < LEASE_MS) throw new Error('This import is already saving. Wait briefly before resuming it.')
    if (await database.journals.where('status').anyOf('committing', 'discarding').filter(row => row.id !== id).first()) {
      throw new Error('Resume or discard the other pending Apple Health save first.')
    }
    if (removeMissing && (!preview.stale?.length || preview.staleLimited)) throw new Error('There is no eligible reconciliation preview.')
    const total = await database.stage.where('batch').equals(id).count()
    const state = journal.progress ?? { total, processed: 0, added: 0, duplicates: preview.duplicates - Math.max(0, total - preview.added) }
    await database.journals.put({ ...journal, preview, token, updated: Date.now(), status: 'committing', progress: state })
    return state
  })
  try {
    progress('Saving records', plan.processed, plan.total)
    for (;;) {
      signal.throwIfAborted()
      const state = await database.transaction('rw', tables, async () => {
        const journal = await database.journals.get(id)
        if (journal?.token !== token || !journal.progress) throw new Error('This save was interrupted.')
        const batch = await database.stage.where('batch').equals(id).limit(SAVE_BATCH).toArray()
        if (!batch.length) return undefined
        const prior = await database.samples.bulkGet(batch.map(row => row.sample.id))
        const fresh = batch.filter((_, index) => !prior[index]).map(row => row.sample)
        await database.samples.bulkAdd(fresh)
        await database.stage.bulkDelete(batch.map(row => row.key))
        signal.throwIfAborted()
        const state = { total: journal.progress.total, processed: journal.progress.processed + batch.length,
          added: journal.progress.added + fresh.length, duplicates: journal.progress.duplicates + batch.length - fresh.length }
        await database.journals.put({ ...journal, progress: state, updated: Date.now() })
        return state
      })
      if (!state) break
      progress('Saving records', state.processed, state.total)
    }

    const finalTables = removeMissing ? [...persistentStores.map(name => database.table(name)), database.snapshots, database.stage, database.journals] : tables
    return await database.transaction('rw', finalTables, async () => {
      const journal = await database.journals.get(id)
      if (journal?.token !== token || !journal.progress || journal.progress.processed !== journal.progress.total) {
        throw new Error('This save was interrupted before all records were prepared.')
      }
      let removed = 0
      if (removeMissing) {
        if ((await database.imports.orderBy('at').last())?.id !== preview.baselineImport) throw new Error('Import history changed. Resume without removing records.')
        await snapshot(database)
        signal.throwIfAborted()
        await database.samples.bulkDelete(preview.stale!.map(row => row.id))
        removed = preview.stale!.length
        await database.audit.add({ id: uid(), at: now(), item: id, action: 'reconciled ' + removed + ' absent Apple records' })
      }
      signal.throwIfAborted()
      const { added, duplicates: skipped } = journal.progress
      // This small transaction is the visibility boundary for every prepared batch.
      await database.imports.add({ id, at: now(), kind: 'apple', added, skipped, through: preview.through })
      await database.journals.delete(id)
      return { added, skipped, removed }
    })
  } catch (error) {
    await database.transaction('rw', database.journals, async () => {
      if ((await database.journals.get(id))?.token === token) await database.journals.update(id, { token: undefined, updated: Date.now() })
    }).catch(() => { /* An expired lease can be resumed. */ })
    throw error
  }
}
