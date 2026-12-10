import assert from 'node:assert/strict'
import { assertChartPaint } from './chart-paint-check.mjs'
import { BlobWriter, TextReader, ZipWriter } from '@zip.js/zip.js'

const day = (date, clock = '08:00:00') => '2026-' + date + ' ' + clock + ' +0800'
const sample = (type, unit, value, date, instantaneous = false) =>
  '<Record type="HKQuantityTypeIdentifier' + type + '" unit="' + unit + '" value="' + value +
  '" sourceName="Synthetic Apple Watch" startDate="' + day(date) + '" endDate="' +
  day(date, instantaneous ? '08:00:00' : '09:00:00') + '"/>'
const sleep = (date, prior) =>
  '<Record type="HKCategoryTypeIdentifierSleepAnalysis" value="HKCategoryValueSleepAnalysisAsleepCore" sourceName="Synthetic Apple Watch"' +
  ' startDate="' + day(prior, '23:00:00') + '" endDate="' + day(date, '06:00:00') + '"/>'

export async function auditCharts(page) {
  const mainNav = page.getByRole('navigation', { name: 'Main navigation' })
  const fitness = page.getByRole('navigation', { name: 'Fitness views' })
  await mainNav.getByRole('button', { name: 'Fitness', exact: true }).click()
  await fitness.getByRole('button', { name: 'Energy', exact: true }).click()
  await page.getByRole('figure', { name: 'Active energy', exact: true }).getByText('No measurements in this period.').waitFor()

  const records = [
    ...[['09-01', 700], ['12-02', 200], ['12-04', 1000], ['12-05', 1400], ['12-06', 0],
      ['12-07', 1800], ['12-08', 2000], ['12-09', 2200]].map(([date, value]) => sample('StepCount', 'count', value, date)),
    sample('ActiveEnergyBurned', 'kcal', 150, '12-04'), sample('ActiveEnergyBurned', 'kcal', 210, '12-09'),
    sample('BasalEnergyBurned', 'kcal', 60, '12-04'), sample('BasalEnergyBurned', 'kcal', 65, '12-09'),
    sample('AppleExerciseTime', 'min', 30, '12-04'), sample('AppleExerciseTime', 'min', 45, '12-09'),
    ...[['12-04', 58], ['12-05', 59], ['12-07', 61], ['12-08', 62]].map(([date, value]) => sample('RestingHeartRate', 'count/min', value, date, true)),
    sleep('12-05', '12-04'), sleep('12-06', '12-05'),
    sample('BodyMass', 'kg', 72, '12-06', true),
  ]
  const zip = new ZipWriter(new BlobWriter(), { useWebWorkers: false })
  await zip.add('apple_health_export/export.xml', new TextReader('<HealthData>' + records.join('') + '</HealthData>'), { useWebWorkers: false })
  const buffer = Buffer.from(await (await zip.close()).arrayBuffer())
  await page.getByRole('banner').getByRole('button', { name: 'Import Centre', exact: true }).click()
  await page.getByLabel('Apple Health export').setInputFiles({ name: 'chart-check.zip', mimeType: 'application/zip', buffer })
  await page.getByRole('button', { name: 'Preview import', exact: true }).click()
  await page.getByText(records.length + ' candidates · 0 exact duplicates').waitFor()
  await page.getByRole('button', { name: 'Confirm Apple Health import', exact: true }).click()
  await page.getByText(records.length + ' records saved · 0 duplicates skipped').waitFor()
  await mainNav.getByRole('button', { name: 'Fitness', exact: true }).click()
  await fitness.getByRole('button', { name: 'Movement', exact: true }).click()

  const steps = page.getByRole('figure', { name: /^Recorded steps by date/ })
  const bars = steps.locator('[data-chart-mark="bar"]')
  if (await bars.count() < 6) await bars.nth(5).waitFor({ state: 'visible' })
  assert.equal(await bars.count(), 6)
  assert.equal(await steps.locator('[data-chart-mark="zero"]').count(), 1)
  assert.equal(await steps.locator('svg[data-chart-kind]').getAttribute('data-chart-kind'), 'bar')
  const plot = await steps.locator('svg[data-chart-kind]').boundingBox()
  const bar = await bars.first().boundingBox()
  assert.ok(plot && plot.width >= 220 && plot.height >= 195)
  assert.ok(bar && bar.width >= 1 && bar.height > 5)
  const stepSvg = steps.locator('svg[data-chart-kind="bar"]')
  await assertChartPaint(page, stepSvg, '[data-chart-mark="bar"]:not(.chart-partial-fill)')
  await assertChartPaint(page, stepSvg, '[data-chart-mark="zero"]')
  await steps.locator('svg text').filter({ hasText: /^Dec 4$/ }).waitFor()
  await steps.getByText('Dec 10 · Partial', { exact: true }).waitFor()
  await page.getByText('+600%', { exact: false }).waitFor()
  await page.getByRole('button', { name: 'Set a step goal' }).waitFor()
  assert.deepEqual(await fitness.getByRole('button').allTextContents(), ['Workouts', 'Pickleball', 'Movement', 'Energy'])
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  const touch = steps.locator('.chart-hit-area')
  const touchBounds = await touch.boundingBox()
  assert.ok(touchBounds)
  await touch.tap({ position: { x: touchBounds.width * 2.5 / 7, y: 70 } })
  await steps.getByRole('status').getByText('0 steps', { exact: true }).waitFor()

  const period = page.getByRole('combobox', { name: /^Period/ })
  await period.selectOption('30')
  await steps.getByText('Dec 10 · Partial', { exact: true }).waitFor()
  const firstUneven = await steps.locator('.chart-hit-area').boundingBox()
  assert.ok(firstUneven)
  await steps.locator('.chart-hit-area').tap({ position: { x: firstUneven.width * .52, y: 70 } })
  await steps.getByRole('status').getByText('No measurement', { exact: true }).waitFor()
  await period.selectOption('90')
  assert.equal(await page.getByLabel('From', { exact: true }).inputValue(), '2026-09-12')
  await assertChartPaint(page, stepSvg, '[data-chart-mark="bar"]:not(.chart-partial-fill)')
  await period.selectOption('all')
  assert.equal(await page.getByLabel('From', { exact: true }).inputValue(), '2026-09-01')
  await steps.getByText('Bars sum recorded values within each date group.', { exact: true }).waitFor()
  await period.selectOption('custom')
  await page.getByLabel('From', { exact: true }).fill('2026-12-04')
  await period.selectOption('7')
  await bars.nth(5).waitFor({ state: 'visible' })

  const dark = await bars.first().evaluate(element => getComputedStyle(element).fill)
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  await page.getByLabel('Theme', { exact: true }).selectOption('light')
  await page.waitForFunction(() => document.documentElement.dataset.theme === 'light')
  await mainNav.getByRole('button', { name: 'Fitness', exact: true }).click()
  await fitness.getByRole('button', { name: 'Movement', exact: true }).click()
  await bars.nth(5).waitFor({ state: 'visible' })
  assert.notEqual(await bars.first().evaluate(element => getComputedStyle(element).fill), dark)
  await assertChartPaint(page, stepSvg, '[data-chart-mark="bar"]:not(.chart-partial-fill)')
  await page.getByRole('figure', { name: /^Recorded exercise by date/ }).locator('svg[data-chart-kind="bar"]').waitFor()
  await fitness.getByRole('button', { name: 'Energy', exact: true }).click()
  const energy = page.getByRole('figure', { name: /^Total energy burned/ }).locator('svg[data-chart-kind="bar"]')
  await assertChartPaint(page, energy, '[data-chart-mark="bar"]')

  await mainNav.getByRole('button', { name: 'Health', exact: true }).click()
  const sleepLine = page.getByRole('figure', { name: /^Sleep duration/ }).locator('[data-chart-mark="line"]')
  await sleepLine.waitFor({ state: 'attached' })
  assert.ok(await sleepLine.evaluate(path => path.getTotalLength() > 0 && Number.parseFloat(getComputedStyle(path).strokeWidth) > 0))
  await assertChartPaint(page, page.getByRole('figure', { name: /^Sleep duration/ }).locator('svg[data-chart-kind="line"]'), '[data-chart-mark="line"]', 'stroke')
  await page.getByRole('button', { name: 'Heart', exact: true }).click()
  const resting = page.getByRole('figure', { name: /^Resting heart rate/ })
  await resting.locator('[data-chart-mark="line"]').nth(1).waitFor({ state: 'attached' })
  assert.equal(await resting.locator('[data-chart-mark="line"]').count(), 2)
  await assertChartPaint(page, resting.locator('svg[data-chart-kind="line"]'), '[data-chart-mark="line"]', 'stroke')
  await page.getByRole('button', { name: 'Body', exact: true }).click()
  const weight = page.getByRole('figure', { name: /^Recorded weight/ }).locator('svg[data-chart-kind="line"]')
  await weight.locator('[data-chart-mark="point"]').waitFor()
  assert.equal(await weight.locator('[data-chart-mark="point"]').count(), 1)
  assert.equal(await weight.locator('[data-chart-mark="line"]').count(), 0)
  await assertChartPaint(page, weight, '.chart-selected', 'stroke')

  await mainNav.getByRole('button', { name: 'Insights', exact: true }).click()
  await assertChartPaint(page, page.getByRole('figure', { name: /^Steps by day/ }).locator('svg[data-chart-kind="bar"]'), '[data-chart-mark="bar"]')
  await assertChartPaint(page, page.getByRole('figure', { name: /^Seven-day moving average/ }).locator('svg[data-chart-kind="line"]'), '[data-chart-mark="line"]', 'stroke')
  await page.getByRole('button', { name: 'Reports', exact: true }).click()
  await assertChartPaint(page, page.getByRole('figure', { name: /^Steps (count|steps)$/ }).locator('svg[data-chart-kind="bar"]'), '[data-chart-mark="bar"]')
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  await page.getByLabel('Theme', { exact: true }).selectOption('dark')
  await page.waitForFunction(() => document.documentElement.dataset.theme === 'dark')
  await page.getByLabel('Target', { exact: true }).fill('2000')
  await page.getByRole('button', { name: 'Save goal', exact: true }).click()
  await page.getByText('Saved on this device.', { exact: true }).waitFor()
  await mainNav.getByRole('button', { name: 'Today', exact: true }).click()
  await assertChartPaint(page, page.getByRole('img', { name: 'Activity goal rings' }), '.ring-lime .ring-value', 'stroke')
  await page.getByRole('banner').getByRole('button', { name: 'Import Centre', exact: true }).click()
}
