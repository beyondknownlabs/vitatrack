import type { Daily } from './aggregate'
import { measured } from './chart'
import { shiftDay } from './common'

export function comparisonDates(from: string, to: string, today: string) {
  const currentEnd = to >= today ? shiftDay(today, -1) : to
  const days = Math.max(0, Math.round((Date.parse(currentEnd) - Date.parse(from)) / 86_400_000) + 1)
  return { currentEnd, days, previousStart: shiftDay(from, -days) }
}

export function comparePeriods(daily: Daily, metric: string, from: string, to: string, today: string) {
  const dates = comparisonDates(from, to, today)
  const values = Object.entries(daily)
  const summarize = (start: string, end: string) => {
    const known = values.flatMap(([date, rows]) => {
      const value = rows[metric]?.value
      return date >= start && date <= end && measured(value) ? [value] : []
    })
    const total = known.length ? known.reduce((sum, value) => sum + value, 0) : null
    return { count: known.length, average: total === null ? null : total / known.length, total,
      best: known.length ? known.reduce((max, value) => Math.max(max, value)) : null }
  }
  const current = summarize(from, dates.currentEnd)
  const previous = summarize(dates.previousStart, shiftDay(from, -1))
  const percent = current.average !== null && previous.average !== null && previous.average !== 0 ?
    (current.average - previous.average) / Math.abs(previous.average) * 100 : null
  return { current, previous, percent, days: dates.days }
}
