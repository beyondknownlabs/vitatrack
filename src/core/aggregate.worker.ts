import { summarize, windowBounds } from './aggregate'
import { db, withCommittedSamples } from './db'
import type { Settings } from './model'
import { qualityForDay } from './quality'

self.onmessage = async ({ data }: MessageEvent<{ from: string; to: string; settings: Settings; includeQuality?: boolean }>) => {
  try {
    const { min, max } = windowBounds(data.from, data.to, data.settings.zone)
    const [rows, imports] = await withCommittedSamples(db, visible => Promise.all([
      db.samples.where('start').between(min, max, true, false).filter(visible).limit(200_001).toArray(),
      db.imports.filter(row => row.kind === 'apple').toArray(),
    ]))
    if (rows.length > 200_000) throw new Error('Choose a shorter period to analyze this dataset.')
    const daily = summarize(rows, data.from, data.to, data.settings, new Map(imports.map(row => [row.id, row.at])))
    const quality = data.includeQuality ? qualityForDay(rows, daily[data.from], data.from, data.settings.zone) : undefined
    self.postMessage({ daily, quality })
  } catch {
    self.postMessage({ error: 'Could not analyze this range. Try a shorter period.' })
  }
}
