import { summarize, windowBounds, type Daily } from './aggregate'
import { shiftDay } from './common'
import { db, withCommittedSamples } from './db'
import type { Settings } from './model'
import { qualityForDay } from './quality'

const MAX_RECORDS = 200_000
const DAYS_PER_CHUNK = 31

self.onmessage = async ({ data }: MessageEvent<{ from: string; to: string; settings: Settings; includeQuality?: boolean }>) => {
  try {
    const { settings } = data
    const imports = await db.imports.filter(row => row.kind === 'apple').toArray()
    const importedAt = new Map(imports.map(row => [row.id, row.at]))
    const daily: Daily = Object.create(null)
    let quality: ReturnType<typeof qualityForDay> | undefined
    // Read indexed windows with the same boundary padding used by a single-day
    // query. A large selection should not suppress earlier dates or load every row at once.
    async function analyze(from: string, to: string) {
      const { min, max } = windowBounds(from, to, settings.zone)
      const rows = await withCommittedSamples(db, visible =>
        db.samples.where('start').between(min, max, true, false).filter(visible).limit(MAX_RECORDS + 1).toArray())
      if (rows.length > MAX_RECORDS) {
        if (from === to) throw new Error('Too many observations near a single day to chart this selection.')
        const half = Math.floor((Date.parse(to) - Date.parse(from)) / (2 * 86_400_000))
        const middle = shiftDay(from, half)
        await analyze(from, middle)
        await analyze(shiftDay(middle, 1), to)
        return
      }
      Object.assign(daily, summarize(rows, from, to, settings, importedAt))
      if (data.includeQuality && from === data.from) quality = qualityForDay(rows, daily[from], from, settings.zone)
    }

    for (let day = data.from; day <= data.to; ) {
      const chunkEnd = shiftDay(day, DAYS_PER_CHUNK - 1)
      const end = chunkEnd < data.to ? chunkEnd : data.to
      await analyze(day, end)
      day = shiftDay(end, 1)
    }
    self.postMessage({ daily, quality })
  } catch (error) {
    const message = error instanceof Error && error.message.startsWith('Too many observations') ? error.message :
      'Could not analyze this range. Try a shorter period.'
    self.postMessage({ error: message })
  }
}
