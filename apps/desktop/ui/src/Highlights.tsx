import type { IDecoration, IMarker, ITheme, Terminal } from '@xterm/xterm'
import { t } from './i18n'
import './Highlights.css'

export const defaultHighlights = {
  enabled: false,
  errors: 'error, failed, fatal',
  warnings: 'warn, warning',
  successes: 'success, passed',
}
export type HighlightPreferences = typeof defaultHighlights
const groups = ['errors', 'warnings', 'successes'] as const
const fieldLimit = 128

export function HighlightSettings({
  value = defaultHighlights,
  change,
}: {
  value?: HighlightPreferences
  change: (value: HighlightPreferences) => void
}) {
  const labels = {
    errors: t('Errors', 'Fehler'),
    warnings: t('Warnings', 'Warnungen'),
    successes: t('Successes', 'Erfolge'),
  }
  const label = t('Highlight keywords', 'Schlüsselwörter hervorheben')
  return (
    <>
      <h2>{t('Terminal highlights', 'Hervorhebungen im Terminal')}</h2>
      <section className="list highlights">
        <label className="row">
          <span>
            {label}
            <small>
              {t(
                'Separate words or phrases with commas. Matching ignores case.',
                'Wörter oder Wortgruppen durch Kommas trennen. Groß- und Kleinschreibung spielt keine Rolle.',
              )}
            </small>
          </span>
          <input
            type="checkbox"
            role="switch"
            aria-label={label}
            checked={value.enabled}
            onChange={(e) => change({ ...value, enabled: e.target.checked })}
          />
        </label>
        {value.enabled &&
          groups.map((group) => (
            <label key={group} className="row highlight-words">
              <span className={group}>{labels[group]}</span>
              <input
                type="text"
                spellCheck={false}
                autoComplete="off"
                maxLength={fieldLimit}
                value={value[group]}
                onChange={(e) => change({ ...value, [group]: e.target.value })}
              />
            </label>
          ))}
      </section>
    </>
  )
}

type Span = { x: number; width: number; color: string }
const maxMarks = 160
const maxCells = 65536

// Build a temporary cell map for each wrapped line. UTF-16 offsets differ from
// terminal columns for wide characters, surrogate pairs and combining marks.
function visibleMatches(term: Terminal, pattern: RegExp, colors: Map<string, string>) {
  const buffer = term.buffer.active
  const matches = new Map<number, Span[]>()
  if (buffer.type !== 'normal') return matches
  const cell = buffer.getNullCell()
  const { cols } = term
  const bottom = buffer.viewportY + Math.min(term.rows, Math.floor(maxCells / cols))
  let text = ''
  const positions: number[] = []
  let count = 0
  for (let row = buffer.viewportY; row < bottom; row++) {
    const line = buffer.getLine(row)
    if (!line) break
    for (let x = 0; x < cols; x++) {
      if (!line.getCell(x, cell) || !cell.getWidth()) continue
      const chars = cell.getChars() || ' '
      const visible = cell.isInvisible() || chars.length > 32 ? '\0' : chars
      text += visible
      for (let i = 0; i < visible.length; i++) positions.push(row * cols + x)
    }
    if (row + 1 < bottom && buffer.getLine(row + 1)?.isWrapped) continue
    for (const match of text.matchAll(pattern)) {
      const color = colors.get(match[1].toLowerCase())
      if (!color) continue
      const end = match.index! + match[0].length
      const limit = positions[end] ?? (row + 1) * cols
      let start = positions[end - match[1].length]
      while (start < limit) {
        const y = Math.floor(start / cols)
        const x = start % cols
        const width = Math.min(cols - x, limit - start)
        const spans = matches.get(y) ?? []
        spans.push({ x, width, color })
        matches.set(y, spans)
        if (++count === maxMarks) return matches
        start += width
      }
    }
    text = ''
    positions.length = 0
  }
  return matches
}

export function installHighlights(term: Terminal, value: HighlightPreferences | undefined, theme: ITheme) {
  if (value?.enabled !== true) return
  const palette = { errors: theme.red, warnings: theme.yellow, successes: theme.green }
  const colors = new Map<string, string>()
  for (const group of groups) {
    const color = palette[group]
    if (!color || typeof value[group] !== 'string') continue
    for (const word of value[group].slice(0, fieldLimit).split(',')) {
      const key = word.trim().toLowerCase()
      if (key && !colors.has(key)) colors.set(key, color)
    }
  }
  if (!colors.size) return
  const literals = [...colors.keys()]
    .sort((a, b) => b.length - a.length)
    .map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    .join('|')
  const boundary = '[^\\p{L}\\p{M}\\p{N}_]'
  const pattern = new RegExp(`(?:^|${boundary})(${literals})(?![\\p{L}\\p{M}\\p{N}_])`, 'giu')

  // xterm batches render events by frame. Keep only geometry and colors for
  // the visible rows, reusing their markers while the scrollback moves.
  const rows = new Map<IMarker, { spans: Span[]; decorations: IDecoration[] }>()
  function reconcile(next: Map<number, Span[]>) {
    for (const [marker, { spans, decorations }] of rows) {
      const desired = next.get(marker.line)
      if (
        desired?.length === spans.length &&
        desired.every(
          ({ x, width, color }, i) =>
            x === spans[i].x && width === spans[i].width && color === spans[i].color,
        )
      ) {
        next.delete(marker.line)
        continue
      }
      for (const decoration of decorations) decoration.dispose()
      marker.dispose()
      rows.delete(marker)
    }
    const buffer = term.buffer.active
    for (const [row, spans] of next) {
      const marker = term.registerMarker(row - buffer.baseY - buffer.cursorY)
      const decorations: IDecoration[] = []
      for (const { x, width, color } of spans) {
        const mark = term.registerDecoration({ marker, x, width })
        if (!mark) continue
        mark.onRender((element) => {
          if (element.classList.contains('keyword-mark')) return
          element.classList.add('keyword-mark')
          element.style.setProperty('--keyword-color', color)
        })
        decorations.push(mark)
      }
      rows.set(marker, { spans, decorations })
    }
  }
  const render = () => reconcile(visibleMatches(term, pattern, colors))
  const clear = () => reconcile(new Map())
  const paint = term.onRender(render)
  const resize = term.onResize(clear)
  const buffer = term.buffer.onBufferChange(clear)
  render()
  return () => {
    paint.dispose()
    resize.dispose()
    buffer.dispose()
    clear()
  }
}
