import { useRef, useState } from 'react'
import type { ITheme } from '@xterm/xterm'
import { FileUp, Palette, RotateCcw } from 'lucide-react'
import { Modal, Notice, useTask } from './common'
import { t } from './i18n'
import {
  ansi,
  basics,
  contrast,
  readColors,
  selectionText,
  storedColors,
  type Colors,
  type ImportedColors,
} from './terminalColors'
import './ColorEditor.css'

type Props = { base: ITheme; value?: Colors; change: (colors?: Colors) => void }

export function TerminalColors({ base, value, change }: Props) {
  const [open, show] = useState(false)
  const custom = storedColors(value)
  const initial = custom ?? storedColors(base)
  if (!initial) return null
  return (
    <div className="row terminal-colors">
      <span>
        {t('Terminal colors', 'Terminalfarben')}
        <small>
          {custom
            ? t('Custom colors for terminals and recordings', 'Eigene Farben für Terminals und Aufnahmen')
            : t('Follows the app color scheme', 'Folgt dem Farbschema der App')}
        </small>
      </span>
      <div className="actions">
        {custom && (
          <button className="textbutton" onClick={() => change()}>
            <RotateCcw />
            {t('Reset', 'Zurücksetzen')}
          </button>
        )}
        <button className="btn" onClick={() => show(true)}>
          <Palette />
          {t('Customize colors', 'Farben anpassen')}
        </button>
      </div>
      {open && (
        <Editor
          initial={initial}
          close={() => show(false)}
          save={(colors) => {
            change(colors)
            show(false)
          }}
        />
      )}
    </div>
  )
}

function Editor({
  initial,
  close,
  save,
}: {
  initial: Colors
  close: () => void
  save: (colors: Colors) => void
}) {
  const [draft, setDraft] = useState(initial)
  const [options, setOptions] = useState<ImportedColors[]>([])
  const [index, select] = useState(0)
  const file = useRef<HTMLInputElement>(null)
  const { busy, error, run, setError } = useTask()
  const ratio = contrast(draft.foreground, draft.background)
  const weak = ratio < 4.5
  const names = [
    t('Background', 'Hintergrund'),
    t('Foreground', 'Textfarbe'),
    'Cursor',
    t('Selection', 'Auswahl'),
  ]
  const colors = [
    t('Black', 'Schwarz'),
    t('Red', 'Rot'),
    t('Green', 'Grün'),
    t('Yellow', 'Gelb'),
    t('Blue', 'Blau'),
    'Magenta',
    'Cyan',
    t('White', 'Weiß'),
  ]
  function picker(key: keyof Colors, label: string) {
    return (
      <label key={key} title={label + ' · ' + draft[key]} style={{ backgroundColor: draft[key] }}>
        <input
          type="color"
          aria-label={label}
          value={draft[key]}
          disabled={busy}
          onChange={(e) => {
            setError('')
            setDraft({ ...draft, [key]: e.currentTarget.value })
          }}
        />
      </label>
    )
  }
  return (
    <Modal icon={Palette} title={t('Terminal colors', 'Terminalfarben')} close={close} wide>
      <div className="stack color-editor">
        <div className="color-source">
          <input
            hidden
            ref={file}
            type="file"
            accept=".itermcolors,.json"
            onChange={(event) => {
              const selected = event.currentTarget.files?.[0]
              event.currentTarget.value = ''
              if (selected)
                run(async () => {
                  const all = await readColors(selected)
                  setOptions(all)
                  select(0)
                  setDraft(all[0].colors)
                })
            }}
          />
          <button className="btn" disabled={busy} onClick={() => file.current?.click()}>
            <FileUp />
            {t('Import colors', 'Farben importieren')}
          </button>
          {options.length > 1 ? (
            <select
              aria-label={t('Imported scheme', 'Importiertes Schema')}
              disabled={busy}
              value={index}
              onChange={(event) => {
                const i = Number(event.currentTarget.value)
                setError('')
                select(i)
                setDraft(options[i].colors)
              }}
            >
              {options.map((scheme, i) => (
                <option key={i} value={i}>
                  {scheme.name}
                </option>
              ))}
            </select>
          ) : (
            <small className="truncate">
              {options[0]?.name ?? 'Windows Terminal (.json) · iTerm2 (.itermcolors)'}
            </small>
          )}
        </div>
        <Notice>{error}</Notice>
        <div className="color-preview" style={{ backgroundColor: draft.background, color: draft.foreground }}>
          <span style={{ color: draft.green }}>alex@lab</span>{' '}
          <span style={{ color: draft.blue }}>~/src</span> $ echo{' '}
          <span
            style={{
              backgroundColor: draft.selectionBackground,
              color: selectionText(draft.selectionBackground),
            }}
          >
            Alpine Ty
          </span>{' '}
          <i style={{ backgroundColor: draft.cursor }} />
        </div>
        <div className="base-colors">
          {basics.map((key, i) => (
            <div key={key}>
              {picker(key, names[i])}
              <span>{names[i]}</span>
            </div>
          ))}
        </div>
        <div className="ansi-colors">
          {ansi.map((key, i) => picker(key, i < 8 ? colors[i] : t('Bright ', 'Hell · ') + colors[i - 8]))}
        </div>
        <small className={weak ? 'danger' : ''}>
          {t('Text contrast', 'Textkontrast')} {ratio.toFixed(2)}:1{' '}
          {weak && t(' · Minimum 4.5:1', ' · Mindestens 4,5:1')}
        </small>
        <div className="bottom">
          <button className="btn" onClick={close}>
            {t('Cancel', 'Abbrechen')}
          </button>
          <button className="btn primary" disabled={busy || weak || !!error} onClick={() => save(draft)}>
            {t('Apply colors', 'Farben übernehmen')}
          </button>
        </div>
      </div>
    </Modal>
  )
}
