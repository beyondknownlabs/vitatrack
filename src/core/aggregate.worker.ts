import { summarize, windowBounds } from './aggregate'
import { db } from './db'
import type { Settings } from './model'

self.onmessage = async ({ data }: MessageEvent<{ from: string; to: string; settings: Settings }>) => {
  try {
    const { min, max } = windowBounds(data.from, data.to, data.settings.zone)
    const rows = await db.samples.where('start').between(min, max, true, false).limit(200_001).toArray()
    if (rows.length > 200_000) throw new Error('Choose a shorter period to analyze this dataset.')
    self.postMessage({ daily: summarize(rows, data.from, data.to, data.settings) })
  } catch {
    self.postMessage({ error: 'Could not analyze this range. Try a shorter period.' })
  }
}
