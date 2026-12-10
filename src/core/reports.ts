import type { Daily } from './aggregate'

export function csvCell(value: unknown) {
  let text = String(value ?? '')
  if (/^[\s\u0000-\u001f]*[=+\-@]/.test(text) || /^[\t\r\n]/.test(text)) text = "'" + text
  return '"' + text.replace(/"/g, '""') + '"'
}

export function reportRows(daily: Daily, metrics: string[], through?: number) {
  return Object.entries(daily).flatMap(([date, results]) => metrics.flatMap(metric => {
    const data = results[metric]
    return [{
      date, metric, value: data?.value ?? null, unit: data?.unit ?? '', samples: data?.samples ?? 0,
      coverage: data?.coverage ?? null, sources: data?.sources.join(' · ') ?? '', method: data?.method ?? 'No observations',
      estimated: data?.estimated ?? null, through: through === undefined ? '' : new Date(through).toISOString(),
    }]
  }))
}

export function reportCsv(rows: ReturnType<typeof reportRows>) {
  if (!rows.length) return ''
  return [Object.keys(rows[0]), ...rows.map(row => Object.values(row))].map(row => row.map(csvCell).join(',')).join('\r\n')
}

export function download(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = filename
  document.body.append(anchor)
  anchor.click()
  anchor.remove()
  setTimeout(() => URL.revokeObjectURL(url), 45_000)
}
export function downloadText(text: string, filename: string, type = 'application/json') {
  download(new Blob([text], { type }), filename)
}
