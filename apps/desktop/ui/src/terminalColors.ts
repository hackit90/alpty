import { uiError } from './i18n.ts'

export const ansi = [
  'black',
  'red',
  'green',
  'yellow',
  'blue',
  'magenta',
  'cyan',
  'white',
  'brightBlack',
  'brightRed',
  'brightGreen',
  'brightYellow',
  'brightBlue',
  'brightMagenta',
  'brightCyan',
  'brightWhite',
] as const
export const basics = ['background', 'foreground', 'cursor', 'selectionBackground'] as const
const fields = [...basics, ...ansi] as const
export type Colors = Record<(typeof fields)[number], string>
export type ImportedColors = { name: string; colors: Colors }

function invalid(): never {
  throw uiError(
    'Use a Windows Terminal JSON scheme or an iTerm2 RGB palette with foreground, background and 16 ANSI colors.',
    'Verwende ein Windows-Terminal-JSON-Schema oder eine iTerm2-RGB-Palette mit Textfarbe, Hintergrund und 16 ANSI-Farben.',
  )
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

// Never pass arbitrary settings or file fields through to xterm or CSS.
export function storedColors(value: unknown): Colors | undefined {
  if (!isObject(value)) return
  const result = {} as Colors
  for (const key of fields) {
    const color = value[key]
    if (typeof color !== 'string' || !/^#[0-9a-f]{6}$/i.test(color)) return
    result[key] = color
  }
  return contrast(result.foreground, result.background) >= 4.5 ? result : undefined
}

function rgb(value: unknown) {
  if (typeof value !== 'string') invalid()
  if (/^#[0-9a-f]{6}$/i.test(value)) return value.toLowerCase()
  if (/^#[0-9a-f]{3}$/i.test(value))
    return (
      '#' +
      Array.from(value.slice(1), (c) => c + c)
        .join('')
        .toLowerCase()
    )
  return invalid()
}

function windows(input: unknown): ImportedColors {
  if (
    !isObject(input) ||
    typeof input.name !== 'string' ||
    !input.name.trim() ||
    input.name.length > 100 ||
    /[\p{Cc}\p{Cf}]/u.test(input.name)
  )
    invalid()
  const colors = {} as Colors
  colors.foreground = rgb(input.foreground)
  colors.background = rgb(input.background)
  colors.cursor = input.cursorColor === undefined ? colors.foreground : rgb(input.cursorColor)
  colors.selectionBackground =
    input.selectionBackground === undefined ? colors.foreground : rgb(input.selectionBackground)
  for (const key of ansi)
    colors[key] = rgb(input[key === 'magenta' ? 'purple' : key === 'brightMagenta' ? 'brightPurple' : key])
  return { name: input.name.trim(), colors }
}

function dict(node: Element | undefined) {
  if (!node || node.tagName !== 'dict') invalid()
  const pairs = Array.from(node.children)
  const values = new Map<string, Element>()
  for (let i = 0; i < pairs.length; i += 2) {
    const label = pairs[i]
    const key = label.textContent?.trim()
    if (label.tagName !== 'key' || label.children.length || !pairs[i + 1] || !key || values.has(key))
      invalid()
    values.set(key, pairs[i + 1])
  }
  return values
}

function component(node: Element | undefined) {
  if (!node || !['real', 'integer'].includes(node.tagName) || node.children.length) invalid()
  const text = node.textContent?.trim()
  if (!text || !/^[-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?$/i.test(text)) invalid()
  const value = Number(text)
  if (!Number.isFinite(value) || value < 0 || value > 1) invalid()
  return Math.round(value * 255)
    .toString(16)
    .padStart(2, '0')
}

function iterm(input: string): Colors {
  // Remove only the standard plist preamble. Reject entity references, DTDs,
  // processing instructions, namespaces and non-plist markup before parsing.
  const plain = input
    .trim()
    .replace(/^<\?xml\s+version="1\.0"(?:\s+encoding="utf-8")?\s*\?>\s*/i, '')
    .replace(
      /^<!DOCTYPE plist PUBLIC "-\/\/Apple\/\/DTD PLIST 1\.0\/\/EN" "https?:\/\/www\.apple\.com\/DTDs\/PropertyList-1\.0\.dtd">\s*/,
      '',
    )
  if (/&|<(?!plist(?: version="1\.0")?>|\/plist>|\/?(?:dict|key|real|integer|string)>)/.test(plain)) invalid()
  const document = new DOMParser().parseFromString(plain, 'application/xml')
  const root = document.documentElement
  if (
    root.tagName !== 'plist' ||
    root.children.length !== 1 ||
    document.getElementsByTagName('parsererror').length
  )
    invalid()
  const entries = dict(root.children[0])
  function color(key: string) {
    const channels = dict(entries.get(key))
    return (
      '#' +
      ['Red', 'Green', 'Blue'].map((channel) => component(channels.get(channel + ' Component'))).join('')
    )
  }
  const colors = {} as Colors
  colors.foreground = color('Foreground Color')
  colors.background = color('Background Color')
  colors.cursor = entries.has('Cursor Color') ? color('Cursor Color') : colors.foreground
  colors.selectionBackground = entries.has('Selection Color') ? color('Selection Color') : colors.foreground
  ansi.forEach((key, i) => (colors[key] = color('Ansi ' + i + ' Color')))
  return colors
}

export async function readColors(file: File): Promise<ImportedColors[]> {
  if (file.size > 256 * 1024)
    throw uiError(
      'Color files must be 256 KiB or smaller.',
      'Farbdateien dürfen höchstens 256 KiB groß sein.',
    )
  let text: string
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer())
  } catch {
    invalid()
  }
  if (/\.itermcolors$/i.test(file.name)) return [{ name: 'iTerm2', colors: iterm(text) }]
  if (!/\.json$/i.test(file.name)) invalid()
  let json: unknown
  try {
    json = JSON.parse(text)
  } catch {
    invalid()
  }
  const schemes = isObject(json) && 'schemes' in json ? json.schemes : [json]
  if (!Array.isArray(schemes) || !schemes.length || schemes.length > 128) invalid()
  return schemes.map(windows)
}

function luminance(color: string) {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const x = parseInt(color.slice(i, i + 2), 16) / 255
    return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4
  })
  return r * 0.2126 + g * 0.7152 + b * 0.0722
}
export function contrast(a: string, b: string) {
  const x = luminance(a),
    y = luminance(b)
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05)
}
export function selectionText(color: string) {
  return contrast('#000000', color) > contrast('#ffffff', color) ? '#000000' : '#ffffff'
}
