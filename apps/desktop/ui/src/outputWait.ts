import { t } from './i18n.ts'

// Match only new output for one explicitly started step. Keep at most the
// suffix that could form a cross-chunk match. Never retain a transcript.
export function waitForOutput(needle: string, signal: AbortSignal) {
  let suffix = ''
  let finish: (reason?: Error) => void
  let closed = false
  const done = new Promise<void>((resolve, reject) => {
    const abort = () => finish(new DOMException('Stopped', 'AbortError'))
    const timer = setTimeout(
      () =>
        finish(
          Error(t('No output match within 30 seconds.', 'Keine passende Ausgabe innerhalb von 30 Sekunden.')),
        ),
      30000,
    )
    finish = (reason) => {
      if (closed) return
      closed = true
      suffix = ''
      signal.removeEventListener('abort', abort)
      clearTimeout(timer)
      if (reason) reject(reason)
      else resolve()
    }
    if (signal.aborted) abort()
    else signal.addEventListener('abort', abort, { once: true })
  })
  return {
    done,
    cancel: () => finish(),
    push(chunk: string) {
      if (closed) return
      const input = suffix + chunk
      if (input.includes(needle)) finish()
      else suffix = needle.length > 1 ? input.slice(1 - needle.length) : ''
    },
  }
}
