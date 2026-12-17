import { uiError, t } from './i18n.ts'

export type Step = { text: string; enter: boolean; delayMs: number; waitFor?: string }
export type Definition = { name: string; steps: Step[] }
export type Macro = Definition & { id: string }
export type Candidate = { name: string; value?: Definition; problem?: string }
const encoder = new TextEncoder()
export const maxSteps = 256
export const maxBytes = 24 * 1024 * 1024
// Command text is one printable line. Timing and Enter are separate, visible actions.
const hidden = /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u
export function validation(item: Definition) {
  if (
    !item.name.trim() ||
    item.name !== item.name.trim() ||
    item.name.length > 160 ||
    Array.from(item.name).length > 80 ||
    hidden.test(item.name)
  )
    return t('Use a name of 1–80 visible characters.', 'Verwende einen Namen mit 1–80 sichtbaren Zeichen.')
  if (!item.steps.length || item.steps.length > maxSteps)
    return t('Use 1–256 steps.', 'Verwende 1–256 Schritte.')
  let size = 0,
    matches = 0,
    wait = 0,
    emits = false
  for (const s of item.steps) {
    if (hidden.test(s.text))
      return t(
        'Remove hidden characters and line breaks. Use Enter as a separate action.',
        'Entferne unsichtbare Zeichen und Zeilenumbrüche. Verwende die Eingabetaste als eigene Aktion.',
      )
    if (!Number.isInteger(s.delayMs) || s.delayMs < 0 || s.delayMs > 60000)
      return t('Delays must be 0–60,000 milliseconds.', 'Pausen müssen 0–60.000 Millisekunden lang sein.')
    if (!s.text && !s.enter && !s.delayMs)
      return t(
        'A step must send text, press Enter or wait.',
        'Ein Schritt muss Text senden, die Eingabetaste drücken oder warten.',
      )
    if (s.waitFor !== undefined) {
      if (
        (!s.text && !s.enter) ||
        !s.waitFor.trim() ||
        hidden.test(s.waitFor) ||
        encoder.encode(s.waitFor).length > 128 ||
        ++matches > 20
      )
        return t(
          'Use up to 20 output checks of 1–128 bytes after steps that send input.',
          'Bis zu 20 Ausgabeprüfungen mit 1–128 Bytes nach Schritten mit Eingabe.',
        )
      size += encoder.encode(s.waitFor).length
    }
    const bytes = encoder.encode(s.text).length
    if (bytes > 4096) return t('A step exceeds 4 KiB.', 'Ein Schritt ist größer als 4 KiB.')
    size += bytes
    wait += s.delayMs
    emits ||= !!s.text || s.enter
  }
  if (!emits || size > 65536 || wait > 600000)
    return t(
      'Include input and stay within 64 KiB and 10 minutes of delays.',
      'Mindestens eine Eingabe ist erforderlich. Maximal 64 KiB und 10 Minuten Pause insgesamt.',
    )
  return ''
}

function bad(): never {
  throw uiError('Invalid or unsupported macro format.', 'Ungültiges oder nicht unterstütztes Makroformat.')
}
function exact(value: unknown, keys: string): value is Record<string, unknown> {
  return (
    !!value &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    Object.keys(value).sort().join(' ') === keys
  )
}
function portable(entry: unknown): Definition {
  if (
    !exact(entry, 'name steps') ||
    typeof entry.name !== 'string' ||
    !Array.isArray(entry.steps) ||
    entry.steps.length > maxSteps
  )
    bad()
  const steps = entry.steps.map((s: unknown) => {
    if (
      (!exact(s, 'delayMs enter text') && !exact(s, 'delayMs enter text waitFor')) ||
      (s.waitFor !== undefined && typeof s.waitFor !== 'string') ||
      typeof s.text !== 'string' ||
      typeof s.enter !== 'boolean' ||
      typeof s.delayMs !== 'number'
    )
      bad()
    return {
      text: s.text,
      enter: s.enter,
      delayMs: s.delayMs,
      ...(typeof s.waitFor === 'string' ? { waitFor: s.waitFor } : {}),
    }
  })
  return { name: entry.name, steps }
}

// Only accept the documented-by-example WM_CHAR subset of .mxtmacros.
// The numeric code and its printable representation must agree. Reject the
// entire entry on a special key, a plugin action or any unrecognized token.
function moba(name: string, body: string): Definition {
  const steps: Step[] = []
  let delayMs = 0,
    text = ''
  function flush(enter: boolean) {
    if (steps.length >= maxSteps) bad()
    steps.push({ text, delayMs, enter })
    delayMs = 0
    text = ''
  }
  if (body.length > 2 * 1024 * 1024) bad()
  const tokens = body.split('|', 65538)
  if (tokens.length >= 65538) bad()
  if (tokens[tokens.length - 1] === '') tokens.pop()
  for (const token of tokens) {
    const sleep = /^0:0:0:SLEEPEQUAL(\d{1,5})$/.exec(token)
    if (sleep) {
      if (text || delayMs) flush(false)
      delayMs = Number(sleep[1])
      continue
    }
    const key = /^258:(\d{1,5}):\d{1,10}:(.+)$/u.exec(token)
    if (!key) bad()
    const code = Number(key[1]),
      label = key[2]
    if (code === 13 && label === 'RETURN') {
      flush(true)
      continue
    }
    const ch = String.fromCodePoint(code)
    if (
      code > 65535 ||
      hidden.test(ch) ||
      (label !== ch &&
        !(code === 32 && label === 'SPACE') &&
        !(code === 124 && label === 'PIPE') &&
        !(code === 61 && label === 'EQUAL'))
    )
      bad()
    text += ch
    if (text.length > 4096) bad()
  }
  if (text || delayMs) flush(false)
  return { name, steps }
}

function candidate(name: unknown, read: () => Definition): Candidate {
  const label = typeof name === 'string' && !hidden.test(name) && name.length <= 160 ? name : '—'
  try {
    const value = read()
    const problem = validation(value)
    return problem ? { name: label, problem } : { name: label, value }
  } catch {
    return {
      name: label,
      problem: t(
        'Unknown action or malformed entry. Entire macro skipped.',
        'Unbekannte Aktion oder ungültiger Eintrag. Makro vollständig übersprungen.',
      ),
    }
  }
}
function depthLimit(text: string) {
  let separators = 0,
    depth = 0,
    quoted = false,
    escape = false
  for (const ch of text) {
    if (escape) {
      escape = false
      continue
    }
    if (quoted && ch === '\\') {
      escape = true
      continue
    }
    if (ch === '"') {
      quoted = !quoted
      continue
    }
    if (quoted) continue
    // A maximal valid export contains fewer than 550,000 separators.
    // Reject oversized collections before JSON.parse allocates their nodes.
    if ((ch === ',' || ch === ':') && ++separators > 550000) bad()
    if ((ch === '[' || ch === '{') && ++depth > 6) bad()
    if ((ch === ']' || ch === '}') && --depth < 0) bad()
  }
}
export function parseFile(name: string, bytes: Uint8Array): Candidate[] {
  if (!bytes.length || bytes.length > maxBytes) bad()
  const utf16 =
    bytes[0] === 255 && bytes[1] === 254
      ? 'utf-16le'
      : bytes[0] === 254 && bytes[1] === 255
        ? 'utf-16be'
        : undefined
  let text: string
  try {
    text = new TextDecoder(utf16 || 'utf-8', { fatal: true }).decode(bytes)
  } catch {
    throw uiError(
      'Use UTF-8 or UTF-16 with a byte order mark.',
      'Verwende UTF-8 oder UTF-16 mit Byte Order Mark.',
    )
  }
  if (text.includes('\0')) bad()
  if (/\.json$/i.test(name)) {
    depthLimit(text)
    let root: unknown
    try {
      root = JSON.parse(text)
    } catch {
      bad()
    }
    if (
      !exact(root, 'format macros version') ||
      root.version !== 1 ||
      root.format !== 'alpine-ty/macros' ||
      !Array.isArray(root.macros) ||
      !root.macros.length ||
      root.macros.length > 256
    )
      bad()
    return root.macros.map((m) => candidate(m?.name, () => portable(m)))
  }
  if (!/\.(mxtmacros|ini)$/i.test(name) || bytes.length > 4 * 1024 * 1024) bad()
  const entries: Candidate[] = []
  let macros = false
  for (const match of text.matchAll(/[^\r\n]+/g)) {
    const line = match[0]
    if (/^\s*\[.*\]\s*$/.test(line)) {
      macros = line.trim().toLowerCase() === '[macros]'
      continue
    }
    if (!macros || !line.trim() || /^\s*[;#]/.test(line)) continue
    if (entries.length >= 256) bad()
    const split = line.indexOf('=')
    if (split < 1) bad()
    const label = line.slice(0, split).trim()
    entries.push(candidate(label, () => moba(label, line.slice(split + 1))))
  }
  if (!entries.length) throw uiError('No [Macros] entries found.', 'Keine Einträge unter [Macros] gefunden.')
  return entries
}
