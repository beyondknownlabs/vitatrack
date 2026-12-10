import { commitApple, stageApple, type AppleOptions, type ApplePreview } from './apple'
import { db, dropStage } from './db'

type Command = { kind: 'read'; file: File; options: AppleOptions; id: string } |
  { kind: 'commit'; preview: ApplePreview; removeMissing?: boolean } | { kind: 'cancel'; id: string }
let cancellation = new AbortController()
let operation: Promise<void> | undefined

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
        const message = error instanceof Error && ['Error', 'QuotaExceededError'].includes(error.name)
          ? error.message : 'Unable to read or save this export. Check its format and available storage.'
        self.postMessage({ kind: 'error', message })
      }
    }
  })()
}
