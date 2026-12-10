export interface ChartPoint {
  label: string
  value?: number | null
  time?: number
  gapBefore?: boolean
  partial?: boolean
  recordedPoints?: number
  groupSize?: number
}

export type ChartKind = 'bar' | 'line'
export const measured = (value?: number | null): value is number => typeof value === 'number' && Number.isFinite(value)

const barMetrics = new Set(['steps', 'active', 'resting', 'total', 'exercise', 'workoutMinutes', 'energyKcal', 'dietEnergy'])
export const chartKind = (metric: string): ChartKind => barMetrics.has(metric) ? 'bar' : 'line'

const dayFormat = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' })
const monthFormat = new Intl.DateTimeFormat(undefined, { month: 'short', year: 'numeric', timeZone: 'UTC' })
export function chartDate(label: string) {
  if (/^\d{4}-\d{2}-\d{2}$/.test(label)) return dayFormat.format(new Date(label + 'T12:00:00Z'))
  if (/^\d{4}-\d{2}$/.test(label)) return monthFormat.format(new Date(label + '-01T12:00:00Z'))
  return label
}

export function barBuckets(points: ChartPoint[], limit = 90) {
  const size = Math.ceil(points.length / limit)
  if (size <= 1) return points
  const result: ChartPoint[] = []
  for (let start = 0; start < points.length; start += size) {
    const group = points.slice(start, start + size)
    const known = group.flatMap(point => measured(point.value) ? [point.value] : [])
    const total = known.reduce((sum, value) => sum + value, 0)
    result.push({
      label: group.length === 1 ? chartDate(group[0].label) : chartDate(group[0].label) + ' – ' + chartDate(group.at(-1)!.label),
      value: known.length && measured(total) ? total : null,
      recordedPoints: known.length,
      groupSize: group.length,
      partial: group.some(point => point.partial),
    })
  }
  return result
}

export function chartDomain(points: ChartPoint[], kind: ChartKind) {
  let min = Infinity
  let max = -Infinity
  for (const point of points) if (measured(point.value)) {
    min = Math.min(min, point.value)
    max = Math.max(max, point.value)
  }
  if (!Number.isFinite(min)) return undefined
  const magnitude = Math.max(Math.abs(min), Math.abs(max))
  const scale = magnitude > 1e100 || (magnitude > 0 && magnitude < 1e-100) ? magnitude : 1
  min /= scale
  max /= scale
  if (kind === 'bar') {
    min = Math.min(min, 0)
    max = Math.max(max, 0)
    if (min === max) max = 1
  } else if (min === max) {
    const padding = Math.max(Math.abs(min) * .03, 1)
    min -= padding
    max += padding
  }
  const rawStep = (max - min) / 4
  const power = 10 ** Math.floor(Math.log10(rawStep))
  const step = ([1, 2, 2.5, 5, 10].find(multiple => multiple >= rawStep / power) ?? 10) * power
  const low = Math.floor(min / step)
  const high = Math.ceil(max / step)
  return { scale, min: low * step, max: high * step, ticks: Array.from({ length: high - low + 1 }, (_, i) => (low + i) * step) }
}

export function lineRuns(points: ChartPoint[]) {
  const runs: number[][] = []
  let current: number[] | undefined
  points.forEach((point, index) => {
    if (!measured(point.value)) { current = undefined; return }
    if (!current || point.gapBefore) {
      current = []
      runs.push(current)
    }
    current.push(index)
  })
  return runs
}

export function dailyPoints<T extends { value: number }>(rows: [string, Record<string, T>][], metric: string, today: string) {
  return rows.map(([label, row]) => ({ label, value: row[metric]?.value, partial: label === today && measured(row[metric]?.value) }))
}

export const nutrientUnit = (metric: string) => metric.endsWith('Kcal') ? 'kcal' : metric.endsWith('Ml') ? 'mL' :
  /Mcg/.test(metric) ? 'µg' : /Mg/.test(metric) ? 'mg' : 'g'
