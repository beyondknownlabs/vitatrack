export const DEFAULT_ZONE = 'Asia/Manila'
export const MAX_REVISION = Number.MAX_SAFE_INTEGER
export const uid = () => crypto.randomUUID()
export const now = () => new Date().toISOString()

export function canonical(value: unknown): string {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']'
  if (value && typeof value === 'object') {
    const obj = value as Record<string, unknown>
    return '{' + Object.keys(obj).filter(key => obj[key] !== undefined).sort()
      .map(key => JSON.stringify(key) + ':' + canonical(obj[key])).join(',') + '}'
  }
  return JSON.stringify(value)
}

export async function digest(value: unknown) {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(canonical(value)))
  return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('')
}

export function validZone(zone: string) {
  try {
    return !/^[+-]/.test(zone) && Boolean(new Intl.DateTimeFormat('en', { timeZone: zone }).resolvedOptions().timeZone)
  } catch {
    return false
  }
}

export function validDate(date: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return false
  const timestamp = Date.parse(date + 'T00:00:00Z')
  return Number.isFinite(timestamp) && new Date(timestamp).toISOString().slice(0, 10) === date
}

const dateFormatters = new Map<string, Intl.DateTimeFormat>()
export function localDay(timestamp: number, zone: string) {
  if (!dateFormatters.has(zone)) {
    dateFormatters.set(zone, new Intl.DateTimeFormat('en', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' }))
  }
  const parts = Object.fromEntries(dateFormatters.get(zone)!.formatToParts(timestamp).map(part => [part.type, part.value]))
  return [parts.year.padStart(4, '0'), parts.month, parts.day].join('-')
}

export function shiftDay(date: string, days: number) {
  return new Date(Date.parse(date + 'T00:00:00Z') + days * 86_400_000).toISOString().slice(0, 10)
}

export function dayStart(date: string, zone: string) {
  const utc = Date.parse(date + 'T00:00:00Z')
  let lo = utc - 48 * 3_600_000
  let hi = utc + 48 * 3_600_000
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2)
    if (localDay(mid, zone) < date) lo = mid + 1
    else hi = mid
  }
  return lo
}

export function appleDate(value?: string) {
  const match = /^(\d{4}-\d{2}-\d{2})[ T]([0-2]\d:[0-5]\d:[0-5]\d(?:\.\d{1,3})?) ?(Z|[+-]\d{2}:?\d{2})$/.exec(value ?? '')
  if (!match || !validDate(match[1]) || Number(match[2].slice(0, 2)) >= 24) return null
  const offset = match[3].length === 5 ? match[3].slice(0, 3) + ':' + match[3].slice(3) : match[3]
  const timestamp = Date.parse(match[1] + 'T' + match[2] + offset)
  return Number.isFinite(timestamp) ? timestamp : null
}

export function zonedTime(timestamp: number, zone: string) {
  return new Intl.DateTimeFormat('en-GB', { timeZone: zone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(timestamp)
}

export function instantFor(date: string, time: string, zone: string) {
  if (!validDate(date) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) throw new Error('Enter a valid local date and time.')
  const naive = Date.parse(date + 'T' + time + ':00Z')
  const options = new Set<number>()
  for (const step of [-2, -1, 0, 1, 2]) {
    const sample = naive + step * 86_400_000
    const visible = Date.parse(localDay(sample, zone) + 'T' + zonedTime(sample, zone) + ':00Z')
    const possible = naive - (visible - sample)
    if (localDay(possible, zone) === date && zonedTime(possible, zone) === time) options.add(possible)
  }
  if (options.size !== 1) throw new Error('This local time is skipped or repeated by a clock change. Choose an unambiguous time.')
  return [...options][0]
}
