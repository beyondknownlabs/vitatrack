import { commitApple, stageApple, type AppleOptions, type ApplePreview } from './apple'
import { db, dropStage } from './db'

type Command = { kind: 'read'; file: File; options: AppleOptions; id: string } |
  { kind: 'commit'; preview: ApplePreview; removeMissing?: boolean } | { kind: 'cancel'; id: string }
let cancellation = new AbortController()
let operation: Promise<void> | undefined

function importError(error: unknown, saving: boolean) {
  const name = error && typeof error === 'object' && 'name' in error ? error.name : undefined
  switch (name) {
    case 'QuotaExceededError':
      return 'This device ran out of browser storage. Try a shorter date range or fewer categories.'
    case 'NotReadableError':
    case 'NotFoundError':
      return 'Safari could not read the selected file. Save or download it to On My iPhone in Files, then select it again.'
    case 'TransactionInactiveError':
    case 'AbortError':
    case 'DatabaseClosedError':
      return 'Browser storage interrupted the import. Keep VitaTrack open and try a shorter date range.'
    case 'TypeError':
    case 'DataError':
      return 'The browser could not process part of this export (' + name + '). In Files, tap the ZIP to extract it and try selecting export.xml.'
    default:
      return error instanceof Error && name === 'Error' ? error.message :
        saving ? 'Could not save the staged export to browser storage.' : 'Could not read the export. Try a fresh local copy or the extracted export.xml.'
  }
}

self.onmessage = ({ data }: MessageEvent<Command>) => {
  if (data.kind === 'cancel') {
    cancellation.abort()
    void (operation ?? Promise.resolve()).then(async () => {
      await dropStage(db, data.id)
      self.postMessage({ kind: 'cancelled' })
    }).catch(() => self.postMessage({ kind: 'error', message: 'Could not clean up this import. Restart VitaTrack to retry.' }))
    return
  }
  cancellation = new AbortController()
  operation = (async () => {
    try {
      if (data.kind === 'read') {
        const preview = await stageApple(db, data.file, data.options, cancellation.signal,
          (stage, bytes, total) => self.postMessage({ kind: 'progress', stage, bytes, total }), data.id)
        if (!cancellation.signal.aborted) self.postMessage({ kind: 'preview', preview })
      } else {
        const result = await commitApple(db, data.preview, cancellation.signal, data.removeMissing)
        self.postMessage({ kind: 'committed', ...result })
      }
    } catch (error) {
      if (!cancellation.signal.aborted) {
        self.postMessage({ kind: 'error', message: importError(error, data.kind === 'commit') })
      }
    }
  })()
}
