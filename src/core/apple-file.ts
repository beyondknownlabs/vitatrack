import type { AppleSource } from './apple'

interface FileRead { id: number; offset: number; length: number }
interface FileChunk { id: number; buffer?: ArrayBuffer; error?: string }

export function serveAppleFile(port: MessagePort, file: File) {
  port.onmessage = async ({ data }: MessageEvent<FileRead>) => {
    const { id, offset, length } = data
    if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(length) || offset < 0 || length < 0 ||
        length > 8 * 1024 * 1024 || offset + length > file.size) {
      port.postMessage({ id, error: 'InvalidStateError' } satisfies FileChunk)
      return
    }
    try {
      const buffer = await file.slice(offset, offset + length).arrayBuffer()
      port.postMessage({ id, buffer } satisfies FileChunk, [buffer])
    } catch {
      port.postMessage({ id, error: 'NotReadableError' } satisfies FileChunk)
    }
  }
}

export function workerAppleSource(port: MessagePort, size: number, signal: AbortSignal): AppleSource {
  let sequence = 0
  const pending = new Map<number, { resolve: (bytes: Uint8Array) => void; reject: (error: unknown) => void }>()
  port.onmessage = ({ data }: MessageEvent<FileChunk>) => {
    const request = pending.get(data.id)
    if (!request) return
    pending.delete(data.id)
    if (data.buffer) request.resolve(new Uint8Array(data.buffer))
    else request.reject(new DOMException('The selected file could not be read.', data.error ?? 'NotReadableError'))
  }
  signal.addEventListener('abort', () => {
    for (const request of pending.values()) request.reject(signal.reason)
    pending.clear()
    port.close()
  }, { once: true })
  return {
    size,
    read(offset, length) {
      signal.throwIfAborted()
      return new Promise((resolve, reject) => {
        const id = sequence++
        pending.set(id, { resolve, reject })
        port.postMessage({ id, offset, length } satisfies FileRead)
      })
    },
  }
}
