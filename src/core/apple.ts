import { BlobReader, ZipReader } from '@zip.js/zip.js'
import { SaxesParser } from 'saxes'
import { appleDate, canonical, dayStart, digest, now, uid, validDate } from './common'
import { cumulative, metrics, normalize, sleepStages } from './apple-map'
import { dropStage, type VitaDB } from './db'
import type { Sample, Statistic } from './model'

export const APPLE_LIMITS = {
  fileBytes: 256 * 1024 * 1024, xmlBytes: 512 * 1024 * 1024, entries: 4096,
  ratio: 300, recordChars: 128 * 1024, depth: 48, records: 1_000_000, batch: 400,
}
type Attributes = Record<string, string>
interface Raw { tag: string; attributes: Attributes; metadata: Attributes; statistics: Attributes[] }
export interface AppleOptions { categories: string[]; zone: string; from?: string; to?: string }
export interface ApplePreview {
  id: string; counts: Record<string, number>; sources: string[]; from?: number; through?: number;
  added: number; duplicates: number; conflicts: number; overlaps: number; invalid: number;
  unsupported: number; excluded: number; estimatedBytes: number;
}
export type AppleProgress = (stage: string, bytes: number, total: number) => void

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

async function adapt(raw: Raw, options: AppleOptions): Promise<Sample | 'invalid' | 'unsupported' | 'excluded'> {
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

async function streamArchive(file: Blob, write: (part: Uint8Array) => Promise<void>, signal: AbortSignal) {
  if (file.size > APPLE_LIMITS.fileBytes) throw new Error('File exceeds the 256 MiB import limit.')
  const signature = new Uint8Array(await file.slice(0, 4).arrayBuffer())
  if (signature[0] !== 0x50 || signature[1] !== 0x4b) {
    const reader = file.stream().getReader()
    try {
      for (;;) {
        signal.throwIfAborted()
        const { value, done } = await reader.read()
        if (done) break
        await write(value)
      }
    } finally {
      await reader.cancel()
    }
    return
  }

  const reader = new ZipReader(new BlobReader(file), { useWebWorkers: false })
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
        await write(part)
      },
    }), { signal, checkSignature: true, useWebWorkers: false })
    if (extracted !== chosen.uncompressedSize) throw new Error('ZIP content is incomplete.')
  } finally {
    await reader.close()
  }
}

export async function stageApple(database: VitaDB, file: Blob, options: AppleOptions, signal: AbortSignal, progress: AppleProgress = () => {}, id: string = uid()) {
  const preview: ApplePreview = {
    id, counts: {}, sources: [], added: 0, duplicates: 0, conflicts: 0, overlaps: 0, invalid: 0,
    unsupported: 0, excluded: 0, estimatedBytes: 0,
  }
  const min = options.from ? dayStart(options.from, options.zone) : -Infinity
  const max = options.to ? dayStart(options.to, options.zone) : Infinity
  const observedSources = new Set<string>()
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
      const batch = await Promise.all(pending.slice(offset, offset + APPLE_LIMITS.batch).map(record => adapt(record, options)))
      await database.transaction('rw', database.stage, database.journals, database.samples, async () => {
        for (const sample of batch) {
          if (typeof sample === 'string') { preview[sample]++; continue }
          if (sample.end < min || sample.start >= max) { preview.excluded++; continue }
          const countsKey = sample.type.slice(0, 256)
          if (Object.hasOwn(preview.counts, countsKey) || Object.keys(preview.counts).length < 250) {
            const safeKey = /^[A-Za-z][A-Za-z0-9_ ]*$/.test(countsKey) ? countsKey : 'Other'
            preview.counts[safeKey] = (Object.hasOwn(preview.counts, safeKey) ? preview.counts[safeKey] : 0) + 1
          }
          if (observedSources.size < 250) observedSources.add(sample.source)
          preview.from = Math.min(preview.from ?? Infinity, sample.start)
          preview.through = Math.max(preview.through ?? -Infinity, sample.end)
          const key = id + ':' + sample.id
          if (await database.samples.get(sample.id) || await database.stage.get(key)) { preview.duplicates++; continue }
          const previous = await database.samples.where('identity').equals(sample.identity).first()
          if (previous) preview.conflicts++
          if (!previous && (cumulative.has(sample.metric) || sample.metric === 'sleep' || sample.metric === 'workout') &&
              await database.samples.where('[metric+start]').between([sample.metric, sample.start - 7 * 86_400_000],
                [sample.metric, sample.end], true, false).filter(row => row.end > sample.start).first()) preview.overlaps++
          await database.stage.add({ key, batch: id, sample: { ...sample, batch: id } })
          preview.estimatedBytes += canonical(sample).length * 2
          preview.added++
        }
        await database.journals.put({ id, updated: Date.now(), status: 'parsing' })
      })
    }
  }

  try {
    await streamArchive(file, async part => {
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
      progress('Reading and staging records', bytes, file.size)
    }, signal)
    parser.write(decoder.decode()).close()
    if (!seenRoot) throw new Error('No Apple Health data was found.')
    await flush()
    signal.throwIfAborted()
    preview.sources = [...observedSources].sort()
    await database.journals.put({ id, updated: Date.now(), status: 'ready' })
    return preview
  } catch (error) {
    await dropStage(database, id)
    throw error
  }
}

export async function commitApple(database: VitaDB, preview: ApplePreview, signal: AbortSignal) {
  return database.transaction('rw', database.samples, database.stage, database.journals, database.imports, async () => {
    if ((await database.journals.get(preview.id))?.status !== 'ready') throw new Error('This preview expired. Please import the file again.')
    let added = 0
    let skipped = preview.duplicates
    let cursor = preview.id + ':'
    for (;;) {
      signal.throwIfAborted()
      const batch = await database.stage.where('key').between(cursor, preview.id + ':~', false, false).limit(APPLE_LIMITS.batch).toArray()
      if (!batch.length) break
      const prior = await database.samples.bulkGet(batch.map(row => row.sample.id))
      const fresh = batch.filter((_, index) => !prior[index]).map(row => row.sample)
      await database.samples.bulkAdd(fresh)
      added += fresh.length
      skipped += batch.length - fresh.length
      cursor = batch.at(-1)!.key
    }
    signal.throwIfAborted()
    await database.imports.add({ id: preview.id, at: now(), kind: 'apple', added, skipped, through: preview.through })
    await database.stage.where('batch').equals(preview.id).delete()
    await database.journals.delete(preview.id)
    return { added, skipped }
  })
}
