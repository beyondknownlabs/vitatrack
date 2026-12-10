import { useEffect, useRef, useState } from 'react'
import { Archive, FileJson2, HeartPulse, ShieldCheck, Upload, Download } from 'lucide-react'
import { categories, defaultCategories } from '../core/apple-map'
import { serveAppleFile } from '../core/apple-file'
import { type ApplePreview } from '../core/apple'
import { decryptBackup, makeBackup, dataset, planRestore, restoreBackup, type BackupData } from '../core/backup'
import { db } from '../core/db'
import { localDay, now, shiftDay, uid } from '../core/common'
import { download } from '../core/reports'
import { commitNutrition, MAX_NUTRITION_SIZE, parseNutrition, planNutrition, type NutritionPreview } from '../core/nutrition'
import type { Settings } from '../core/model'
import { Empty, ErrorNote, format, updateSettings, useData } from './shared'

const messages = (error: unknown) => error instanceof Error && ['Error', 'QuotaExceededError'].includes(error.name)
  ? error.message : 'The operation failed. Check available storage and try again.'
const toggle = (value: string, list: string[]) => list.includes(value) ? list.filter(item => item !== value) : [...list, value]

export function AppleImport({ settings }: { settings: Settings }) {
  const ref = useRef<Worker | null>(null)
  const filePort = useRef<MessagePort | null>(null)
  const job = useRef('')
  const [enabled, setEnabled] = useState(defaultCategories)
  const [file, setFile] = useState<File>()
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const [preview, setPreview] = useState<ApplePreview>()
  const [reconcile, setReconcile] = useState(false)
  const [removeMissing, setRemoveMissing] = useState(false)
  const [working, setWorking] = useState(false)
  const [error, setError] = useState('')
  const [status, setStatus] = useState('')
  const [readPercent, setReadPercent] = useState<number>()
  const [saveProgress, setSaveProgress] = useState<{ saved: number; total: number }>()
  const [pausing, setPausing] = useState(false)
  const lastProgress = useRef(0)
  const [idleSeconds, setIdleSeconds] = useState(0)
  const markProgress = () => {
    lastProgress.current = performance.now()
    setIdleSeconds(0)
  }
  useEffect(() => {
    if (!working) return
    const timer = window.setInterval(() => {
      setIdleSeconds(Math.floor((performance.now() - lastProgress.current) / 1000))
    }, 2000)
    return () => window.clearInterval(timer)
  }, [working])
  const { value: pending } = useData(async () => {
    const rows = await db.journals.where('status').anyOf('ready', 'committing').toArray()
    return rows.toSorted((a, b) => Number(b.status === 'committing') - Number(a.status === 'committing') || b.updated - a.updated)[0]
  }, undefined)
  useEffect(() => () => {
    filePort.current?.close()
    ref.current?.terminate()
  }, [])
  const openWorker = (id: string, message: string) => {
    setError('')
    setWorking(true)
    setRemoveMissing(false)
    setReadPercent(undefined)
    setSaveProgress(undefined)
    setPausing(false)
    markProgress()
    setStatus(message)
    job.current = id
    const worker = new Worker(new URL('../core/apple.worker.ts', import.meta.url), { type: 'module' })
    ref.current = worker
    worker.onerror = () => {
      filePort.current?.close()
      setError('The import worker stopped. Reopen any pending import to continue.')
      setStatus('')
      setSaveProgress(undefined)
      setPreview(undefined)
      setPausing(false)
      setWorking(false)
      worker.terminate()
      ref.current = null
    }
    worker.onmessage = ({ data }) => {
      if (data.kind === 'progress') {
        markProgress()
        setReadPercent(data.total > 0 ? Math.floor(Math.min(100, data.bytes / data.total * 100)) : undefined)
        setStatus(data.stage)
      }
      if (data.kind === 'saving') {
        markProgress()
        setSaveProgress({ saved: data.saved, total: data.total })
      }
      if (data.kind === 'preview') { filePort.current?.close(); setPreview(data.preview); setStatus(''); setWorking(false) }
      if (data.kind === 'error' || data.kind === 'committed' || data.kind === 'cancelled' || data.kind === 'paused') {
        filePort.current?.close()
        setError(data.kind === 'error' ? data.message : '')
        setStatus(data.kind === 'committed' ? format(data.added, 0) + ' records saved · ' + format(data.skipped, 0) + ' duplicates skipped' + (data.removed ? ' · ' + data.removed + ' absent records removed' : '') :
          data.kind === 'cancelled' ? 'Import cancelled.' : data.kind === 'paused' ? 'Save paused. You can resume without choosing the file again.' : '')
        setPreview(undefined)
        setSaveProgress(undefined)
        setPausing(false)
        setWorking(false)
        worker.terminate()
        ref.current = null
      }
    }
    return worker
  }
  const start = () => {
    if (!file || !enabled.length) return
    const worker = openWorker(uid(), 'Opening export…')
    const channel = new MessageChannel()
    filePort.current = channel.port1
    serveAppleFile(channel.port1, file)
    worker.postMessage({ kind: 'read', port: channel.port2, size: file.size, id: job.current,
      options: { categories: enabled, zone: settings.zone, from, reconcile: reconcile && !!from && !!to, to: to ? shiftDay(to, 1) : '' } },
    [channel.port2])
  }
  const finish = saveProgress && saveProgress.saved === saveProgress.total
  const percent = saveProgress && saveProgress.total > 0 ? Math.floor(saveProgress.saved / saveProgress.total * 100) : undefined
  return <section className="card form-card">
    <h3><HeartPulse /> Apple Health ZIP or XML</h3>
    <p>On iPhone, open Health, tap your profile, choose Export All Health Data, then save to Files. Select the ZIP or its export.xml here.</p>
    {pending && !working && !preview && <div className="notice stack">
      <p>A checked Apple Health import is saved on this device. You can continue without selecting the file again.</p>
      <div className="actions">
        <button className="primary" onClick={() => openWorker(pending.id, 'Opening saved preview…')
          .postMessage({ kind: 'recover', id: pending.id })}>Resume pending import</button>
        <button onClick={() => {
          if (window.confirm('Discard this unfinished Apple Health import?')) {
            openWorker(pending.id, 'Discarding pending records…').postMessage({ kind: 'cancel', id: pending.id })
          }
        }}>Discard pending import</button>
      </div>
    </div>}
    <input aria-label="Apple Health export" type="file" accept=".zip,.xml" disabled={working || !!preview} onChange={event => setFile(event.target.files?.[0])} />
    <fieldset disabled={working || !!preview}><legend>Categories</legend><div className="checks">
      {categories.map(category => <label key={category}><input type="checkbox" checked={enabled.includes(category)} onChange={() => setEnabled(toggle(category, enabled))} />{category}</label>)}
    </div></fieldset>
    <div className="actions">
      <button disabled={working || !!preview} onClick={() => {
        const day = localDay(Date.now(), settings.zone)
        setFrom(shiftDay(day, -7))
        setTo(shiftDay(day, -1))
      }}>Last 7 completed days</button>
    </div>
    <div className="range apple-date-range">
      <label>From (optional)<input type="date" value={from} max={to || undefined} disabled={working || !!preview} onChange={event => setFrom(event.target.value)} /></label>
      <label>Through (optional)<input type="date" value={to} min={from || undefined} disabled={working || !!preview} onChange={event => setTo(event.target.value)} /></label>
    </div>
    <label className="check"><input type="checkbox" disabled={working || !!preview || !from || !to} checked={reconcile && !!from && !!to}
      onChange={event => setReconcile(event.target.checked)} />Review absent previously imported records in this date range</label>
    <ErrorNote error={error} />
    {working ? <section className="import-progress no-print" aria-label="Apple Health import status">
      <div className="import-progress-header">
        <div role="status">
          <strong>{saveProgress ? pausing ? 'Pausing save' : finish ? 'Finalizing local import' : 'Saving on this device' : status}</strong>
          {(percent ?? readPercent) !== undefined && <> · <b>{percent ?? readPercent}%</b></>}
          {saveProgress ? <p>{format(saveProgress.saved, 0)} of {format(saveProgress.total, 0)} records prepared</p> :
            readPercent !== undefined && <p>Reading on this device</p>}
        </div>
        {saveProgress ? <button disabled={pausing} onClick={() => {
          setPausing(true)
          ref.current?.postMessage({ kind: 'pause' })
        }}>Pause save</button> : <button onClick={() => {
          setStatus('Cancelling…')
          ref.current?.postMessage({ kind: 'cancel', id: job.current })
        }}>Cancel import</button>}
      </div>
      {saveProgress && saveProgress.total > 0 ?
        <progress aria-label="Apple Health save progress" max={saveProgress.total} value={saveProgress.saved} /> :
        readPercent !== undefined && <progress aria-label="Reading Apple Health export" max={100} value={readPercent} />}
      {idleSeconds >= 12 && !pausing && <p>No progress update for {idleSeconds} seconds. The current operation may still be working.</p>}
    </section> : status && <p className="notice" role="status">{status}</p>}
    {!working && !preview && <button className="primary" disabled={!file || !enabled.length || (!!from && !!to && from > to)} onClick={start}><Upload size={18} /> Preview import</button>}
    {preview && <>
      <div className="notice">
        <strong>{format(preview.added, 0)} {preview.recovered ? 'verified records ready to save' : 'candidates · ' + format(preview.duplicates, 0) + ' exact duplicates'}</strong>
        {!preview.recovered && <><p>{preview.conflicts} possible revisions · {preview.overlaps} likely overlaps · {preview.invalid} invalid · {preview.unsupported} unsupported · {preview.excluded} excluded</p>
        <p>{preview.from === undefined ? 'No eligible records' : new Date(preview.from).toLocaleDateString()} {preview.through !== undefined && '– ' + new Date(preview.through).toLocaleDateString()} · Estimated {format(preview.estimatedBytes / 1048576)} MiB normalized storage</p>
        <p>{preview.sources.length ? 'Sources · ' + preview.sources.join(', ') : ''}</p>
        <details><summary>Records by type</summary>{Object.entries(preview.counts).map(([key, count]) => <div key={key} className="wrap">{key} · {count}</div>)}</details></>}
      </div>
      <p>Possible revisions remain in the data with their provenance. Interval aggregation selects one contribution per segment. The original file stays in Files.</p>
      {preview.staleLimited && <p className="notice warning">Narrow the dates to preview absent records in smaller groups.</p>}
      {preview.stale && !preview.staleLimited && <details><summary>{preview.stale.length} previously imported records absent from this export</summary>
        {preview.stale.map(row => <div className="list-row" key={row.id}>{new Date(row.start).toLocaleString()} · {row.type} · {row.source}</div>)}
      </details>}
      {!!preview.stale?.length && <label className="check"><input type="checkbox" checked={removeMissing} onChange={event => setRemoveMissing(event.target.checked)} />
        Remove these listed records after saving a local snapshot. Only choose this for a full authoritative export.</label>}
      <button className="primary" disabled={working} onClick={() => {
        if (removeMissing && !window.confirm('Remove the listed absent Apple Health records after taking a local snapshot?')) return
        markProgress()
        setWorking(true)
        setReadPercent(undefined)
        const progress = pending?.id === preview.id ? pending.progress : undefined
        setSaveProgress({ saved: progress?.processed ?? 0, total: progress?.total ?? preview.added })
        ref.current?.postMessage({ kind: 'commit', preview, removeMissing })
      }}>Confirm Apple Health import</button>
    </>}
    {!working && preview && <button className="secondary" onClick={() => { setStatus('Cancelling…'); ref.current?.postMessage({ kind: 'cancel', id: job.current }) }}>Cancel import</button>}
  </section>
}

export function NutritionImport() {
  const [input, setInput] = useState('')
  const [parsed, setParsed] = useState<ReturnType<typeof parseNutrition>>()
  const [plan, setPlan] = useState<NutritionPreview>()
  const [choices, setChoices] = useState<string[]>([])
  const [restore, setRestore] = useState<string[]>([])
  const [skip, setSkip] = useState<string[]>([])
  const [reviewed, setReviewed] = useState(false)
  const [complete, setComplete] = useState(false)
  const [error, setError] = useState('')
  const [status, setStatus] = useState('')
  const [working, setWorking] = useState(false)
  const preview = async () => {
    setError('')
    setStatus('')
    setWorking(true)
    try {
      const next = parseNutrition(input)
      setPlan(await planNutrition(db, next.value))
      setParsed(next)
      setChoices([]); setRestore([]); setSkip([]); setReviewed(false); setComplete(false)
    } catch (error) { setError(messages(error)) }
    finally { setWorking(false) }
  }
  const confirm = async () => {
    if (!parsed || !plan) return
    setWorking(true)
    setError('')
    try {
      const count = await commitNutrition(db, parsed.value, plan, { useIncoming: choices, restore, keepComplete: complete, skip })
      setStatus(count + ' diary changes saved.')
      setParsed(undefined); setPlan(undefined); setInput('')
    } catch (error) { setError(messages(error)) }
    finally { setWorking(false) }
  }
  return <section className="card form-card">
    <h3><FileJson2 /> Nutrition diary JSON</h3>
    <p>Paste a VitaTrack 1.0.0 diary export or choose its JSON file. Review changes before they enter your diary.</p>
    <input aria-label="Nutrition JSON file" type="file" accept=".json,application/json" disabled={working} onChange={async event => {
      const file = event.target.files?.[0]
      if (!file) return
      setParsed(undefined); setPlan(undefined); setStatus(''); setError('')
      if (file.size > MAX_NUTRITION_SIZE) { setError('Nutrition imports are limited to 8 MiB.'); return }
      try { setInput(await file.text()) } catch { setError('Unable to read this file.') }
    }} />
    <label>Diary JSON<textarea value={input} rows={5} spellCheck={false} disabled={working} onChange={event => { setInput(event.target.value); setPlan(undefined) }} /></label>
    <button className="primary" disabled={!input.trim() || working} onClick={() => void preview()}>Validate and preview</button>
    <ErrorNote error={error} />
    {status && <p className="notice" role="status">{status}</p>}
    {plan && parsed && <div className="stack">
      <p className="notice">{plan.days.length} days · {plan.rows.length} entries and deletions · {parsed.rejected.length} rejected</p>
      {parsed.rejected.length > 0 && <div className="notice warning">
        <ul>{parsed.rejected.map((issue, index) => <li key={index}>{issue}</li>)}</ul>
        <label className="check"><input type="checkbox" checked={reviewed} onChange={event => setReviewed(event.target.checked)} /> Import only valid records after reviewing rejections</label>
      </div>}
      {plan.warnings.map(warning => <p key={warning} className="muted">{warning}</p>)}
      <div className="preview-list">
        {plan.days.map(({ incoming, current, status }) => <div className="list-row" key={incoming.date}>
          <span><strong>{incoming.date}</strong> · Day metadata · {status}</span>
          {status === 'conflict' && <><span>Local {current?.status} · {current?.notes} | Incoming {incoming.status} · {incoming.notes}</span>
            <label className="check"><input type="checkbox" checked={choices.includes('day:' + incoming.date)} onChange={() => setChoices(toggle('day:' + incoming.date, choices))} />Use incoming day metadata</label></>}
        </div>)}
        {plan.rows.map(({ incoming, current, status, possibleDuplicate }) => <div className="list-row" key={incoming.id}>
          <span><strong>{incoming.entry?.name ?? current?.entry?.name ?? incoming.id}</strong> · {incoming.date} · {status} · rev {incoming.revision}{possibleDuplicate && ' · Possible duplicate'}</span>
          {(status === 'conflict' || status === 'update' || status === 'deletion' || status === 'restore') && current &&
            <details><summary>Compare local and incoming</summary><pre>{JSON.stringify(current, null, 2)}</pre><pre>{JSON.stringify(incoming, null, 2)}</pre></details>}
          {status === 'conflict' && <label className="check"><input type="checkbox" checked={choices.includes('item:' + incoming.id)} onChange={() => setChoices(toggle('item:' + incoming.id, choices))} />Use incoming as a new revision</label>}
          {current?.deleted && incoming.entry && ['restore', 'conflict'].includes(status) && <label className="check"><input type="checkbox" checked={restore.includes(incoming.id)} onChange={() => setRestore(toggle(incoming.id, restore))} />Restore this deleted entry</label>}
          {!['stale', 'identical'].includes(status) && <label className="check"><input type="checkbox" checked={skip.includes(incoming.id)} onChange={() => setSkip(toggle(incoming.id, skip))} />Skip this change</label>}
        </div>)}
      </div>
      {plan.completeDays.length > 0 && <label className="check"><input type="checkbox" checked={complete} onChange={event => setComplete(event.target.checked)} />Confirm complete status on affected days ({plan.completeDays.join(', ')})</label>}
      <button className="primary" disabled={working || (!!parsed.rejected.length && !reviewed)} onClick={() => void confirm()}>Confirm diary import</button>
    </div>}
  </section>
}

export function ImportCentre({ settings, initial = 'apple', backup, quality }: {
  settings: Settings; initial?: string; backup: () => void; quality: () => void
}) {
  const [tab, setTab] = useState(initial)
  const { value: history } = useData(() => db.imports.orderBy('at').reverse().limit(25).toArray(), [])
  return <>
    <div className="page-heading"><h1>Import Centre</h1><p>Bring your health and diary records together on this device.</p></div>
    <div className="segmented"><button aria-pressed={tab === 'apple'} onClick={() => setTab('apple')}>Apple Health</button>
      <button aria-pressed={tab === 'nutrition'} onClick={() => setTab('nutrition')}>Nutrition JSON</button>
      <button onClick={backup}>Encrypted restore</button>
      <button onClick={quality}>Apple Health Data Quality</button></div>
    {tab === 'apple' ? <AppleImport settings={settings} /> : <NutritionImport />}
    <section className="card form-card"><h3>Import history</h3>
      {!history.length && <Empty>No completed imports yet.</Empty>}
      {history.map(row => <div className="list-row" key={row.id}>
        <strong>{row.kind === 'apple' ? 'Apple Health' : row.kind === 'nutrition' ? 'Nutrition JSON' : 'Encrypted restore'} · {new Date(row.at).toLocaleString()}</strong>
        <span>{row.added} saved · {row.skipped} skipped{row.through !== undefined && ' · Data through ' + new Date(row.through).toLocaleString()}</span>
      </div>)}
    </section>
  </>
}

export function BackupCentre({ settings }: { settings: Settings }) {
  const [password, setPassword] = useState('')
  const [file, setFile] = useState<File>()
  const [verified, setVerified] = useState<BackupData>()
  const [plan, setPlan] = useState<Awaited<ReturnType<typeof planRestore>>>()
  const [allow, setAllow] = useState<string[]>([])
  const [replace, setReplace] = useState('')
  const [mode, setMode] = useState<'merge' | 'replace'>('merge')
  const [status, setStatus] = useState('')
  const [error, setError] = useState('')
  const [working, setWorking] = useState(false)
  const [storage, setStorage] = useState('')
  const [external, setExternal] = useState(false)
  const abort = useRef<AbortController>(null)
  const { value: snapshots } = useData(() => db.snapshots.orderBy('at').reverse().toArray(), [])
  const storageStatus = async () => {
    const estimate = await navigator.storage?.estimate?.()
    const persisted = await navigator.storage?.persisted?.()
    setStorage((persisted ? 'Persistent storage granted' : 'Persistence unavailable or not granted') +
      (estimate?.quota ? ' · ' + format((estimate.usage ?? 0) / 1048576) + ' MiB used of ~' + format(estimate.quota / 1048576, 0) + ' MiB' : ''))
  }
  useEffect(() => { void storageStatus().catch(() => setStorage('Storage estimate unavailable.')) }, [])
  async function run(task: () => Promise<void>) {
    setError(''); setStatus(''); setWorking(true)
    try { await task() } catch (error) { setError(messages(error)) }
    finally { setWorking(false) }
  }
  async function inspect(data: BackupData) {
    setPlan(await planRestore(db, data))
    setVerified(data)
    setReplace(''); setAllow([]); setExternal(false)
  }
  const create = () => run(async () => {
    const backup = await makeBackup(db, password)
    const at = now()
    download(backup, 'vitatrack-backup-' + at.slice(0, 10) + '-' + at.slice(11, 16).replace(':', '') + '.vtbak')
    await updateSettings({ lastGenerated: at })
    setPassword('')
    setStatus('Encrypted backup generated. Confirm after you have located the file in Files or Downloads.')
  })
  return <>
    <div className="page-heading"><h1>Backup Centre</h1><p>Keep a portable, encrypted copy of your VitaTrack data.</p></div>
    <section className="card form-card">
      <h3><ShieldCheck /> Encrypted full backup</h3>
      <p>Use a unique passphrase you can recover. This backup includes the diary, deletion history, health samples and local preferences. Live browser data remains readable on this device.</p>
      <label>Backup passphrase<input type="password" value={password} disabled={working} autoComplete="off" onChange={event => setPassword(event.target.value)} /></label>
      <div className="actions"><button className="primary" disabled={working || password.length < 12} onClick={() => void create()}><Download size={18} /> Create backup</button>
        {settings.lastGenerated && <button disabled={working} onClick={() => void run(async () => {
          await updateSettings({ lastSaved: now() }); setStatus('External save marked as confirmed.')
        })}>Mark file saved</button>}</div>
      <p>Generated {settings.lastGenerated ? new Date(settings.lastGenerated).toLocaleString() : '—'} · Confirmed saved {settings.lastSaved ? new Date(settings.lastSaved).toLocaleString() : '—'}</p>
    </section>
    <section className="card form-card">
      <h3><Archive /> Verify or restore</h3>
      <input aria-label="Encrypted backup file" type="file" accept=".vtbak" disabled={working} onChange={event => {
        setFile(event.target.files?.[0]); setVerified(undefined); setPlan(undefined)
      }} />
      <button disabled={!file || !password || working} onClick={() => void run(async () => {
        if (!file) return
        setVerified(undefined)
        const data = await decryptBackup(file, password)
        await inspect(data)
        setPassword('')
        setStatus('Backup authenticated and validated. You can leave now or restore below.')
      })}>Verify and preview backup</button>
      {verified && plan && <div className="stack">
        <p className="notice">Backup created {new Date(verified.createdAt).toLocaleString()} · {Object.values(verified.counts).reduce((a, b) => a + b, 0)} records</p>
        <details><summary>Verified record counts</summary>{Object.entries(verified.counts).map(([key, count]) => <div key={key}>{key} · {count}</div>)}</details>
        <label>Restore mode<select aria-label="Restore mode" disabled={working} value={mode} onChange={event => setMode(event.target.value as typeof mode)}><option value="merge">Merge with local data</option><option value="replace">Replace local data</option></select></label>
        {mode === 'merge' ? <>
          <p>{plan.changes.length} proposed changes · {plan.skipped} identical or older records skipped</p>
          {plan.changes.filter(change => change.status === 'conflict' || change.status === 'restore').map(change => {
            const key = change.store + ':' + change.id
            return <details key={key}><summary>{change.store} · {change.status} · {change.id.slice(0, 32)}</summary>
              <pre>{JSON.stringify(change.previous, null, 2)}</pre><pre>{JSON.stringify(change.row, null, 2)}</pre>
              {((change.status === 'conflict' && typeof change.row.revision === 'number' && change.store !== 'recipes') || change.status === 'restore') &&
                <label className="check"><input type="checkbox" checked={allow.includes(key)} onChange={() => setAllow(toggle(key, allow))} />Use incoming revision</label>}
            </details>
          })}
        </> : <>
          <p className="notice warning">This replaces current local records. Create a fresh external backup above. VitaTrack saves a local recovery snapshot before replacement unless you have verified an external copy.</p>
          <label className="check"><input type="checkbox" checked={external} onChange={event => setExternal(event.target.checked)} />I verified a fresh external backup of the current local data</label>
          <label>Type REPLACE<input value={replace} disabled={working} onChange={event => setReplace(event.target.value)} /></label>
        </>}
        <div className="actions">
          <button className={mode === 'replace' ? 'danger' : 'primary'} disabled={working || (mode === 'replace' && replace !== 'REPLACE')} onClick={() => void run(async () => {
            abort.current = new AbortController()
            try {
              const count = await restoreBackup(db, verified, mode, { expected: plan, allow, confirmed: replace === 'REPLACE', verifiedExternal: external, signal: abort.current.signal })
              setStatus(count + ' records restored.')
              setVerified(undefined)
              await storageStatus()
            } finally { abort.current = null }
          })}>Confirm {mode}</button>
          {working && <button onClick={() => abort.current?.abort()}>Cancel restore</button>}
        </div>
      </div>}
    </section>
    <ErrorNote error={error} />
    {(working || status) && <p className="notice" role="status">{working ? 'Working locally…' : status}</p>}
    <section className="card form-card">
      <h3>Storage and recovery snapshots</h3>
      <p>{storage}</p>
      <p>Browser data can be cleared or evicted. Local snapshots share the same storage and are limited to two.</p>
      <button disabled={working} onClick={() => void run(async () => { await navigator.storage?.persist?.(); await storageStatus() })}>Request persistent storage</button>
      {!snapshots.length && <Empty>No local snapshots.</Empty>}
      {snapshots.map(row => <div className="list-row" key={row.id}><strong>{new Date(row.at).toLocaleString()}</strong><div className="actions">
        <button disabled={working} onClick={() => void run(() => inspect(dataset(row.data)))}>Preview snapshot</button>
        <button disabled={working} onClick={() => void run(async () => {
          if (window.confirm('Delete this local recovery snapshot?')) await db.snapshots.delete(row.id)
        })}>Delete snapshot</button></div></div>)}
    </section>
  </>
}
