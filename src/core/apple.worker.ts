import { commitApple, recoverApplePreview, stageApple, type AppleOptions, type ApplePreview } from './apple'
import { db, dropStage } from './db'
import { workerAppleSource } from './apple-file'

type Command = { kind: 'read'; port: MessagePort; size: number; options: AppleOptions; id: string } |
  { kind: 'recover'; id: string } | { kind: 'commit'; preview: ApplePreview; removeMissing?: boolean } | { kind: 'cancel'; id: string } | { kind: 'pause' }
let cancellation = new AbortController()
let operation: Promise<void> | undefined

function importError(error: unknown, saving: boolean) {
  const name = error && typeof error === 'object' && 'name' in error ? error.name : undefined
  switch (name) {
    case 'QuotaExceededError':
      return 'This device ran out of browser storage. Resume the pending save after freeing space, or discard it and use a shorter date range.'
    case 'NotReadableError':
    case 'NotFoundError':
    case 'InvalidStateError':
      return 'Safari could not read the selected file. Save or download it to On My iPhone in Files, then select it again.'
    case 'TransactionInactiveError':
    case 'AbortError':
    case 'DatabaseClosedError':
    case 'UnknownError':
    case 'InvalidAccessError':
      return 'Browser storage interrupted the import. Keep VitaTrack open and try a shorter date range.'
    case 'EncodingError':
      return 'The file could not be decoded as Apple Health XML. Select the original export.zip or its export.xml.'
    case 'TypeError':
    case 'DataError':
      return 'The browser could not process part of this export (' + name + '). In Files, tap the ZIP to extract it and try selecting export.xml.'
    default: {
      if (error instanceof Error && name === 'Error') return error.message
      const code = typeof name === 'string' && /^[A-Za-z]{1,40}Error$/.test(name) ? ' (' + name + ')' : ''
      return saving ? 'Could not save the staged export to browser storage' + code + '.' :
        'Could not finish reading the export' + code + '. Your previous imports are still saved.'
    }
  }
}

self.onmessage = ({ data }: MessageEvent<Command>) => {
  if (data.kind === 'pause') {
    cancellation.abort()
    void operation?.then(() => self.postMessage({ kind: 'paused' }))
    return
  }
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
      if (data.kind === 'recover') {
        const preview = await recoverApplePreview(db, data.id)
        if (!cancellation.signal.aborted) self.postMessage({ kind: 'preview', preview })
      } else if (data.kind === 'read') {
        const input = workerAppleSource(data.port, data.size, cancellation.signal)
        const preview = await stageApple(db, input, data.options, cancellation.signal,
          (stage, bytes, total) => self.postMessage({ kind: 'progress', stage, bytes, total }), data.id)
        if (!cancellation.signal.aborted) self.postMessage({ kind: 'preview', preview })
      } else {
        const result = await commitApple(db, data.preview, cancellation.signal, data.removeMissing,
          (_stage, saved, total) => self.postMessage({ kind: 'saving', saved, total }))
        self.postMessage({ kind: 'committed', ...result })
      }
    } catch (error) {
      if (!cancellation.signal.aborted) {
        self.postMessage({ kind: 'error', message: importError(error, data.kind === 'commit') })
      }
    } finally {
      if (data.kind === 'read') data.port.close()
    }
  })()
}
