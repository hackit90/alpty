import { Parameters } from './ParameterDialog'
import { parameterNames } from './parameters'
import { useEffect, useRef, useState } from 'react'
import {
  ArrowDown,
  ArrowUp,
  Check,
  ChevronRight,
  Copy,
  CornerDownLeft,
  Download,
  FileUp,
  FolderOpen,
  MousePointerClick,
  PanelsTopLeft,
  Pencil,
  Play,
  Plus,
  Search,
  Trash2,
  Video,
  Timer,
} from 'lucide-react'
import { invoke, type Snippet, type Connection } from './api'
import { Busy, IconBtn, Modal, Notice, PageHead, useTask } from './common'
import { t, uiError } from './i18n'
import { TargetPicker } from './TargetPicker'
import { labelFor, targetOf, targetsReady, type Target } from './targets'
import {
  parseFile,
  validation,
  maxBytes,
  maxSteps,
  type Candidate,
  type Macro,
  type Definition,
  type Step,
} from './macroFormat'
import './Macros.css'

const fresh = (): Step => ({ text: '', enter: true, delayMs: 0 })
export const emptyMacro = (): Macro => ({ name: '', steps: [fresh()], id: crypto.randomUUID() })
export type Operation = { target: Target; play?: { item: Macro; manual: boolean; targets: Target[] } }
const brief = (value: Definition) =>
  value.steps.length +
  (value.steps.length === 1 ? t(' step', ' Schritt') : t(' steps', ' Schritte')) +
  ' · ' +
  Number((value.steps.reduce((sum, s) => sum + (s.delayMs || 0), 0) / 1000).toFixed(3)) +
  ' s'
const storeWarning = () =>
  t(
    'Saved macros are local, unencrypted text. Keep passwords and tokens out of them.',
    'Gespeicherte Makros liegen lokal im Klartext. Verwende keine Passwörter oder Tokens.',
  )
const commit = (additions: Macro[], previous?: Macro) =>
  invoke<Macro[]>('macro_commit', { additions, previous: previous ?? null })

function uniqueName(original: string, taken: Set<string>) {
  let name = original
  for (let n = 2; taken.has(name.toLowerCase()); n++) {
    const suffix = ' (' + n + ')'
    name =
      Array.from(original)
        .slice(0, 80 - suffix.length)
        .join('')
        .trimEnd() + suffix
  }
  return name
}

function bind(item: Macro, lines: string[]): Macro {
  return { ...item, steps: item.steps.map((s, i) => ({ ...s, text: lines[i] })) }
}

function Preview({ item }: { item: Definition }) {
  return (
    <ol className="macro-preview" tabIndex={0} aria-label={t('Macro steps', 'Makroschritte')}>
      {item.steps.map((s, i) => (
        <li key={i}>
          <span>{i + 1}</span>
          <small>{s.delayMs ? s.delayMs + ' ms' : '—'}</small>
          <code dir="ltr">
            {s.text}
            {s.waitFor && (
              <span className="macro-check">
                {t('Then wait for ', 'Dann warten auf ')}
                <bdi>{s.waitFor}</bdi> · 30 s
              </span>
            )}
          </code>
          {s.enter && (
            <strong>
              <CornerDownLeft size={14} />
              Enter
            </strong>
          )}
        </li>
      ))}
    </ol>
  )
}

export function MacroEditor({
  initial,
  previous,
  saved,
  close,
  recorded = false,
  snippets = [],
  templates = [],
}: {
  initial: Macro
  previous?: Macro
  snippets?: Snippet[]
  templates?: Macro[]
  recorded?: boolean
  saved: (items: Macro[]) => void
  close: () => void
}) {
  const [item, setItem] = useState(initial)
  const [discard, confirmDiscard] = useState(false)
  const { run, error, busy, setError } = useTask()
  const modified =
    recorded || (!previous && !!initial.name) || JSON.stringify(initial) !== JSON.stringify(item)
  const issue = validation(item)
  const exit = () => {
    if (busy) return
    if (discard) confirmDiscard(false)
    else if (modified) confirmDiscard(true)
    else close()
  }
  const change = (steps: Step[]) => {
    setError('')
    setItem({ ...item, steps })
  }
  const patch = (index: number, p: Partial<Step>) =>
    change(item.steps.map((step, i) => (index === i ? { ...step, ...p } : step)))
  function move(i: number, delta: number) {
    const updated = [...item.steps]
    updated.splice(i + delta, 0, ...updated.splice(i, 1))
    change(updated)
  }
  const list = useRef<HTMLDivElement>(null)
  const choices = snippets.filter(
    (s) =>
      !!s.content && !validation({ name: 'Snippet', steps: [{ text: s.content, enter: false, delayMs: 0 }] }),
  )
  const sources = templates.filter((source) => source.id !== item.id)
  function add(incoming?: Step[]) {
    const first = item.steps[0]
    const blank =
      incoming &&
      !previous &&
      !recorded &&
      !initial.name &&
      item.steps.length === 1 &&
      !first.text &&
      !first.delayMs &&
      first.enter &&
      first.waitFor === undefined
    const existing = blank ? [] : item.steps
    // Copy the steps into the draft. Editing or deleting the source cannot change them later.
    const steps = [...existing, ...(incoming ? incoming.map((s) => ({ ...s })) : [fresh()])]
    if (incoming) {
      const problem = validation({ name: 'Draft', steps })
      if (problem) return setError(problem)
    }
    change(steps)
    requestAnimationFrame(() =>
      list.current?.querySelectorAll<HTMLInputElement>('.macro-text')[existing.length]?.focus(),
    )
  }
  return (
    <Modal
      wide
      title={
        recorded
          ? t('Review recording', 'Aufnahme prüfen')
          : previous
            ? t('Edit macro', 'Makro bearbeiten')
            : t('New macro', 'Neues Makro')
      }
      close={exit}
    >
      <div className="stack macro-editor" data-macro-draft={modified || undefined}>
        {discard ? (
          <>
            <p>{t('Discard your unsaved macro changes?', 'Ungespeicherte Änderungen am Makro verwerfen?')}</p>
            <div className="bottom">
              <button className="btn" autoFocus onClick={() => confirmDiscard(false)}>
                {t('Keep editing', 'Weiter bearbeiten')}
              </button>
              <button className="btn redbtn" onClick={close}>
                {t('Discard', 'Verwerfen')}
              </button>
            </div>
          </>
        ) : (
          <>
            <label>
              {t('Macro name', 'Makroname')}
              <input
                data-focus=""
                value={item.name}
                maxLength={80}
                placeholder={t('e.g. Check workspace', 'z. B. Arbeitsordner prüfen')}
                autoComplete="off"
                onChange={(e) => setItem({ ...item, name: e.target.value })}
              />
            </label>
            <small>
              {t(
                'Use %name% to ask for a value before playback.',
                'Mit %name% vor dem Abspielen einen Wert abfragen.',
              )}
            </small>
            <div ref={list} className="macro-steps">
              <div className="macro-step captions">
                <span>#</span>
                <span>{t('Wait (ms)', 'Pause (ms)')}</span>
                <span>{t('Text to send', 'Zu sendender Text')}</span>
                <span>Enter</span>
              </div>
              {item.steps.map((s, i) => (
                <div key={i} className="macro-step">
                  <small>{i + 1}</small>
                  <input
                    type="number"
                    aria-label={t('Wait before step ', 'Pause vor Schritt ') + (i + 1)}
                    min={0}
                    max={60000}
                    value={Number.isNaN(s.delayMs) ? '' : s.delayMs}
                    onChange={(e) => patch(i, { delayMs: e.target.valueAsNumber })}
                  />
                  <input
                    className="macro-text"
                    aria-label={t('Step ', 'Schritt ') + (i + 1)}
                    spellCheck={false}
                    autoCapitalize="off"
                    autoCorrect="off"
                    autoComplete="off"
                    value={s.text}
                    onPaste={(e) => {
                      if (/[\r\n]/.test(e.clipboardData.getData('text/plain'))) {
                        e.preventDefault()
                        e.currentTarget.setCustomValidity(
                          t('Paste one line per step.', 'Füge pro Schritt nur eine Zeile ein.'),
                        )
                        e.currentTarget.reportValidity()
                      }
                    }}
                    onChange={(e) => {
                      e.target.setCustomValidity('')
                      patch(i, { text: e.target.value })
                    }}
                  />
                  <input
                    type="checkbox"
                    aria-label={'Enter ' + (i + 1)}
                    checked={s.enter}
                    onChange={(e) => patch(i, { enter: e.target.checked })}
                  />
                  <div>
                    <IconBtn
                      title={
                        s.waitFor === undefined
                          ? t('Wait for output', 'Auf Ausgabe warten')
                          : t('Remove output check', 'Ausgabeprüfung entfernen')
                      }
                      className={s.waitFor !== undefined ? 'lit' : ''}
                      onClick={() => patch(i, { waitFor: s.waitFor === undefined ? '' : undefined })}
                    >
                      <Timer />
                    </IconBtn>
                    <IconBtn title={t('Move up', 'Nach oben')} disabled={!i} onClick={() => move(i, -1)}>
                      <ArrowUp />
                    </IconBtn>
                    <IconBtn
                      title={t('Move down', 'Nach unten')}
                      disabled={i === item.steps.length - 1}
                      onClick={() => move(i, 1)}
                    >
                      <ArrowDown />
                    </IconBtn>
                    <IconBtn
                      title={t('Remove step', 'Schritt entfernen')}
                      disabled={item.steps.length === 1}
                      onClick={() => change(item.steps.filter((_, j) => i !== j))}
                    >
                      <Trash2 />
                    </IconBtn>
                  </div>
                  {s.waitFor !== undefined && (
                    <label className="macro-match">
                      {t('Wait for output', 'Auf Ausgabe warten')}
                      <input
                        value={s.waitFor}
                        autoComplete="off"
                        spellCheck={false}
                        onChange={(e) => patch(i, { waitFor: e.target.value })}
                        maxLength={128}
                      />
                      <small>30 s</small>
                    </label>
                  )}
                </div>
              ))}
            </div>
            <div className="macro-tools macro-insert">
              <div className="macro-add">
                <button className="textbutton" onClick={() => add()} disabled={item.steps.length >= maxSteps}>
                  <Plus />
                  {t('Add step', 'Schritt hinzufügen')}
                </button>
                <small>{brief(item)}</small>
              </div>
              {!!choices.length && (
                <select
                  className="snippet-choice"
                  value=""
                  aria-label={t('Insert snippet', 'Snippet einfügen')}
                  disabled={item.steps.length >= maxSteps}
                  onChange={(e) => {
                    const snippet = choices.find((s) => s.id === e.target.value)
                    if (snippet) add([{ ...fresh(), text: snippet.content, enter: false }])
                  }}
                >
                  <option value="">{t('Insert snippet', 'Snippet einfügen')}</option>
                  {choices.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.folder ? s.folder + ' / ' : ''}
                      {s.name}
                    </option>
                  ))}
                </select>
              )}
              {!!sources.length && (
                <select
                  className="snippet-choice"
                  value=""
                  aria-label={t('Insert macro steps', 'Makroschritte einfügen')}
                  disabled={item.steps.length >= maxSteps}
                  onChange={(e) => {
                    const source = sources.find((m) => m.id === e.target.value)
                    if (source) add(source.steps)
                  }}
                >
                  <option value="">{t('Insert macro steps', 'Makroschritte einfügen')}</option>
                  {sources.map((source) => (
                    <option key={source.id} value={source.id}>
                      {source.name} · {brief(source)}
                    </option>
                  ))}
                </select>
              )}
            </div>
            <p>{storeWarning()}</p>
            <Notice>{error || (item.name && issue)}</Notice>
            <div className="bottom">
              <button className="btn" onClick={exit} disabled={busy}>
                {t('Cancel', 'Abbrechen')}
              </button>
              <button
                className="btn primary"
                disabled={!!issue || busy}
                onClick={() => run(async () => saved(await commit([item], previous)))}
              >
                <Check />
                {t('Save macro', 'Makro speichern')}
              </button>
            </div>
          </>
        )}
      </div>
    </Modal>
  )
}

function ImportRow({ item }: { item: Definition }) {
  const [expanded, expand] = useState(false)
  return (
    <details onToggle={(e) => expand(e.currentTarget.open)}>
      <summary>
        {item.name} <small>{brief(item)}</small>
      </summary>
      {expanded && <Preview item={item} />}
    </details>
  )
}

type ImportData = { filename: string; rows: Candidate[] }
function ImportPreview({
  data,
  items,
  close,
  saved,
}: {
  data: ImportData
  items: Macro[]
  close: () => void
  saved: (items: Macro[]) => void
}) {
  const [checked, setChecked] = useState<number[]>([])
  const { busy, run, error } = useTask()
  // Display the exact names the user will save, including collision suffixes.
  const taken = new Set(items.map((i) => i.name.toLowerCase()))
  const entries = data.rows.map((r) => {
    if (!r.value) return r
    const name = uniqueName(r.value.name, taken)
    taken.add(name.toLowerCase())
    return { ...r, name, value: { ...r.value, name } }
  })
  const good = entries.flatMap((r, i) => (r.value ? [i] : []))
  return (
    <Modal
      wide
      title={t('Review macro import', 'Makroimport prüfen')}
      close={() => {
        if (!busy) close()
      }}
    >
      <div className="stack">
        <strong className="truncate">{data.filename}</strong>
        <p>
          {t(
            'Expand each entry to inspect its steps. Importing never runs a macro. Conflicting names receive a number.',
            'Öffne die Einträge, um die Schritte zu prüfen. Der Import führt nichts aus. Doppelte Namen erhalten eine Nummer.',
          )}
        </p>
        <label className="check">
          <input
            type="checkbox"
            disabled={!good.length}
            checked={!!good.length && checked.length === good.length}
            onChange={(e) => setChecked(e.target.checked ? good : [])}
          />
          {t('Select supported macros', 'Unterstützte Makros auswählen')} ({good.length}/{entries.length})
        </label>
        <div className="macro-import-list">
          {entries.map((r, i) => (
            <div className="macro-choice" key={i}>
              <input
                type="checkbox"
                aria-label={r.name}
                disabled={!r.value}
                checked={checked.includes(i)}
                onChange={(e) =>
                  setChecked(e.target.checked ? [...checked, i] : checked.filter((row) => row !== i))
                }
              />
              {r.value ? (
                <ImportRow item={r.value} />
              ) : (
                <div>
                  {r.name}
                  <small>{r.problem}</small>
                </div>
              )}
            </div>
          ))}
        </div>
        <small>{storeWarning()}</small>
        <Notice>
          {error ||
            (items.length + checked.length > 256
              ? t('The library holds up to 256 macros.', 'Die Bibliothek fasst bis zu 256 Makros.')
              : '')}
        </Notice>
        <div className="bottom">
          <button className="btn" disabled={busy} onClick={close}>
            {t('Cancel', 'Abbrechen')}
          </button>
          <button
            className="btn primary"
            disabled={!checked.length || busy || items.length + checked.length > 256}
            onClick={() =>
              run(async () => {
                const selected = entries.flatMap((r, i) =>
                  checked.includes(i) && r.value ? [{ ...r.value, id: crypto.randomUUID() }] : [],
                )
                saved(await commit(selected))
              })
            }
          >
            {t('Import selected', 'Auswahl importieren')} ({checked.length})
          </button>
        </div>
      </div>
    </Modal>
  )
}

type Props = {
  snippets: Snippet[]
  tabs: Connection[]
  visible: string[]
  active: string
  start: (op: Operation) => void
  notify: (s: string) => void
}

type RunRequest = { item: Macro; target?: Target }
const groupAction = () => t('Run on multiple terminals', 'Auf mehreren Terminals starten')
const terminalCount = (count: number) => count + t(' terminals', ' Terminals')

function MacroRun({
  request,
  tabs,
  visible,
  start,
  close,
}: Pick<Props, 'tabs' | 'visible' | 'start'> & { request: RunRequest; close: () => void }) {
  const [targets, select] = useState<Target[]>(request.target ? [request.target] : [])
  const [picking, pick] = useState(!request.target)
  const [manual, manualMode] = useState(true)
  const [resolved, resolve] = useState<Macro>()
  const item = resolved ?? request.item
  const lines = item.steps.map((step) => step.text)
  const needsValues = !resolved && parameterNames(lines).length > 0
  const ready =
    targetsReady(targets, tabs) && targets.length <= 8 && (!!request.target || targets.length >= 2)

  if (picking)
    return (
      <Modal key="targets" wide title={groupAction()} close={close}>
        <div className="stack">
          <strong>
            <bdi>{item.name}</bdi>
          </strong>
          <TargetPicker tabs={tabs} visible={visible} selected={targets} onChange={select} limit={8} />
          <div className="bottom">
            <button className="btn" onClick={close}>
              {t('Cancel', 'Abbrechen')}
            </button>
            {targets.length < 2 && (
              <small>{t('Choose at least 2 terminals', 'Wähle mindestens 2 Terminals')}</small>
            )}
            <button className="btn primary" disabled={!ready} onClick={() => pick(false)}>
              {needsValues ? t('Fill parameters', 'Parameter ausfüllen') : t('Review macro', 'Makro prüfen')}
            </button>
          </div>
        </div>
      </Modal>
    )

  if (needsValues)
    return (
      <Parameters
        lines={lines}
        target={request.target?.label ?? item.name + ' · ' + terminalCount(targets.length)}
        ready={ready}
        close={close}
        check={(values) => validation(bind(item, values))}
        apply={(values) => resolve(bind(item, values))}
      />
    )

  return (
    <Modal key="review" wide title={t('Review macro', 'Makro prüfen')} close={close}>
      <div className="stack macro-review">
        <div>
          <div className="macro-tools">
            <strong>
              <bdi>{item.name}</bdi> →{' '}
              {request.target ? <bdi>{request.target.label}</bdi> : terminalCount(targets.length)}
            </strong>
            {!request.target && (
              <button
                className="textbutton"
                onClick={() => {
                  manualMode(true)
                  pick(true)
                }}
              >
                {t('Change terminals', 'Terminals ändern')}
              </button>
            )}
          </div>
          {!request.target && (
            <ul className="macro-targets" tabIndex={0} aria-label={t('Target terminals', 'Zielterminals')}>
              {targets.map((target) => (
                <li key={target.tab}>
                  <bdi>{target.label}</bdi>
                  {!targetsReady([target], tabs) && (
                    <span className="danger"> · {t('Connection changed', 'Verbindung geändert')}</span>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>
        <Preview item={item} />
        {item.steps.some((s) => s.waitFor) && (
          <p>
            {t(
              'Playback stops if any terminal fails to return the exact text within 30 seconds. Command echoes count.',
              'Fehlt der genaue Text nach 30 Sekunden auf einem Terminal, stoppt die Wiedergabe. Auch Befehlsechos zählen.',
            )}
          </p>
        )}
        <label className="check">
          <input type="checkbox" checked={manual} onChange={(e) => manualMode(e.target.checked)} />
          <MousePointerClick size={16} />
          {t('Confirm each step', 'Jeden Schritt bestätigen')}
        </label>
        <p>
          {manual
            ? t(
                'Send one step at a time. Delays are skipped.',
                'Sende jeden Schritt einzeln. Pausen werden übersprungen.',
              )
            : t(
                'Timed playback does not wait for a shell prompt. Commands may execute immediately.',
                'Zeitgesteuerte Wiedergabe wartet nicht auf die Shell. Befehle können sofort ausgeführt werden.',
              )}
        </p>
        {!ready && (
          <Notice>
            {t(
              'The connection changed. Select the terminal again.',
              'Die Verbindung hat sich geändert. Wähle das Terminal erneut.',
            )}
          </Notice>
        )}
        <div className="bottom">
          <button className="btn" onClick={close}>
            {t('Cancel', 'Abbrechen')}
          </button>
          <button
            className={'btn ' + (manual ? 'primary' : 'redbtn')}
            disabled={!ready}
            onClick={(event) => {
              // A second click on “Review macro” can land here when the dialog changes size.
              if (ready && event.detail <= 1) start({ target: targets[0], play: { item, manual, targets } })
            }}
          >
            {manual ? <MousePointerClick /> : <Play />}
            {manual
              ? t('Start step by step', 'Schrittweise starten')
              : t('Run timed macro', 'Zeitgesteuert starten')}
          </button>
        </div>
      </div>
    </Modal>
  )
}

export default function Macros({ tabs, visible, active, start, notify, snippets }: Props) {
  const [items, setItems] = useState<Macro[]>([])
  const [editing, setEditing] = useState<{ item: Macro; previous?: Macro }>()
  const [remove, setRemove] = useState<Macro>()
  const [request, prepare] = useState<RunRequest>()
  const [upload, setUpload] = useState<ImportData>()
  const [query, search] = useState('')
  const [drag, dragging] = useState(false)
  const destination = (id: string) => {
    const tab = tabs.find((t) => t.id === id)
    return tab && targetOf(tab)
  }
  const [chosen, choose] = useState(() => destination(active))
  const target = chosen && targetsReady([chosen], tabs) ? chosen : undefined
  const { busy, run, error, setError } = useTask()
  const file = useRef<HTMLInputElement>(null)
  const load = () => run(async () => setItems((await invoke<Macro[]>('macro_list')) ?? []))
  useEffect(() => {
    void load()
  }, [])
  const filtered = items.filter((i) => i.name.toLowerCase().includes(query.trim().toLowerCase()))
  function saved(next: Macro[]) {
    setEditing(undefined)
    setUpload(undefined)
    setRemove(undefined)
    setError('')
    setItems(next)
    notify(t('Macro library updated.', 'Makrobibliothek aktualisiert.'))
  }
  function read(files: File[]) {
    if (!files.length) return
    run(async () => {
      const f = files[0]
      if (files.length !== 1 || f.size > maxBytes)
        throw uiError('Choose one macro file up to 24 MiB.', 'Wähle eine Makrodatei bis 24 MiB.')
      if (!/\.(json|ini|mxtmacros)$/i.test(f.name))
        throw uiError(
          'Choose a .json, .mxtmacros or .ini file.',
          'Wähle eine .json-, .mxtmacros- oder .ini-Datei.',
        )
      if (!/\.json$/i.test(f.name) && f.size > 4 * 1024 * 1024)
        throw uiError(
          'MobaXterm files must be at most 4 MiB.',
          'MobaXterm-Dateien dürfen maximal 4 MiB groß sein.',
        )
      const rows = parseFile(f.name, new Uint8Array(await f.arrayBuffer()))
      setUpload({ filename: f.name, rows })
    })
  }
  function download(entries: Macro[]) {
    run(async () => {
      if (await invoke<boolean>('macro_export', { items: entries }))
        notify(t('Macros exported.', 'Makros exportiert.'))
    })
  }
  return (
    <div
      className={'page macro-library' + (drag ? ' dropping' : '')}
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes('Files')) {
          e.preventDefault()
          dragging(true)
        }
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) dragging(false)
      }}
      onDrop={(e) => {
        e.preventDefault()
        dragging(false)
        if (!document.querySelector('dialog[open]')) read(Array.from(e.dataTransfer.files))
      }}
    >
      <PageHead title={t('Macros', 'Makros')}>
        {busy && <Busy />}
        <input
          hidden
          type="file"
          ref={file}
          accept=".json,.mxtmacros,.ini"
          onChange={(e) => {
            read(Array.from(e.target.files || []))
            e.target.value = ''
          }}
        />
        <button className="btn" disabled={busy} onClick={() => file.current?.click()}>
          <FileUp />
          {t('Import macros', 'Makros importieren')}
        </button>
        <button className="btn primary" disabled={busy} onClick={() => setEditing({ item: emptyMacro() })}>
          <Plus />
          {t('New macro', 'Neues Makro')}
        </button>
      </PageHead>
      <div className="macro-tools macro-destination">
        <label>
          {t('Terminal', 'Terminal')}
          <select
            aria-label={t('Target terminal', 'Zielterminal')}
            value={target?.tab ?? ''}
            onChange={(e) => choose(destination(e.target.value))}
          >
            <option value="">
              {chosen && !target
                ? t('Connection changed. Choose again.', 'Verbindung geändert. Bitte neu auswählen.')
                : tabs.length
                  ? t('Choose a terminal', 'Terminal auswählen')
                  : t('Open a terminal to record or run', 'Öffne zum Aufnehmen oder Ausführen ein Terminal')}
            </option>
            {tabs.map((c) => (
              <option key={c.id} value={c.id}>
                {labelFor(c)}
              </option>
            ))}
          </select>
        </label>
        <button className="btn" onClick={() => target && start({ target })} disabled={!target}>
          <Video />
          {t('Record macro', 'Makro aufnehmen')}
        </button>
      </div>
      <div className="macro-tools macro-search">
        <Search size={16} />
        <input
          type="search"
          aria-label={t('Find macros', 'Makros suchen')}
          placeholder={t('Find macros', 'Makros suchen')}
          value={query}
          onChange={(e) => search(e.target.value)}
        />
        <div className="grow" />
        <IconBtn title={t('Reload macros', 'Makros neu laden')} onClick={load} disabled={busy}>
          <FolderOpen />
        </IconBtn>
        <button className="textbutton" onClick={() => download(items)} disabled={busy || !items.length}>
          <Download />
          {t('Export all', 'Alle exportieren')}
        </button>
      </div>
      {!remove && <Notice>{error}</Notice>}
      <div className="macro-list">
        {filtered.map((item) => (
          <div className="macro-entry" key={item.id}>
            <button
              onClick={() => setEditing({ item, previous: item })}
              className="macro-title"
              title={item.name}
            >
              <ChevronRight size={15} />
              <span className="truncate">{item.name}</span>
              <small>{brief(item)}</small>
            </button>
            <IconBtn
              title={t('Edit macro', 'Makro bearbeiten')}
              onClick={() => setEditing({ item, previous: item })}
            >
              <Pencil />
            </IconBtn>
            <IconBtn
              title={t('Duplicate macro', 'Makro duplizieren')}
              disabled={busy || items.length >= 256}
              onClick={() => {
                const name = uniqueName(item.name, new Set(items.map((i) => i.name.toLowerCase())))
                setEditing({ item: { ...item, id: crypto.randomUUID(), name } })
              }}
            >
              <Copy />
            </IconBtn>
            <IconBtn
              disabled={busy}
              title={t('Export macro', 'Makro exportieren')}
              onClick={() => download([item])}
            >
              <Download />
            </IconBtn>
            <IconBtn
              title={t('Delete macro', 'Makro löschen')}
              onClick={() => {
                setError('')
                setRemove(item)
              }}
            >
              <Trash2 />
            </IconBtn>
            <button
              className="btn"
              disabled={tabs.length < 2}
              title={
                tabs.length < 2 ? t('Open at least 2 terminals', 'Öffne mindestens 2 Terminals') : undefined
              }
              onClick={() => prepare({ item })}
            >
              <PanelsTopLeft />
              {groupAction()}
            </button>
            <button className="btn" disabled={!target} onClick={() => target && prepare({ item, target })}>
              <Play />
              {t('Run', 'Starten')}
            </button>
          </div>
        ))}
        {!filtered.length && !!query && <p>{t('No matching macros.', 'Keine passenden Makros.')}</p>}
      </div>
      <button className="macro-drop" onClick={() => file.current?.click()} disabled={busy}>
        <FileUp size={22} />
        <span>
          {t('Drop a macro file here or browse', 'Makrodatei hier ablegen oder auswählen')}
          <small>Alpine Ty JSON · MobaXterm .mxtmacros · .ini [Macros]</small>
        </span>
      </button>
      <small>{storeWarning()}</small>
      {editing && (
        <MacroEditor
          snippets={snippets}
          templates={items}
          initial={editing.item}
          previous={editing.previous}
          close={() => setEditing(undefined)}
          saved={saved}
        />
      )}
      {upload && (
        <ImportPreview data={upload} items={items} close={() => setUpload(undefined)} saved={saved} />
      )}
      {remove && (
        <Modal
          title={t('Delete macro?', 'Makro löschen?')}
          close={() => {
            if (!busy) setRemove(undefined)
          }}
        >
          <div className="stack">
            <strong>{remove.name}</strong>
            <Notice>{error}</Notice>
            <div className="bottom">
              <button className="btn" onClick={() => setRemove(undefined)} disabled={busy}>
                {t('Cancel', 'Abbrechen')}
              </button>
              <button
                className="btn redbtn"
                disabled={busy}
                onClick={() => run(async () => saved(await commit([], remove)))}
              >
                {t('Delete', 'Löschen')}
              </button>
            </div>
          </div>
        </Modal>
      )}
      {request && (
        <MacroRun
          request={request}
          tabs={tabs}
          visible={visible}
          start={start}
          close={() => prepare(undefined)}
        />
      )}
    </div>
  )
}
