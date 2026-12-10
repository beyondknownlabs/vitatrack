import 'fake-indexeddb/auto'
import { readFile } from 'node:fs/promises'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { BlobWriter, TextReader, ZipWriter } from '@zip.js/zip.js'
import { VitaDB, defaults, dropStage, readDataset, withCommittedSamples } from '../src/core/db'
import { appleDate, dayStart, instantFor, localDay, uid } from '../src/core/common'
import { commitApple, recoverApplePreview, stageApple } from '../src/core/apple'
import { aggregateMetric, energyCoverage, pearson, summarize, workoutHeart } from '../src/core/aggregate'
import { decryptBackup, makeBackup, planRestore, restoreBackup, validateDataset } from '../src/core/backup'
import { commitNutrition, exportDays, nutrientKeys, parseNutrition, planNutrition, recipeServing, subtotal, type Decisions } from '../src/core/nutrition'
import { qualityForDay } from '../src/core/quality'
import { csvCell } from '../src/core/reports'
import type { Envelope, Sample } from '../src/core/model'

const fixtureText = await readFile(new URL('../docs/nutrition-example-v1.json', import.meta.url), 'utf8')
const fixture: Envelope = JSON.parse(fixtureText)
const consider: Decisions = { useIncoming: [], restore: [], keepComplete: false }
const settings = { ...defaults, zone: 'Asia/Manila' }
const stamp = '2026-12-10 08:00:00 +0800'
const later = '2026-12-10 09:00:00 +0800'
const signal = () => new AbortController().signal
const options = { zone: settings.zone, categories: ['movement', 'workouts', 'energy', 'sleep', 'heart'] }
const record = (type: string, unit: string, value: string, start = stamp, end = later, source = 'Synthetic Watch') =>
  '<Record type="HKQuantityTypeIdentifier' + type + '" unit="' + unit + '" value="' + value + '" sourceName="' + source +
  '" startDate="' + start + '" endDate="' + end + '"/>'
const xml = (text: string) => '<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE HealthData [<!ELEMENT HealthData ANY>]>\n<HealthData>' + text + '</HealthData>'
const representative = xml([
  record('StepCount', 'count', '540'), record('ActiveEnergyBurned', 'kJ', '418.4'), record('BasalEnergyBurned', 'kcal', '40'),
  record('OxygenSaturation', 'fraction', '.97'), record('OxygenSaturation', '%', '96'), record('StepCount', 'kg', '3'),
  record('DietaryWater', 'mL', '240'), record('UnsupportedSyntheticThing', 'count', '7'),
  '<Workout workoutActivityType="HKWorkoutActivityTypePickleball" duration="60" durationUnit="min" startDate="' + stamp +
    '" endDate="' + later + '" sourceName="Synthetic Watch" totalEnergyBurned="300" totalEnergyBurnedUnit="kcal" totalDistance="2" totalDistanceUnit="km">' +
    '<WorkoutStatistics type="HKQuantityTypeIdentifierActiveEnergyBurned" sum="200" unit="kcal"/>' +
    '<WorkoutStatistics type="HKQuantityTypeIdentifierHeartRate" average="130" maximum="160" unit="count/min"/></Workout>',
  '<Workout workoutActivityType="HKWorkoutActivityTypeWalking" startDate="' + stamp + '" endDate="' + later +
    '" sourceName="Synthetic Watch" totalDistance="0.5" totalDistanceUnit="mi" totalEnergyBurned="80" totalEnergyBurnedUnit="kcal"/>',
  '<ActivitySummary dateComponents="2026-12-10" activeEnergyBurned="120" activeEnergyBurnedUnit="kcal" appleExerciseTime="35" appleStandHours="5"/>',
].join('\n'))

async function zip(path: string, content: string) {
  const writer = new ZipWriter(new BlobWriter('application/zip'), { useWebWorkers: false })
  await writer.add(path, new TextReader(content), { useWebWorkers: false })
  return writer.close()
}
async function withDb(fn: (database: VitaDB) => Promise<void>) {
  const db = new VitaDB('test-' + uid())
  try { await fn(db) } finally { await db.delete() }
}
async function importNutrition(db: VitaDB, value: Envelope, choices = consider) {
  const expected = await planNutrition(db, value)
  return commitNutrition(db, value, expected, choices)
}

test('ZIP, older and newer workouts, units, source rules and duplicate reimport', () => withDb(async db => {
  const archive = await zip('apple_health_export/export.xml', representative)
  const preview = await stageApple(db, archive, options, signal())
  assert.equal(preview.added, 8)
  assert.equal(preview.invalid, 1)
  assert.equal(preview.excluded, 1)
  assert.equal(preview.unsupported, 1)
  assert.equal(await db.samples.count(), 0)
  await commitApple(db, preview, signal())
  const stored = await db.samples.toArray()
  assert.equal(stored.find(row => row.metric === 'steps')?.value, 540)
  assert.ok(Math.abs(Number(stored.find(row => row.metric === 'active')?.value) - 100) < 1e-9)
  assert.deepEqual(stored.filter(row => row.metric === 'oxygen').map(row => row.value).sort(), [96, 97])
  const pickleball = stored.find(row => row.workout?.label === 'Pickleball')!
  assert.equal(pickleball.workout?.activeKcal, 200)
  assert.equal(pickleball.workout?.totalKcal, 300)
  assert.equal(workoutHeart(pickleball, [], []).maximum, 160)
  assert.equal(stored.find(row => row.workout?.label === 'Walking')?.workout?.distanceKm, .804672)
  const day = summarize(stored, '2026-12-10', '2026-12-10', settings)['2026-12-10']
  assert.equal(day.active.value, 120)
  assert.equal(day.total.value, 160)
  const again = await stageApple(db, new Blob([representative]), options, signal())
  assert.equal(again.duplicates, 8)
  assert.equal((await commitApple(db, again, signal())).added, 0)
  assert.equal(await db.stage.count(), 0)
}))

test('malformed or unsafe archives and cancellation do not change committed data', () => withDb(async db => {
  const initial = await stageApple(db, new Blob([xml(record('StepCount', 'count', '5'))]), options, signal())
  await commitApple(db, initial, signal())
  for (const payload of [
    new Blob(['<HealthData><Record></HealthData>']),
    new Blob(['<!DOCTYPE HealthData SYSTEM "https://invalid.example/test"><HealthData/>']),
    new Blob(['<!DOCTYPE HealthData [<!ENTITY secret "synthetic">]><HealthData/>']),
    new Blob(['<HealthData>' + ' '.repeat(131200) + '</HealthData>']),
    new Blob([new Uint8Array([0x50, 0x4b, 3, 4, 1])]),
    await zip('empty.txt', 'example'),
  ]) {
    await assert.rejects(stageApple(db, payload, options, signal()))
    assert.equal(await db.stage.count(), 0)
    assert.equal(await db.journals.count(), 0)
  }
  const controller = new AbortController()
  controller.abort()
  await assert.rejects(stageApple(db, new Blob([representative]), options, controller.signal))
  const preview = await stageApple(db, new Blob([representative]), options, signal())
  await assert.rejects(commitApple(db, preview, controller.signal))
  assert.equal(await db.samples.count(), 1)
  await commitApple(db, preview, signal())
  assert.equal(await db.samples.count(), 9)
}))

test('large synthetic XML and ZIP stream with cancellation before activation', () => withDb(async db => {
  const start = Date.parse('2024-01-01T00:00:00Z')
  const rows = Array.from({ length: 12_000 }, (_, index) => {
    const time = new Date(start + index * 1000).toISOString()
    if (index % 2) return record('HeartRate', 'count/min', String(60 + index % 30), time, time)
    const end = new Date(start + (index + 1) * 1000).toISOString()
    return record('StepCount', 'count', '2', time, end)
  })
  const file = new Blob([xml(rows.join('\n'))])
  assert.ok(file.size > 2_000_000)
  const controller = new AbortController()
  await assert.rejects(stageApple(db, file, options, controller.signal, (_stage, processed) => {
    if (processed >= 120_000) controller.abort()
  }))
  assert.equal(await db.samples.count(), 0)
  assert.equal(await db.stage.count(), 0)
  const archive = await zip('apple_health_export/export.xml', await file.text())
  const preview = await stageApple(db, archive, options, signal())
  console.log('Synthetic streaming fixture: ' + file.size + ' bytes XML, ' + archive.size + ' bytes ZIP.')
  assert.equal(preview.added, 12_000)
  assert.equal(preview.overlaps, 0)
  assert.equal(await db.samples.count(), 0)
  const interruption = new AbortController()
  await assert.rejects(commitApple(db, preview, interruption.signal, false, (_stage, prepared) => {
    if (prepared >= 1200) interruption.abort()
  }))
  assert.equal(await db.samples.count(), 1200)
  assert.equal(await withCommittedSamples(db, visible => db.samples.filter(visible).count()), 0)
  assert.equal((await readDataset(db)).samples.length, 0)
  const recovered = await recoverApplePreview(db, preview.id)
  const commit = await commitApple(db, recovered, signal())
  assert.equal(commit.added, 12_000)
  assert.equal(await withCommittedSamples(db, visible => db.samples.filter(visible).count()), 12_000)
  assert.equal(await db.stage.count(), 0)
  await dropStage(db, preview.id)
  assert.equal(await db.samples.count(), 12_000)
}))

test('interval selection, sleep wake day, missing coverage, and DST transitions', async () => withDb(async db => {
  const preview = await stageApple(db, new Blob([xml([
    record('StepCount', 'count', '60', '2026-12-09 23:30:00 +0800', '2026-12-10 00:30:00 +0800', 'Phone'),
    record('StepCount', 'count', '40', '2026-12-10 00:00:00 +0800', '2026-12-10 00:15:00 +0800', 'Watch'),
    '<Record type="HKCategoryTypeIdentifierSleepAnalysis" value="HKCategoryValueSleepAnalysisAsleep" sourceName="Phone" startDate="2026-12-09 23:00:00 +0800" endDate="2026-12-10 06:00:00 +0800"/>',
    '<Record type="HKCategoryTypeIdentifierSleepAnalysis" value="HKCategoryValueSleepAnalysisAsleepREM" sourceName="Watch" startDate="2026-12-10 01:00:00 +0800" endDate="2026-12-10 02:00:00 +0800"/>',
  ].join('\n'))]), options, signal())
  assert.equal(preview.overlaps, 2)
  await commitApple(db, preview, signal())
  const rows = await db.samples.toArray()
  const daily = summarize(rows, '2026-12-09', '2026-12-11', { ...settings, priorities: { steps: ['Watch', 'Phone'], sleep: ['Watch'] } })
  assert.equal(daily['2026-12-09'].steps.value, 30)
  assert.equal(daily['2026-12-10'].steps.value, 55)
  assert.equal(daily['2026-12-10'].steps.estimated, true)
  assert.equal(daily['2026-12-10'].sleep.value, 420)
  assert.equal(daily['2026-12-10']['sleep:rem'].value, 60)
  assert.equal(daily['2026-12-09'].sleep, undefined)
  assert.equal(daily['2026-12-09'].sleepCalendar.value, 60)
  assert.equal(daily['2026-12-10'].sleepCalendar.value, 360)
  assert.equal(daily['2026-12-11'].steps, undefined)
  const spring = dayStart('2026-03-09', 'America/New_York') - dayStart('2026-03-08', 'America/New_York')
  const fall = dayStart('2026-11-02', 'America/New_York') - dayStart('2026-11-01', 'America/New_York')
  assert.equal(spring / 3_600_000, 23)
  assert.equal(fall / 3_600_000, 25)
  assert.throws(() => instantFor('2026-11-01', '01:30', 'America/New_York'))
  assert.equal(localDay(instantFor('2026-03-08', '03:15', 'America/New_York'), 'America/New_York'), '2026-03-08')
  assert.equal(appleDate('2026-02-30 10:00:00 +0800'), null)
}))

test('discrete samples and workout heart matching keep gaps and coverage visible', () => {
  const start = Date.parse(stamp)
  const sample = (id: string, added: number, value: number, source = 'Watch'): Sample => ({
    id, identity: id, type: 'HKQuantityTypeIdentifierHeartRate', metric: 'heartRate', start: start + added, end: start + added, value, source, unit: 'bpm',
    originalStart: stamp, originalEnd: stamp,
  })
  const rows = [sample('a', 0, 100), sample('b', 30_000, 120), sample('c', 120_000, 130), sample('d', 130_000, 220, 'Phone')]
  const workout = { ...rows[0], metric: 'workout', end: start + 180_000, value: 3 }
  const heart = workoutHeart(workout, rows, [110, 150])
  assert.equal(heart.points.length, 3)
  assert.equal(heart.maximum, 130)
  assert.equal(heart.zoneMinutes[0], .5)
  assert.equal(heart.coverage, 1 / 6)
  assert.equal(aggregateMetric(rows.slice(0, 3), start, workout.end)?.samples, 3)
})

test('official fixture and schema constraints including fences, time zones, range and rejected entries', () => {
  const result = parseNutrition('```json\n' + fixtureText + '\n```')
  assert.deepEqual(result.value, fixture)
  assert.deepEqual(result.rejected, [])
  assert.equal(nutrientKeys.length, 42)
  for (const mutate of [
    (copy: Envelope) => { copy.timeZone = 'Unknown/Place' },
    (copy: Envelope) => { copy.days[0].date = '2026-02-30' },
    (copy: Envelope) => { copy.days.push(copy.days[0]) },
    (copy: Envelope) => { copy.days[0].deletedEntries = [{ id: copy.days[0].entries[0].id, revision: 2 }] },
    (copy: Envelope) => { (copy as { schemaVersion: string }).schemaVersion = '2.0.0' },
  ]) {
    const copy = structuredClone(fixture)
    mutate(copy)
    assert.throws(() => parseNutrition(JSON.stringify(copy)))
  }
  const copy = structuredClone(fixture)
  copy.days[0].entries[0].quantity.amount = 0
  copy.days[0].entries[1].nutrientOverrides = { energyKcal: { method: 'test', sourceIndex: 3 } }
  const invalid = parseNutrition(JSON.stringify(copy))
  assert.equal(invalid.rejected.length, 2)
  assert.equal(invalid.value.days[0].entries.length, 0)
})

test('nutrition revisions, new day batches, conflicts, tombstones, moved IDs and completeness', () => withDb(async db => {
  assert.equal(await importNutrition(db, fixture), 2)
  assert.equal(await importNutrition(db, fixture), 0)
  const copy = structuredClone(fixture)
  copy.days[0].status = 'complete'
  copy.days[0].revision++
  const entry = copy.days[0].entries[0]
  entry.nutrients.energyKcal = 170
  const plan = await planNutrition(db, copy)
  assert.equal(plan.rows[0].status, 'conflict')
  await commitNutrition(db, copy, plan, { ...consider, useIncoming: ['item:' + entry.id], keepComplete: true })
  assert.equal((await db.items.get(entry.id))?.entry?.nutrients.energyKcal, 170)
  const newer = structuredClone(copy)
  newer.days[0].entries.shift()
  newer.days.push({ date: '2026-12-11', revision: 1, status: 'partial', entries: [{ ...entry, revision: 3 }], deletedEntries: [] })
  await importNutrition(db, newer)
  assert.equal((await db.items.get(entry.id))?.date, '2026-12-11')
  assert.equal((await db.days.get('2026-12-10'))?.status, 'partial')
  const del = structuredClone(newer)
  del.days[1].entries = []
  del.days[1].deletedEntries = [{ id: entry.id, revision: 4 }]
  await importNutrition(db, del)
  assert.equal((await db.items.get(entry.id))?.deleted?.revision, 4)
  await importNutrition(db, newer)
  assert.equal((await db.items.get(entry.id))?.deleted?.revision, 4)
  const restored = structuredClone(newer)
  restored.days[1].entries[0].revision = 5
  await importNutrition(db, restored)
  assert.ok((await db.items.get(entry.id))?.deleted)
  await importNutrition(db, restored, { ...consider, restore: [entry.id] })
  assert.equal((await exportDays(db, settings.zone, '2026-12-10', '2026-12-11')).days[1].entries[0].id, entry.id)
  const newerPlan = await planNutrition(db, restored)
  await db.items.update(entry.id, { revision: 6 })
  await assert.rejects(commitNutrition(db, restored, newerPlan, consider), /changed/)
}))

test('legitimate repeated meals, zeros, unknowns, recipe snapshot, safe CSV and correlation guards', () => withDb(async db => {
  const first = fixture.days[0].entries[0]
  const second = fixture.days[0].entries[1]
  assert.deepEqual(subtotal([first, second], 'energyKcal'), { value: 155, known: 2, total: 2 })
  assert.deepEqual(subtotal([first, second], 'vitaminDMcg'), { value: null, known: 0, total: 2 })
  assert.equal(subtotal([first], 'fiberG').value, 0)
  const recipe = { id: 'demo-recipe', revision: 1, name: 'Synthetic recipe', servings: 2, ingredients: [first, second] }
  const served = recipeServing(recipe, .5)
  assert.equal(served.nutrients.energyKcal, 38.75)
  assert.equal(served.nutrients.vitaminDMcg, null)
  assert.equal(served.sources[0].referenceId, 'demo-recipe:1')
  assert.notEqual(served.id, recipeServing({ ...recipe, revision: 2 }, .5).id)
  await importNutrition(db, fixture)
  const repeat = structuredClone(fixture)
  repeat.days[0].entries[0].id = 'another-synthetic-egg'
  const plan = await planNutrition(db, repeat)
  assert.equal(plan.rows[0].possibleDuplicate, true)
  await commitNutrition(db, repeat, plan, consider)
  assert.equal(await db.items.count(), 3)
  assert.equal(pearson(Array(14).fill([1, 1])).r, null)
  assert.equal(pearson([[1,3],[2,6]], 3).r, null)
  assert.equal(pearson(Array.from({ length: 14 }, (_, i) => [i, -i])).r, -1)
  assert.equal(csvCell(' =cmd(1)'), '"\' =cmd(1)"')
  assert.equal(csvCell('A,"B"'), '"A,""B"""')
}))

test('encrypted backup authenticates header and ciphertext, restores atomically, and merges idempotently', () => withDb(async source => {
  await importNutrition(source, fixture)
  await source.settings.add({ ...settings, hydration: 'apple' })
  const pass = 'synthetic passphrase only'
  const file = await makeBackup(source, pass)
  const data = await decryptBackup(file, pass)
  assert.equal(data.counts.items, 2)
  await assert.rejects(decryptBackup(file, 'synthetic wrong passphrase'), /authentication/)
  await assert.rejects(decryptBackup(file.slice(0, file.size - 1), pass), /header/)
  const bytes = new Uint8Array(await file.arrayBuffer())
  const original = bytes.slice()
  bytes[bytes.length - 1] ^= 255
  await assert.rejects(decryptBackup(new Blob([bytes]), pass), /authentication/)
  const header = new TextDecoder().decode(original.slice(0, original.indexOf(10) + 1))
  const tail = original.slice(header.length)
  await assert.rejects(decryptBackup(new Blob([header.replace('600000', '600001'), tail]), pass), /authentication/)
  await assert.rejects(decryptBackup(new Blob([header.replace('600000', '999999'), tail.slice(8), tail.slice(0, 8)]), pass), /authentication/)
  await assert.rejects(decryptBackup(new Blob([header.replace('"version":1', '"version":2'), tail]), pass), /unsupported/)
  assert.throws(() => validateDataset({ ...data, version: 2 }), /version/)
  await withDb(async db => {
    const preview = await planRestore(db, data)
    assert.equal(await restoreBackup(db, data, 'merge', { expected: preview }), 5)
    assert.equal(await restoreBackup(db, data, 'merge'), 0)
    assert.equal(await db.items.count(), 2)
    await assert.rejects(restoreBackup(db, data, 'replace'), /Confirm/)
    const controller = new AbortController()
    controller.abort()
    const before = await readDataset(db)
    await assert.rejects(restoreBackup(db, data, 'replace', { confirmed: true, signal: controller.signal }))
    assert.deepEqual(await readDataset(db), before)
    await restoreBackup(db, data, 'replace', { confirmed: true })
    assert.equal(await db.snapshots.count(), 1)
    assert.equal((await db.settings.get('preferences'))?.hydration, 'apple')
  })
}))

test('opt-in reconciliation previews absent Apple records and preserves manual and diary data', () => withDb(async db => {
  const first = record('StepCount', 'count', '10')
  const second = record('StepCount', 'count', '20', later, '2026-12-10 10:00:00 +0800')
  const imported = await stageApple(db, new Blob([xml(first + second)]), options, signal())
  await commitApple(db, imported, signal())
  await importNutrition(db, fixture)
  const settings = { ...options, from: '2026-12-10', to: '2026-12-11', reconcile: true }
  const conservative = await stageApple(db, new Blob([xml(first)]), settings, signal())
  assert.equal(conservative.stale?.length, 1)
  assert.equal(conservative.duplicates, 1)
  assert.equal((await commitApple(db, conservative, signal())).removed, 0)
  const correction = await stageApple(db, new Blob([xml(first)]), settings, signal())
  const committed = await commitApple(db, correction, signal(), true)
  assert.equal(committed.removed, 1)
  assert.equal(committed.skipped, 1)
  assert.equal(await db.samples.count(), 1)
  assert.equal(await db.items.count(), 2)
  assert.equal(await db.snapshots.count(), 1)
}))

test('failed snapshot quota leaves the existing dataset intact during replacement', () => withDb(async db => {
  await importNutrition(db, fixture)
  const data = await decryptBackup(await makeBackup(db, 'synthetic quota password'), 'synthetic quota password')
  const original = await readDataset(db)
  const table = db.snapshots
  const add = table.add
  table.add = () => { throw new DOMException('Synthetic quota failure', 'QuotaExceededError') }
  try {
    await assert.rejects(restoreBackup(db, data, 'replace', { confirmed: true }), { name: 'QuotaExceededError' })
  } finally { table.add = add }
  assert.deepEqual(await readDataset(db), original)
  assert.equal(await db.snapshots.count(), 0)
}))

test('recovering a legacy Apple preview avoids reading the original file again', () => withDb(async db => {
  const preview = await stageApple(db, new Blob([xml(record('StepCount', 'count', '42'))]), options, signal())
  await db.journals.update(preview.id, { preview: undefined })
  const recovered = await recoverApplePreview(db, preview.id)
  assert.equal(recovered.recovered, true)
  assert.equal(recovered.added, 1)
  assert.equal((await commitApple(db, recovered, signal())).added, 1)
  assert.equal((await db.samples.toArray())[0].value, 42)
}))

test('daily metrics reconcile Watch and iPhone overlap without adding workout energy or duration', () => withDb(async db => {
  const day = '2026-12-10'
  const at = (time: string) => day + ' ' + time + ':00 +0800'
  const watch = 'Synthetic Apple Watch'
  const phone = 'Synthetic iPhone'
  const sleep = (stage: string, source: string, start: string, end: string) =>
    '<Record type="HKCategoryTypeIdentifierSleepAnalysis" value="HKCategoryValueSleepAnalysis' + stage +
    '" sourceName="' + source + '" startDate="' + start + '" endDate="' + end + '"/>'
  const payload = xml([
    record('StepCount', 'count', '100', at('08:00'), at('09:00'), watch),
    record('StepCount', 'count', '120', at('08:30'), at('09:30'), phone),
    record('ActiveEnergyBurned', 'kcal', '90', at('08:00'), at('09:00'), watch),
    record('ActiveEnergyBurned', 'kcal', '60', at('08:30'), at('09:30'), phone),
    record('BasalEnergyBurned', 'kcal', '1400', at('00:00'), '2026-12-11 00:00:00 +0800', watch),
    record('BasalEnergyBurned', 'kcal', '25', at('08:30'), at('09:30'), phone),
    record('AppleExerciseTime', 'min', '20', at('08:00'), at('09:00'), watch),
    record('AppleExerciseTime', 'min', '10', at('08:30'), at('09:30'), phone),
    record('RestingHeartRate', 'count/min', '60', at('07:00'), at('07:00'), watch),
    record('RestingHeartRate', 'count/min', '88', at('07:00'), at('07:01'), phone),
    record('RestingHeartRate', 'count/min', '64', at('23:59'), '2026-12-11 00:03:00 +0800', watch),
    sleep('AsleepCore', watch, '2026-12-09 23:00:00 +0800', at('02:00')),
    sleep('Awake', watch, at('02:00'), at('02:15')),
    sleep('AsleepDeep', watch, at('02:15'), at('06:00')),
    sleep('AsleepUnspecified', phone, '2026-12-09 23:00:00 +0800', at('06:00')),
    sleep('InBed', phone, '2026-12-09 22:45:00 +0800', at('06:15')),
    '<Workout workoutActivityType="HKWorkoutActivityTypeRunning" startDate="' + at('08:00') +
      '" endDate="' + at('09:00') + '" duration="60" durationUnit="min" sourceName="' + watch +
      '"><WorkoutStatistics type="HKQuantityTypeIdentifierActiveEnergyBurned" sum="90" unit="kcal"/></Workout>',
  ].join(''))
  const preview = await stageApple(db, new Blob([payload]), options, signal())
  await commitApple(db, preview, signal())
  const rows = await db.samples.toArray()
  const daily = summarize(rows, '2026-12-09', '2026-12-11', settings)
  const observed = daily[day]
  assert.equal(observed.steps.value, 160)
  assert.equal(observed.active.value, 120)
  assert.equal(observed.resting.value, 1400)
  assert.equal(observed.total.value, 1520)
  assert.equal(observed.exercise.value, 25)
  assert.equal(observed.sleep.value, 405)
  assert.equal(observed['sleep:awake'].value, 15)
  assert.equal(daily['2026-12-09'].sleep, undefined)
  assert.equal(observed.restingHR.value, 62)
  assert.equal(daily['2026-12-11'].restingHR, undefined)
  assert.equal(energyCoverage(observed, day, day), 'Partial day')
  assert.equal(energyCoverage(observed, day, '2026-12-11'), 'Daily coverage unverified')
  assert.equal(energyCoverage({ active: observed.active }, day, '2026-12-11'), 'Incomplete daily total')
  assert.equal(energyCoverage({}, day, day), 'No energy measurements')
  assert.equal(summarize(rows, day, day, { ...settings, priorities: { steps: [phone] } })[day].steps.value, 170)

  const quality = qualityForDay(rows, observed, day, settings.zone)
  const steps = quality.metrics.find(row => row.metric === 'steps')!
  assert.equal(steps.records, 2)
  assert.deepEqual(steps.sources, [{ name: watch, count: 1 }, { name: phone, count: 1 }])
  assert.equal(steps.overlap?.watchPhoneMinutes, 30)
  assert.equal(quality.metrics.find(row => row.metric === 'total')?.records, 0)
  assert.equal(quality.metrics.find(row => row.metric === 'total')?.visibleValue?.value, 1520)
  assert.equal(qualityForDay([], {}, day, settings.zone).metrics.find(row => row.metric === 'steps')?.visibleValue, undefined)
}))

test('latest daily Apple summary is preferred per metric without adding its raw samples', () => withDb(async db => {
  const day = '2026-12-10'
  const first = xml('<ActivitySummary dateComponents="' + day + '" activeEnergyBurned="100" activeEnergyBurnedUnit="kcal" appleExerciseTime="18"/>')
  const newer = xml('<ActivitySummary dateComponents="' + day + '" activeEnergyBurned="210" activeEnergyBurnedUnit="kcal"/>' +
    record('ActiveEnergyBurned', 'kcal', '80') + record('BasalEnergyBurned', 'kcal', '1450',
      day + ' 00:00:00 +0800', '2026-12-11 00:00:00 +0800'))
  const imports = new Map<string, string>()
  for (const [payload, importedAt] of [[first, '2026-12-10T03:00:00Z'], [newer, '2026-12-11T03:00:00Z']]) {
    const result = await stageApple(db, new Blob([payload]), options, signal())
    await commitApple(db, result, signal())
    imports.set(result.id, importedAt)
  }
  const rows = await db.samples.toArray()
  const dayMetrics = summarize(rows, day, day, settings, imports)[day]
  assert.equal(dayMetrics.active.value, 210)
  assert.equal(dayMetrics.exercise.value, 18)
  assert.equal(dayMetrics.total.value, 1660)
  assert.equal(energyCoverage(dayMetrics, day, '2026-12-11'), 'Daily coverage unverified')
  assert.equal(await db.samples.count(), 4)
}))

test('complete interval coverage uses the selected day boundaries', async () => withDb(async db => {
  const date = '2026-03-08'
  const zone = 'America/New_York'
  const start = '2026-03-08 00:00:00 -0500'
  const end = '2026-03-09 00:00:00 -0400'
  const file = new Blob([xml(record('ActiveEnergyBurned', 'kcal', '500', start, end) +
    record('BasalEnergyBurned', 'kcal', '1400', start, end))])
  const preview = await stageApple(db, file, { ...options, zone }, signal())
  await commitApple(db, preview, signal())
  const observed = summarize(await db.samples.toArray(), date, date, { ...settings, zone })[date]
  assert.equal(observed.total.coverage, 1)
  assert.equal(energyCoverage(observed, date, '2026-03-09'), 'Complete daily coverage')
  assert.equal(energyCoverage(observed, date, date), 'Partial day')
}))
