import assert from 'node:assert/strict'
import test from 'node:test'
import type { Daily, MetricValue } from '../src/core/aggregate'
import { barBuckets, chartDate, chartDomain, lineRuns } from '../src/core/chart'
import { comparePeriods } from '../src/core/period'

test('chart mapping preserves zeros, gaps and negative values', () => {
  const points = [{ label: '2026-12-04', value: 0 }, { label: '2026-12-05' }, { label: '2026-12-06', value: -2 },
    { label: '2026-12-07', value: 3, gapBefore: true }, { label: '2026-12-08', value: 4 }]
  assert.deepEqual(lineRuns(points), [[0], [2], [3, 4]])
  assert.equal(chartDomain([{ label: 'Missing', value: null }], 'bar'), undefined)
  assert.equal(chartDomain([{ label: 'Zero', value: 0 }], 'bar')?.min, 0)
  assert.ok(chartDomain([{ label: 'Zero', value: 0 }], 'line')!.max > 0)
  const domain = chartDomain(points, 'line')!
  assert.ok(domain.min <= -2 && domain.max >= 4)
  assert.notEqual(chartDate(points[0].label), points[0].label)
  const wide = chartDomain([{ label: 'Low', value: -Number.MAX_VALUE }, { label: 'High', value: Number.MAX_VALUE }], 'line')!
  assert.ok([wide.min, wide.max, wide.scale, ...wide.ticks].every(Number.isFinite))
  assert.ok(wide.min < wide.max)
})

test('long bar series retains earlier observations without treating empty groups as zero', () => {
  const rows = Array.from({ length: 181 }, (_, index) => ({ label: String(index), value: index === 0 ? 14 : index === 180 ? 0 : null }))
  const result = barBuckets(rows)
  assert.equal(result[0].value, 14)
  assert.equal(result[0].recordedPoints, 1)
  assert.equal(result[1].value, null)
  assert.equal(result.at(-1)?.value, 0)
  assert.ok(result.length < 90)
})

test('comparison uses equal completed periods, omits missing dates and avoids dividing by zero', () => {
  const steps = (value: number) => ({ steps: { value } as MetricValue })
  const days: Daily = {
    '2026-12-01': steps(100), '2026-12-02': {}, '2026-12-03': steps(0),
    '2026-12-04': steps(100), '2026-12-05': {}, '2026-12-06': steps(100), '2026-12-07': steps(5000),
  }
  const result = comparePeriods(days, 'steps', '2026-12-04', '2026-12-07', '2026-12-07')
  assert.equal(result.days, 3)
  assert.equal(result.current.total, 200)
  assert.equal(result.current.count, 2)
  assert.equal(result.previous.average, 50)
  assert.equal(result.percent, 100)
  assert.equal(comparePeriods(days, 'steps', '2026-12-04', '2026-12-04', '2026-12-07').percent, null)
  assert.equal(comparePeriods(days, 'steps', '2026-12-07', '2026-12-07', '2026-12-07').current.average, null)
})
