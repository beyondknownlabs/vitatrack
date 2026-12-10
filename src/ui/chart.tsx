import { useEffect, useId, useRef, useState, type PointerEvent } from 'react'
import { ChevronLeft, ChevronRight } from 'lucide-react'
import { barBuckets, chartDate, chartDomain, lineRuns, measured, type ChartKind, type ChartPoint } from '../core/chart'
import { Empty, format } from './shared'

const axisNumber = new Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 2 })
const HEIGHT = 224
const TOP = 12
const BASE = 190

export function Chart({ data, label, unit, kind }: { data: ChartPoint[]; label: string; unit: string; kind: ChartKind }) {
  const id = useId()
  const plotRef = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(320)
  const [showTable, setShowTable] = useState(false)
  const [tablePage, setTablePage] = useState(0)
  const [selection, setSelection] = useState<{ key: string; index: number }>()
  const points = kind === 'bar' ? barBuckets(data) : data
  const domain = chartDomain(points, kind)
  const visible = !!domain
  useEffect(() => {
    const plot = plotRef.current
    if (!plot || !visible) return
    const measure = (size: number) => { if (size > 0) setWidth(Math.max(160, Math.round(size))) }
    measure(plot.getBoundingClientRect().width)
    const observer = new ResizeObserver(([entry]) => measure(entry.contentRect.width))
    observer.observe(plot)
    return () => observer.disconnect()
  }, [visible])

  if (!domain) return <figure className="chart" aria-label={label}>
    <figcaption>{label}</figcaption><Empty>No measurements in this period.</Empty>
  </figure>

  const left = 43
  const right = width - 10
  const span = Math.max(1, right - left)
  const bucket = span / points.length
  const start = points[0].time
  const end = points.at(-1)?.time
  const plotX = (index: number) => {
    const point = points[index]
    if (kind === 'bar') return left + bucket * (index + .5)
    if (measured(start) && measured(end) && end > start && measured(point.time)) {
      return left + 3 + (span - 6) * (point.time - start) / (end - start)
    }
    const part = points.length === 1 ? .5 : index / (points.length - 1)
    return left + 3 + (span - 6) * part
  }
  const plotY = (value: number) => BASE - (value / domain.scale - domain.min) / (domain.max - domain.min) * (BASE - TOP)
  const baseline = plotY(0)
  const key = [label, points.length, points[0].label, points.at(-1)?.label].join('|')
  const index = selection?.key === key ? selection.index : points.findLastIndex(point => measured(point.value))
  const selected = points[index]
  const line = kind === 'line' ? lineRuns(points) : []
  const markers = kind === 'line' ? line.flatMap(run => run.length === 1 || points.length <= 90 ? run : []) : []
  const axisCount = Math.min(points.length, Math.max(2, Math.floor(span / 66) + 1), 7)
  const candidates = Array.from({ length: axisCount }, (_, i) => axisCount === 1 ? 0 : Math.round(i * (points.length - 1) / (axisCount - 1)))
  const axis = candidates.filter((point, i) => !i || i === candidates.length - 1 ||
    (plotX(point) - plotX(candidates[i - 1]) >= 52 && plotX(candidates.at(-1)!) - plotX(point) >= 52))
  const lastPage = Math.ceil(data.length / 100) - 1
  const tableStart = Math.min(tablePage, lastPage) * 100
  const select = (next: number) => setSelection({ key, index: Math.max(0, Math.min(next, points.length - 1)) })

  function choosePoint(event: PointerEvent<SVGRectElement>) {
    const bounds = event.currentTarget.getBoundingClientRect()
    if (!bounds.width) return
    const target = left + ((event.clientX - bounds.left) / bounds.width) * span
    let lo = 0
    let hi = points.length - 1
    while (lo < hi) {
      const middle = (lo + hi) >> 1
      if (target > (plotX(middle) + plotX(middle + 1)) / 2) lo = middle + 1
      else hi = middle
    }
    select(lo)
  }

  return <figure className="chart" aria-labelledby={id}>
    <figcaption id={id}>{label} <span>{unit}</span></figcaption>
    <div className="chart-plot" ref={plotRef}>
      <svg width={width} height={HEIGHT} viewBox={'0 0 ' + width + ' ' + HEIGHT} role="img"
        aria-label={label + ', ' + kind + ' chart, ' + unit} data-chart-kind={kind}>
        <defs><pattern id={id + '-partial'} width="6" height="6" patternUnits="userSpaceOnUse">
          <path d="M-1 1L1 -1M0 6L6 0M5 7L7 5" className="chart-hatch" />
        </pattern></defs>
        {domain.ticks.map(value => <g key={value}>
          <line x1={left} x2={right} y1={plotY(value)} y2={plotY(value)} className="chart-gridline" />
          <text x={left - 7} y={plotY(value)} dy=".33em" textAnchor="end">{measured(value * domain.scale) ? axisNumber.format(value * domain.scale) : ''}</text>
        </g>)}
        {axis.map((i, j) => <text key={i} x={plotX(i)} y={HEIGHT - 10}
          textAnchor={axis.length === 1 ? 'middle' : j === 0 ? 'start' : j === axis.length - 1 ? 'end' : 'middle'}>
          {(points[i].groupSize ?? 0) > 1 ? points[i].label.split(' – ')[0] : chartDate(points[i].label)}
        </text>)}
        {kind === 'bar' && points.map((point, i) => {
          if (!measured(point.value)) return null
          const x = plotX(i)
          const y = plotY(point.value)
          const barWidth = Math.min(38, bucket * .68)
          if (point.value === 0) return <circle key={i} cx={x} cy={baseline} r={Math.min(3, barWidth / 2)}
            className="chart-mark" data-chart-mark="zero" />
          return <rect key={i} x={x - barWidth / 2} y={Math.min(y, baseline)} width={barWidth}
            height={Math.abs(y - baseline)} rx={Math.min(3, barWidth / 2)} data-chart-mark="bar"
            className={point.partial ? 'chart-partial-fill' : 'chart-mark'}
            fill={point.partial ? 'url(#' + id + '-partial)' : undefined} />
        })}
        {line.map((run, i) => run.length > 1 && <path key={i} className="chart-line" data-chart-mark="line"
          d={run.map((point, j) => (j ? 'L' : 'M') + plotX(point) + ' ' + plotY(points[point].value!)).join(' ')} />)}
        {markers.map(i => <circle key={i} cx={plotX(i)} cy={plotY(points[i].value!)} r={3.3}
          className={points[i].partial ? 'chart-selected' : 'chart-mark'} data-chart-mark={points[i].value === 0 ? 'zero' : 'point'} />)}
        <line x1={plotX(index)} x2={plotX(index)} y1={TOP} y2={BASE} className="chart-crosshair" />
        {measured(selected.value) && <circle cx={plotX(index)} cy={plotY(selected.value)} r={4} className="chart-selected" />}
        <rect x={left} y={0} width={span} height={BASE + 15} fill="transparent" className="chart-hit-area"
          onPointerMove={event => { if (event.pointerType === 'mouse') choosePoint(event) }}
          onPointerUp={choosePoint} />
      </svg>
    </div>
    <div className="chart-controls">
      <button className="icon-button" aria-label="Previous chart point" disabled={index === 0} onClick={() => select(index - 1)}><ChevronLeft size={18} /></button>
      <div role="status">
        <span>{chartDate(selected.label)}{selected.partial ? ' · Partial' : ''}</span>
        <strong>{measured(selected.value) ? format(selected.value, 2) + ' ' + unit : 'No measurement'}</strong>
        {(selected.groupSize ?? 0) > 1 && <small>{selected.recordedPoints} of {selected.groupSize} intervals measured</small>}
      </div>
      <button className="icon-button" aria-label="Next chart point" disabled={index >= points.length - 1} onClick={() => select(index + 1)}><ChevronRight size={18} /></button>
    </div>
    {data.length !== points.length && <p className="chart-note">Bars sum recorded values within each date group.</p>}
    <details onToggle={event => { setShowTable(event.currentTarget.open); setTablePage(0) }}>
      <summary>Chart data</summary>
      {showTable && <>
        <div className="table-scroll chart-table"><table><thead><tr><th scope="col">Date or time</th><th scope="col">Value ({unit})</th></tr></thead>
          <tbody>{data.slice(tableStart, tableStart + 100).map((row, i) => <tr key={tableStart + i}><th scope="row">{chartDate(row.label)}</th>
            <td>{measured(row.value) ? format(row.value, 2) : 'No measurement'}{row.partial ? ' · Partial' : ''}</td></tr>)}</tbody></table></div>
        {lastPage > 0 && <div className="actions">
          <button disabled={!tableStart} onClick={() => setTablePage(tableStart / 100 - 1)}>Previous rows</button>
          <span>{tableStart + 1}–{Math.min(tableStart + 100, data.length)} of {data.length}</span>
          <button disabled={tableStart / 100 === lastPage} onClick={() => setTablePage(tableStart / 100 + 1)}>Next rows</button>
        </div>}
      </>}
    </details>
  </figure>
}
