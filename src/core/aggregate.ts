import { cumulative } from './apple-map'
import { dayStart, localDay, shiftDay } from './common'
import type { Sample, Settings } from './model'

export function groupBy<T, K>(values: T[], key: (value: T) => K) {
  const groups = new Map<K, T[]>()
  for (const value of values) {
    const k = key(value)
    const group = groups.get(k)
    if (group) group.push(value)
    else groups.set(k, [value])
  }
  return groups
}

export interface MetricValue { value: number; unit: string; samples: number; sources: string[]; coverage: number; estimated: boolean; conflicts: number; method: string; activitySummary?: boolean }
export type Daily = Record<string, Record<string, MetricValue>>
const MINUTE = 60_000
const DAY = 24 * 60 * MINUTE

interface Interval { start: number; end: number; row: Sample }
interface Segment { start: number; end: number; row: Sample; overlap: boolean; crossSource: boolean; watchAndPhone: boolean }
export const sourceKey = (row: Sample) => row.source + (row.device ? ' · ' + row.device : '')
const rank = (row: Sample, priorities: string[]) => {
  const index = priorities.findIndex(source => source === row.source || source === sourceKey(row))
  return index < 0 ? priorities.length : index
}

function deviceClass(row: Sample) {
  const label = sourceKey(row)
  if (/\bapple\s+watch\b|\bwatch\d+(?:,\d+)?\b/i.test(label)) return 'watch'
  if (/\biphone(?:\d+(?:,\d+)?)?\b/i.test(label)) return 'phone'
  return 'other'
}

function comparePriority(a: Sample, b: Sample, priorities: string[]) {
  const configured = rank(a, priorities) - rank(b, priorities)
  if (configured) return configured
  return Number(deviceClass(b) === 'watch') - Number(deviceClass(a) === 'watch')
}

export function currentVersions(rows: Sample[]) {
  const versions = new Map<string, number>()
  for (const row of rows) if (row.syncVersion) versions.set(row.identity, Math.max(row.syncVersion, versions.get(row.identity) ?? 0))
  return rows.filter(row => !versions.has(row.identity) || row.syncVersion === versions.get(row.identity))
}

function sweep(intervals: Interval[], priority: string[], sleep = false) {
  const events = intervals.flatMap(interval => [{ at: interval.start, interval, add: true }, { at: interval.end, interval, add: false }])
    .sort((a, b) => a.at - b.at || Number(a.add) - Number(b.add))
  const active = new Set<Interval>()
  const sources = new Map<string, number>()
  let watch = 0
  let phone = 0
  const segments: Segment[] = []
  const specificity = (row: Sample) => row.value === 'in-bed' ? 2 : row.value === 'asleep' ? 1 : 0
  for (let i = 0; i < events.length;) {
    const at = events[i].at
    while (events[i]?.at === at) {
      const event = events[i++]
      if (event.add) active.add(event.interval)
      else active.delete(event.interval)
      const row = event.interval.row
      const source = sourceKey(row)
      const change = event.add ? 1 : -1
      const count = (sources.get(source) ?? 0) + change
      if (count) sources.set(source, count)
      else sources.delete(source)
      const device = deviceClass(row)
      if (device === 'watch') watch += change
      if (device === 'phone') phone += change
    }
    const next = events[i]?.at
    if (next === undefined || !active.size) continue
    const compare = (a: Sample, b: Sample) =>
      (sleep ? Number(a.value === 'in-bed') - Number(b.value === 'in-bed') : 0) ||
      comparePriority(a, b, priority) ||
      (sleep ? specificity(a) - specificity(b) : 0) ||
      (b.syncVersion ?? 0) - (a.syncVersion ?? 0) ||
      (a.end - a.start) - (b.end - b.start) || a.source.localeCompare(b.source) || a.id.localeCompare(b.id)
    let chosen: Sample | undefined
    for (const item of active) if (!chosen || compare(item.row, chosen) < 0) chosen = item.row
    segments.push({ start: at, end: next, row: chosen!, overlap: active.size > 1, crossSource: sources.size > 1, watchAndPhone: watch > 0 && phone > 0 })
  }
  return segments
}

export function aggregateMetric(rows: Sample[], start: number, end: number, priority: string[] = []): MetricValue | undefined {
  const filtered = currentVersions(rows).filter(row => typeof row.value === 'number' &&
    (!cumulative.has(row.metric) || row.start === row.end ? row.start >= start && row.start < end : row.start < end && row.end > start))
  if (!filtered.length) return undefined
  const metric = filtered[0].metric
  const unit = filtered[0].unit
  const used = new Set<Sample>()
  let conflicts = 0
  let value = 0
  let coverage = 0
  let estimated = false
  if (cumulative.has(metric)) {
    const intervals = filtered.filter(row => row.end > row.start).map(row => ({ row, start: Math.max(start, row.start), end: Math.min(end, row.end) }))
    const byRow = new Map<Sample, number>()
    const segments = sweep(intervals, priority)
    for (const segment of segments) {
      used.add(segment.row)
      const duration = segment.end - segment.start
      byRow.set(segment.row, (byRow.get(segment.row) ?? 0) + duration)
      coverage += duration
      if (segment.overlap) conflicts++
    }
    for (const [row, length] of byRow) {
      value += Number(row.value) * length / (row.end - row.start)
      if (length !== row.end - row.start) estimated = true
    }
    const pointGroups = groupBy(filtered.filter(row => row.end === row.start), row => row.start)
    let cursor = 0
    for (const [at, pointRows] of [...pointGroups].sort(([a], [b]) => a - b)) {
      while (segments[cursor] && segments[cursor].end <= at) cursor++
      if (segments[cursor]?.start <= at) { conflicts += pointRows.length; continue }
      pointRows.sort((a, b) => comparePriority(a, b, priority) || a.id.localeCompare(b.id))
      const row = pointRows[0]
      used.add(row)
      value += Number(row.value)
      conflicts += pointRows.length - 1
    }
  } else {
    const instants = groupBy(filtered, row => row.start)
    for (const pointRows of instants.values()) {
      const source = [...pointRows].sort((a, b) => comparePriority(a, b, priority) ||
        (b.syncVersion ?? 0) - (a.syncVersion ?? 0) || sourceKey(a).localeCompare(sourceKey(b)) || a.id.localeCompare(b.id))[0]
      if (metric === 'restingHR') {
        used.add(source)
        value += Number(source.value)
        conflicts += pointRows.length - 1
        continue
      }
      const seen = new Set<string>()
      for (const row of pointRows) {
        if (sourceKey(row) !== sourceKey(source) && row.end === source.end) continue
        const marker = row.end + ':' + row.value
        if (seen.has(marker)) continue
        seen.add(marker)
        used.add(row)
        value += Number(row.value)
      }
    }
    if (metric === 'weight' || metric === 'height') value = Number([...used].sort((a, b) => b.start - a.start)[0].value)
    else value /= used.size
  }
  if (!used.size) return undefined
  return { value, unit, samples: used.size, sources: [...new Set([...used].map(sourceKey))],
    coverage: coverage / (end - start), estimated, conflicts, method: cumulative.has(metric) ? 'Source-prioritized intervals' :
      ['weight', 'height'].includes(metric) ? 'Latest observation' : metric === 'restingHR' ? 'Mean of distinct resting heart rate observations' : 'Sample mean' }
}

function sleepDaily(rows: Sample[], settings: Settings, daily: Daily) {
  const sleepRows = currentVersions(rows)
  const segments = sweep(sleepRows.map(row => ({ row, start: row.start, end: row.end })), settings.priorities.sleep ?? settings.priorities['*'] ?? [], true)
  const inBed = sweep(sleepRows.filter(row => row.value === 'in-bed')
    .map(row => ({ row, start: row.start, end: row.end })), settings.priorities.sleep ?? settings.priorities['*'] ?? [], true)
  let inBedIndex = 0
  let cluster: Segment[] = []
  const flush = () => {
    if (!cluster.length) return
    const wake = cluster.at(-1)!.end
    const date = localDay(wake, settings.zone)
    if (!daily[date]) { cluster = []; return }
    const output = daily[date]
    const add = (key: string, value: number, unit: string, source: string) => {
      if (!output[key]) output[key] = { value: 0, unit, samples: 0, sources: [], estimated: false, coverage: 0, conflicts: 0, method: 'Reconciled by wake-up day' }
      output[key].value += value
      output[key].samples++
      if (!output[key].sources.includes(source)) output[key].sources.push(source)
    }
    let asleep = 0
    for (const part of cluster) {
      const stage = String(part.row.value)
      const duration = (part.end - part.start) / MINUTE
      if (stage !== 'in-bed') add('sleep:' + stage, duration, 'min', sourceKey(part.row))
      if (stage !== 'awake' && stage !== 'in-bed') {
        add('sleep', duration, 'min', sourceKey(part.row))
        asleep += duration
      }
    }
    const beginning = cluster[0].start
    while (inBed[inBedIndex]?.end <= beginning) inBedIndex++
    for (let index = inBedIndex; inBed[index]?.start < wake; index++) {
      const part = inBed[index]
      add('sleep:in-bed', (Math.min(part.end, wake) - Math.max(part.start, beginning)) / MINUTE, 'min', sourceKey(part.row))
    }
    if (asleep > 0 && asleep <= 120) add('sleep:naps', asleep, 'min', sourceKey(cluster[0].row))
    if (asleep > 120) {
      const source = sourceKey(cluster[0].row)
      const awake = cluster.filter((part, index) => part.row.value === 'awake' && cluster[index - 1]?.row.value !== 'awake').length
      add('sleep:interruptions', awake, 'count', source)
      output['sleep:bedtime'] = { value: cluster[0].start, unit: 'timestamp', samples: 1, sources: [source], estimated: false, coverage: 0, conflicts: 0, method: 'First interval of recorded sleep session' }
      output['sleep:wake'] = { ...output['sleep:bedtime'], value: wake, method: 'Last interval of recorded sleep session' }
    }
    cluster = []
  }
  const dayBoundaries = new Map<string, number>()
  const boundary = (date: string) => {
    if (!dayBoundaries.has(date)) dayBoundaries.set(date, dayStart(date, settings.zone))
    return dayBoundaries.get(date)!
  }
  const stageByDate = (segment: Segment, prefix: string) => {
    for (let start = segment.start; start < segment.end;) {
      const date = localDay(start, settings.zone)
      const end = Math.min(segment.end, boundary(shiftDay(date, 1)))
      const output = daily[date]
      if (output) {
        const stage = String(segment.row.value)
        const keys = [prefix + ':' + stage]
        if (!['awake','in-bed'].includes(stage)) keys.push(prefix)
        for (const key of keys) {
          const source = sourceKey(segment.row)
          if (!output[key]) output[key] = { value: 0, unit: 'min', samples: 0, sources: [], estimated: false,
            coverage: 0, conflicts: 0, method: 'Reconciled by calendar day' }
          output[key].value += (end - start) / MINUTE
          output[key].samples++
          if (!output[key].sources.includes(source)) output[key].sources.push(source)
        }
      }
      start = end
    }
  }
  for (const segment of inBed) stageByDate(segment, 'sleepCalendar')
  for (const segment of segments) {
    if (cluster.length && segment.start - cluster.at(-1)!.end > 90 * MINUTE) flush()
    cluster.push(segment)
    if (segment.row.value !== 'in-bed') stageByDate(segment, 'sleepCalendar')
  }
  flush()
}

export function summarize(rows: Sample[], from: string, to: string, settings: Settings,
  importedAt: ReadonlyMap<string, string> = new Map()): Daily {
  const daily: Daily = Object.create(null)
  const sorted = currentVersions(rows).sort((a, b) => a.start - b.start)
  let cursor = 0
  let active: Sample[] = []
  let start = dayStart(from, settings.zone)
  const summaryRows = groupBy(sorted.filter(row => row.summary), row => row.summary!.date)
  for (let date = from; date <= to; date = shiftDay(date, 1)) {
    const end = dayStart(shiftDay(date, 1), settings.zone)
    while (sorted[cursor]?.start < end) active.push(sorted[cursor++])
    active = active.filter(row => row.end >= start)
    const grouped = groupBy(active.filter(row => !['summary', 'sleep', 'standHour', 'workout'].includes(row.metric)), row => row.metric)
    const result: Record<string, MetricValue> = Object.create(null)
    for (const [metric, samples] of grouped) {
      const aggregate = aggregateMetric(samples, start, end, settings.priorities[metric] ?? settings.priorities['*'])
      if (aggregate) result[metric] = aggregate
    }
    const standing = active.filter(row => row.metric === 'standHour' && row.start >= start && row.start < end)
    if (standing.length) {
      result.standHours = { value: new Set(standing.filter(row => row.value === 'stood').map(row => Math.floor(row.start / 3_600_000))).size,
        unit: 'h', samples: standing.length, sources: [...new Set(standing.map(sourceKey))], coverage: 0, estimated: false, conflicts: 0, method: 'Distinct recorded standing hours' }
    }
    const summaries = summaryRows.get(date) ?? []
    if (summaries.length) {
      for (const [metric, field, unit] of [
        ['active', 'activeKcal', 'kcal'], ['exercise', 'exerciseMinutes', 'min'], ['standHours', 'standHours', 'h'],
      ] as const) {
        const priority = settings.priorities[metric] ?? settings.priorities['*'] ?? []
        const sample = summaries.filter(row => row.summary![field] !== undefined).toSorted((a, b) =>
          comparePriority(a, b, priority) || (b.syncVersion ?? 0) - (a.syncVersion ?? 0) ||
          (importedAt.get(b.batch ?? '') ?? '').localeCompare(importedAt.get(a.batch ?? '') ?? '') ||
          (b.creation ?? '').localeCompare(a.creation ?? '') || a.id.localeCompare(b.id))[0]
        if (!sample) continue
        result[metric] = { value: sample.summary![field]!, unit, samples: 1, sources: [sourceKey(sample)],
          coverage: result[metric]?.coverage ?? 0, estimated: false, conflicts: result[metric]?.conflicts ?? 0,
          method: 'Apple Activity Summary · Apple calendar date', activitySummary: true }
      }
    }
    if (result.active && result.resting) {
      result.total = { value: result.active.value + result.resting.value, unit: 'kcal', samples: result.active.samples + result.resting.samples,
        sources: [...new Set([...result.active.sources, ...result.resting.sources])], coverage: Math.min(result.active.coverage, result.resting.coverage),
        estimated: result.active.estimated || result.resting.estimated, conflicts: result.active.conflicts + result.resting.conflicts, method: 'Recorded active + resting energy' }
    }
    daily[date] = result
    start = end
  }
  sleepDaily(sorted.filter(row => row.metric === 'sleep'), settings, daily)
  return daily
}

export function energyCoverage(day: Record<string, MetricValue>, date: string, today: string) {
  if (!day.active && !day.resting) return 'No energy measurements'
  if (date >= today) return 'Partial day'
  if (!day.total || !day.active || !day.resting) return 'Incomplete daily total'
  return day.total.coverage >= 1 && !day.active.activitySummary ? 'Complete daily coverage' : 'Daily coverage unverified'
}

export function intervalOverlap(rows: Sample[], start: number, end: number) {
  const intervals = currentVersions(rows).filter(row => row.end > row.start && row.start < end && row.end > start && row.value !== 'in-bed')
    .map(row => ({ row, start: Math.max(row.start, start), end: Math.min(row.end, end) }))
  let overlapSegments = 0
  let crossSourceMinutes = 0
  let watchPhoneMinutes = 0
  for (const segment of sweep(intervals, [])) {
    if (segment.overlap) overlapSegments++
    if (segment.crossSource) crossSourceMinutes += (segment.end - segment.start) / MINUTE
    if (segment.watchAndPhone) watchPhoneMinutes += (segment.end - segment.start) / MINUTE
  }
  return { overlapSegments, crossSourceMinutes, watchPhoneMinutes }
}

export function pearson(pairs: [number, number][], minimum = 14) {
  if (pairs.length < minimum) return { count: pairs.length, r: null, reason: 'Too few paired days' }
  if (pairs.every(([x]) => x === pairs[0][0]) || pairs.every(([, y]) => y === pairs[0][1])) {
    return { count: pairs.length, r: null, reason: 'No variation in one or both metrics' }
  }
  const mean = (i: 0 | 1) => pairs.reduce((sum, pair) => sum + pair[i] / pairs.length, 0)
  const x = mean(0)
  const y = mean(1)
  let xx = 0, yy = 0, xy = 0
  for (const [a, b] of pairs) {
    xx += (a - x) ** 2
    yy += (b - y) ** 2
    xy += (a - x) * (b - y)
  }
  const r = xy / Math.sqrt(xx * yy)
  return Number.isFinite(r) ? { count: pairs.length, r: Math.max(-1, Math.min(1, r)), reason: '' } :
    { count: pairs.length, r: null, reason: 'No variation or insufficient numerical precision' }
}

export function windowBounds(from: string, to: string, zone: string) {
  return { min: dayStart(from, zone) - 8 * DAY, max: dayStart(shiftDay(to, 2), zone) }
}

export function workoutHeart(row: Sample, samples: Sample[], zones: number[]) {
  const matched = currentVersions(samples).filter(sample => sample.metric === 'heartRate' && sample.source === row.source &&
    (!sample.device || !row.device || sample.device === row.device) && sample.start >= row.start && sample.end <= row.end &&
    typeof sample.value === 'number').toSorted((a, b) => a.start - b.start)
  const duration = Array(zones.length + 1).fill(0) as number[]
  let covered = 0
  const points = [...new Map(matched.map(sample => [sample.start, sample])).values()]
  for (let index = 1; index < points.length; index++) {
    const elapsed = points[index].start - points[index - 1].start
    if (elapsed > 60_000) continue
    let zone = zones.findIndex(limit => Number(points[index - 1].value) < limit)
    if (zone < 0) zone = zones.length
    duration[zone] += elapsed / MINUTE
    covered += elapsed
  }
  const imported = row.workout?.statistics.find(stat => stat.type === 'HKQuantityTypeIdentifierHeartRate')
  return {
    points, zoneMinutes: duration, coverage: row.end > row.start ? covered / (row.end - row.start) : 0,
    average: imported?.average ?? (points.length ? points.reduce((sum, point) => sum + Number(point.value) / points.length, 0) : undefined),
    maximum: imported?.maximum ?? (points.length ? points.reduce((max, point) => Math.max(max, Number(point.value)), 0) : undefined),
    imported: imported?.average !== undefined || imported?.maximum !== undefined,
  }
}
