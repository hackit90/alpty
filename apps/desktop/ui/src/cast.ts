import { t } from './i18n.ts'

export const maxCastBytes = 64 * 1024 * 1024
type Size = { width: number; height: number }
type Event = { time: number; text: string } | { time: number; size: Size }
export type Cast = Size & { duration: number; events: Event[] }

function size(width: number, height: number): Size {
  if (
    !Number.isInteger(width) ||
    !Number.isInteger(height) ||
    width < 2 ||
    height < 1 ||
    width > 512 ||
    height > 256
  )
    throw Error(
      t(
        'Invalid terminal size. The maximum is 512 columns by 256 rows.',
        'Ungültige Terminalgröße. Unterstützt werden bis zu 512 × 256 Zeichen.',
      ),
    )
  return { width, height }
}

export function parseCast(text: string): Cast {
  if (text.length > maxCastBytes)
    throw Error(t('The recording exceeds 64 MiB.', 'Die Aufnahme überschreitet 64 MiB.'))
  let offset = 0
  let line = 0
  function next() {
    const newline = text.indexOf('\n', offset)
    const end = newline < 0 ? text.length : newline
    line++
    if (line > 500001 || end - offset > 1024 * 1024)
      throw Error(
        t(
          'The recording contains too many events or an event is too large.',
          'Zu viele oder zu große Aufnahmeereignisse.',
        ),
      )
    try {
      return JSON.parse(text.slice(offset, end))
    } catch {
      throw Error(t(`Invalid JSON on line ${line}.`, `Ungültiges JSON in Zeile ${line}.`))
    } finally {
      offset = end + 1
    }
  }
  const header = next()
  if (header?.version !== 2)
    throw Error(t('Open an Asciicast v2 recording.', 'Bitte eine Asciicast-Datei der Version 2 öffnen.'))
  const initial = size(header.width, header.height)
  const events: Event[] = []
  let duration = 0
  let resizes = 0
  let output = false
  while (offset < text.length) {
    const event = next()
    if (
      !Array.isArray(event) ||
      event.length !== 3 ||
      !Number.isFinite(event[0]) ||
      event[0] < duration ||
      event[0] > Number.MAX_SAFE_INTEGER / 1000 ||
      typeof event[2] !== 'string'
    )
      throw Error(t(`Invalid event on line ${line}.`, `Ungültiges Ereignis in Zeile ${line}.`))
    const [time, kind, data] = event
    duration = time
    if (kind === 'o') {
      if (data) {
        events.push({ time, text: data })
        output = true
      }
    } else if (kind === 'r') {
      const match = /^(\d{1,3})x(\d{1,3})$/.exec(data)
      if (!match || ++resizes > 4096)
        throw Error(
          t(
            'A resize event is invalid or there are too many of them.',
            'Ungültige oder zu viele Größenänderungen.',
          ),
        )
      events.push({ time, size: size(+match[1], +match[2]) })
    } else if (kind !== 'm' && kind !== 'i')
      throw Error(t(`Unknown event on line ${line}.`, `Unbekanntes Ereignis in Zeile ${line}.`))
    // Never render or retain separate input records or marker strings.
  }
  if (!output)
    throw Error(t('This recording has no terminal output.', 'Diese Aufnahme enthält keine Terminalausgabe.'))
  return { ...initial, duration, events }
}
