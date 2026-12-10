import { groupBy, intervalOverlap, sourceKey, type MetricValue } from './aggregate'
import { cumulative } from './apple-map'
import { dayStart, shiftDay } from './common'
import type { Sample } from './model'

export const dailyChecks = ['steps', 'active', 'resting', 'total', 'exercise', 'sleep', 'restingHR'] as const

export interface QualityMetric {
  metric: string
  records: number
  sources: { name: string; count: number }[]
  visibleValue?: MetricValue
  overlap?: ReturnType<typeof intervalOverlap>
}

export function qualityForDay(rows: Sample[], values: Record<string, MetricValue>, date: string, zone: string) {
  const start = dayStart(date, zone)
  const end = dayStart(shiftDay(date, 1), zone)
  const included = rows.filter(row => {
    if (row.summary) return row.summary.date === date
    const interval = cumulative.has(row.metric) || row.metric === 'sleep' || row.metric === 'workout'
    if (!interval || row.start === row.end) return row.start >= start && row.start < end
    return row.start < end && row.end > start
  })
  const groups = groupBy(included, row => row.metric)
  const keys = new Set([...dailyChecks, ...groups.keys()])
  return { records: included.length, metrics: [...keys].map((metric): QualityMetric => {
    const samples = groups.get(metric) ?? []
    const sources = [...groupBy(samples, sourceKey)].map(([name, sourceRows]) =>
      ({ name, count: sourceRows.length })).sort((a, b) => b.count - a.count || a.name.localeCompare(b.name))
    return {
      metric, records: samples.length, sources, visibleValue: values[metric],
      overlap: cumulative.has(metric) || metric === 'sleep' ? intervalOverlap(samples, start, end) : undefined,
    }
  }) }
}

export type DayQuality = ReturnType<typeof qualityForDay>
