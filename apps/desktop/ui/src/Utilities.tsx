import { TerminalColors } from './ColorEditor'
import { terminalTheme } from './themes'
import { MarkPicker } from './Marks'
import { PastePreview } from './PasteReview'
import { HighlightSettings, defaultHighlights } from './Highlights'
import { useEffect, useState } from 'react'
import { t } from './i18n'
import { commands, shortcuts, keyLabel } from './shortcuts'
import { address, tabTitle } from './profiles'
import {
  Braces,
  Check,
  ClipboardPaste,
  Copy,
  Keyboard,
  Pencil,
  Plus,
  Search,
  Trash2,
  type LucideIcon,
} from 'lucide-react'
import { Modal, PageHead, IconBtn, Empty, mac, Notice, useTask } from './common'
import { LanguagePicker, ThemePicker } from './ThemePicker'
import * as api from './api'

export function Snippets({
  notify,
  paste,
  refresh,
  snippets,
}: {
  notify: (s: string) => void
  paste?: (s: string) => void
  refresh: () => Promise<void>
  snippets: api.Snippet[]
}) {
  const [draft, set] = useState<api.Snippet>(),
    [deleting, remove] = useState<api.Snippet>(),
    [q, query] = useState('')
  const task = useTask()
  const items = snippets.filter((s) =>
    (s.name + ' ' + s.content + ' ' + (s.folder || '')).toLowerCase().includes(q.toLowerCase()),
  )
  const create = () => {
    set({ id: crypto.randomUUID(), name: '', content: '' })
    task.setError('')
  }
  return (
    <div className="page">
      <PageHead
        title="Snippets"
        description={t(
          'Reusable text for your terminals. Snippets are stored locally in plain text.',
          'Textbausteine für deine Terminals. Inhalte werden lokal im Klartext gespeichert.',
        )}
      >
        <button className="btn primary" onClick={create}>
          <Plus />
          {t('New snippet', 'Neues Snippet')}
        </button>
      </PageHead>
      {snippets.length > 0 && (
        <div className="filterbar">
          <div className="searchfield">
            <Search />
            <input
              aria-label={t('Search snippets', 'Snippets durchsuchen')}
              placeholder={t('Search snippets', 'Snippets durchsuchen')}
              value={q}
              onChange={(e) => query(e.target.value)}
            />
          </div>
        </div>
      )}
      {items.length ? (
        <div className="list">
          {items.map((s) => (
            <div key={s.id} className="row">
              <Braces className="purple" size={20} />
              <div className="grow">
                <strong>{s.name}</strong> {s.folder && <small>{s.folder}</small>}
                <code className="truncate">{s.content}</code>
              </div>
              {paste && (
                <IconBtn
                  title={t('Paste into active terminal', 'In aktives Terminal einfügen')}
                  onClick={() => paste(s.content)}
                >
                  <ClipboardPaste />
                </IconBtn>
              )}
              <IconBtn
                title={t('Copy', 'Kopieren')}
                onClick={() =>
                  navigator.clipboard.writeText(s.content).then(
                    () => notify(t('Copied.', 'Kopiert.')),
                    () => notify(t('Could not copy to the clipboard.', 'Kopieren nicht möglich.')),
                  )
                }
              >
                <Copy />
              </IconBtn>
              <IconBtn
                title={t('Edit', 'Bearbeiten')}
                onClick={() => {
                  task.setError('')
                  set(s)
                }}
              >
                <Pencil />
              </IconBtn>
              <IconBtn
                title={t('Delete', 'Löschen')}
                onClick={() => {
                  task.setError('')
                  remove(s)
                }}
              >
                <Trash2 />
              </IconBtn>
            </div>
          ))}
        </div>
      ) : (
        <Empty
          icon={Braces}
          title={q ? t('No matches', 'Keine Treffer') : t('No snippets yet', 'Noch keine Snippets')}
        >
          {!q && (
            <button className="btn" onClick={create}>
              {t('Create snippet', 'Snippet erstellen')}
            </button>
          )}
        </Empty>
      )}
      {draft && (
        <Modal title="Snippet" close={() => set(undefined)}>
          <form
            className="stack"
            onSubmit={(e) => {
              e.preventDefault()
              task.run(async () => {
                await api.snippetSave(draft)
                await refresh()
                set(undefined)
              })
            }}
          >
            <label>
              Name
              <input
                required
                autoFocus
                value={draft.name}
                onChange={(e) => set({ ...draft, name: e.target.value })}
              />
            </label>
            <label>
              {t('Folder', 'Ordner')}
              <input
                maxLength={160}
                value={draft.folder || ''}
                onChange={(e) => set({ ...draft, folder: e.target.value || undefined })}
              />
            </label>
            <label>
              {t('Content', 'Inhalt')}
              <textarea
                rows={6}
                required
                value={draft.content}
                onChange={(e) => set({ ...draft, content: e.target.value })}
                spellCheck={false}
              />
            </label>
            <small>
              {t(
                'Use %name% to ask for a value before pasting.',
                'Mit %name% vor dem Einfügen einen Wert abfragen.',
              )}
            </small>
            <Notice>{task.error}</Notice>
            <button disabled={task.busy || !draft.name.trim()} className="btn primary">
              {t('Save', 'Speichern')}
            </button>
          </form>
        </Modal>
      )}
      {deleting && (
        <Modal title={t('Delete snippet?', 'Snippet löschen?')} close={() => remove(undefined)}>
          <div className="stack">
            <p>
              {t(
                'This will permanently delete “' + deleting.name + '”.',
                '„' + deleting.name + '“ wird dauerhaft gelöscht.',
              )}
            </p>
            <Notice>{task.error}</Notice>
            <button
              className="btn redbtn"
              onClick={() =>
                task.run(async () => {
                  await api.snippetDelete(deleting.id)
                  await refresh()
                  remove(undefined)
                })
              }
            >
              {t('Delete', 'Löschen')}
            </button>
          </div>
        </Modal>
      )}
    </div>
  )
}

export const defaults: api.Preferences = {
  theme: 'auto',
  highlights: defaultHighlights,
  fontSize: 14,
  cursor: 'block',
  font: 'JetBrains Mono',
  scrollback: 10000,
  sftp: true,
  history: true,
  autoLock: 15,
}
export function Settings({
  systemLight,
  prefs,
  set,
  shortcuts,
}: {
  systemLight: boolean
  prefs: api.Preferences
  set: (p: api.Preferences) => void
  shortcuts: () => void
}) {
  const patch = (obj: Partial<api.Preferences>) => set({ ...prefs, ...obj })
  return (
    <div className="page settings">
      <PageHead title={t('Settings', 'Einstellungen')}>
        <button className="btn" onClick={shortcuts}>
          <Keyboard />
          {t('Keyboard shortcuts', 'Tastenkürzel')}
        </button>
      </PageHead>
      <LanguagePicker />
      <ThemePicker value={prefs.theme} change={(theme) => patch({ theme })} systemLight={systemLight} />
      <MarkPicker value={prefs.mark} change={(mark) => patch({ mark })} />
      <h2>Terminal</h2>
      <section className="list">
        <TerminalColors
          base={terminalTheme(prefs.theme, systemLight)}
          value={prefs.terminalColors}
          change={(terminalColors) => patch({ terminalColors })}
        />
        <div className="row">
          <span>{t('Terminal font', 'Terminalschrift')}</span>
          <select
            aria-label={t('Terminal font', 'Terminalschrift')}
            value={prefs.font}
            onChange={(e) => patch({ font: e.target.value })}
          >
            {['JetBrains Mono', 'Menlo', 'Monaco', 'Consolas', 'Courier New'].map((f) => (
              <option key={f}>{f}</option>
            ))}
          </select>
        </div>
        <div className="row">
          <span>{t('Font size', 'Schriftgröße')}</span>
          <div className="actions">
            <input
              aria-label={t('Font size', 'Schriftgröße')}
              type="range"
              value={prefs.fontSize}
              min={10}
              max={26}
              onChange={(e) => patch({ fontSize: +e.target.value })}
            />
            {prefs.fontSize} px
          </div>
        </div>
        <div className="row">
          <span>{t('Line spacing', 'Zeilenabstand')}</span>
          <div className="actions">
            <input
              type="range"
              aria-label={t('Line spacing', 'Zeilenabstand')}
              min={100}
              max={180}
              step={2}
              value={Math.round((prefs.lineHeight ?? 1.22) * 100)}
              onChange={(e) => patch({ lineHeight: Number(e.currentTarget.value) / 100 })}
            />
            {Math.round((prefs.lineHeight ?? 1.22) * 100)}%
          </div>
        </div>
        <div className="row">
          <span>Cursor</span>
          <select
            aria-label="Cursor"
            value={prefs.cursor}
            onChange={(e) => patch({ cursor: e.target.value as api.Preferences['cursor'] })}
          >
            <option value="block">Block</option>
            <option value="bar">{t('Bar', 'Linie')}</option>
            <option value="underline">{t('Underline', 'Unterstrich')}</option>
          </select>
        </div>
        <div className="row">
          <span>Scrollback</span>
          <select
            aria-label="Scrollback"
            value={prefs.scrollback}
            onChange={(e) => patch({ scrollback: +e.target.value })}
          >
            {[1000, 5000, 10000, 50000, 100000].map((v) => (
              <option key={v} value={v}>
                {v} {t('lines', 'Zeilen')}
              </option>
            ))}
          </select>
        </div>
      </section>
      <HighlightSettings value={prefs.highlights} change={(highlights) => patch({ highlights })} />
      <h2>{t('Sessions and security', 'Sitzungen und Sicherheit')}</h2>
      <section className="list">
        <label className="row">
          <span>
            {t(
              'Open the SFTP browser automatically for SSH sessions',
              'Bei SSH automatisch den SFTP-Browser öffnen',
            )}
          </span>
          <input type="checkbox" checked={prefs.sftp} onChange={(e) => patch({ sftp: e.target.checked })} />
        </label>
        <label className="row">
          <span>
            {t('Restore tabs and layout on startup', 'Tabs und Anordnung beim Start wiederherstellen')}
            <small>
              {t(
                'Saved profiles and local tabs reopen offline. Tab names are stored locally.',
                'Gespeicherte Profile und lokale Tabs öffnen offline. Tabnamen werden lokal gespeichert.',
              )}
            </small>
          </span>
          <input
            type="checkbox"
            checked={!!prefs.restore}
            onChange={(e) => patch({ restore: e.target.checked })}
          />
        </label>
        <label className="row">
          <span>
            {t('Save history locally', 'Verlauf lokal speichern')}
            <small>
              {t(
                'Turning this off clears your existing history.',
                'Beim Deaktivieren wird der bisherige Verlauf gelöscht.',
              )}
            </small>
          </span>
          <input
            type="checkbox"
            checked={prefs.history}
            onChange={(e) => patch({ history: e.target.checked })}
          />
        </label>
        <div className="row">
          <span>{t('Lock vault when idle', 'Tresor bei Inaktivität sperren')}</span>
          <select
            aria-label={t('Lock vault when idle', 'Tresor bei Inaktivität sperren')}
            value={prefs.autoLock}
            onChange={(e) => patch({ autoLock: +e.target.value })}
          >
            {[1, 5, 15, 30, 60].map((v) => (
              <option key={v} value={v}>
                {t('After ' + v + ' min', 'Nach ' + v + ' Min.')}
              </option>
            ))}
          </select>
        </div>
      </section>
      <button className="btn" onClick={() => set(defaults)}>
        {t('Restore defaults', 'Standardwerte wiederherstellen')}
      </button>
    </div>
  )
}
export function Shortcuts({ close, inShell }: { close: () => void; inShell: boolean }) {
  const [query, setQuery] = useState('')
  const [terminal, setTerminal] = useState(inShell)
  const groups = [
    ['app', t('Application', 'Anwendung')],
    ['workspace', t('Tabs and panes', 'Tabs und Bereiche')],
    ['terminal', t('Terminal', 'Terminal')],
  ] as const
  const normalize = (s: string) =>
    s
      .toLowerCase()
      .replace(/⌘|command/g, 'cmd')
      .replace(/⌃|control|strg/g, 'ctrl')
      .replace(/⇧|umschalt/g, 'shift')
      .replace(/−/g, '-')
      .replace(/\+(?=.)|\s/g, '')
  const q = normalize(query)
  const list = commands.filter((id) =>
    normalize(shortcuts[id].label() + ' ' + keyLabel(id, terminal)).includes(q),
  )
  return (
    <Modal title={t('Keyboard shortcuts', 'Tastenkürzel')} icon={Keyboard} close={close} wide>
      <div className="key-guide">
        <div className="searchfield">
          <Search />
          <input
            type="search"
            aria-label={t('Filter shortcuts', 'Tastenkürzel filtern')}
            placeholder={t('Search by action or shortcut', 'Nach Aktion oder Tastenkürzel suchen')}
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape' && !e.nativeEvent.isComposing && e.keyCode !== 229) {
                e.preventDefault()
                close()
              }
            }}
          />
        </div>
        {!mac && (
          <label className="check">
            <input type="checkbox" checked={terminal} onChange={(e) => setTerminal(e.target.checked)} />
            {t('Show shortcuts while typing in a terminal', 'Tastenkürzel für die Terminaleingabe anzeigen')}
          </label>
        )}
        <div className="key-scroll" tabIndex={0} key={query}>
          {groups.map(([group, label]) => {
            const items = list.filter((id) => shortcuts[id].group === group)
            return items.length ? (
              <section key={group}>
                <h3>{label}</h3>
                {items.map((id) => (
                  <div key={id} className="key-row">
                    <span>{shortcuts[id].label()}</span>
                    <kbd>{keyLabel(id, terminal)}</kbd>
                  </div>
                ))}
              </section>
            ) : null
          })}
          {!list.length && <p role="status">{t('No matches', 'Keine Treffer')}</p>}
        </div>
        <small>
          {mac
            ? t(
                'Use ⌘ for Command, ⇧ for Shift and ⌃ for Control. Remote desktops receive their own keystrokes.',
                '⌘ steht für Command, ⇧ für Umschalt und ⌃ für Control. Remote-Desktops erhalten ihre eigenen Tasteneingaben.',
              )
            : t(
                'In a shell, use Ctrl+Shift for app commands. Ctrl+Tab still switches tabs. Remote desktops receive their own keystrokes.',
                'Verwende in der Shell Strg+Umschalt für App-Befehle. Strg+Tab wechselt weiterhin die Tabs. Remote-Desktops erhalten eigene Tasteneingaben.',
              )}
        </small>
      </div>
    </Modal>
  )
}
type Choice = { name: string; hint?: string; icon: LucideIcon; action: () => void }
export function Palette({ choices, close }: { choices: Choice[]; close: () => void }) {
  const [q, set] = useState(''),
    [index, select] = useState(0)
  const results = choices
    .filter((o) => (o.name + ' ' + (o.hint || '')).toLowerCase().includes(q.trim().toLowerCase()))
    .slice(0, 60)
  const choose = (o: Choice) => {
    close()
    o.action()
  }
  useEffect(() => {
    document.querySelector('.choices .chosen')?.scrollIntoView({ block: 'nearest' })
  }, [index])
  return (
    <Modal title={t('Sessions and commands', 'Sitzungen und Befehle')} icon={Search} close={close}>
      <div className="stack">
        <input
          type="text"
          role="combobox"
          aria-autocomplete="list"
          aria-controls="palette-results"
          aria-expanded={!!results.length}
          aria-activedescendant={results.length ? 'choice-' + Math.min(index, results.length - 1) : undefined}
          aria-label={t('Search sessions and commands', 'Sitzungen und Befehle suchen')}
          autoFocus
          placeholder={t('Search…', 'Suchen …')}
          value={q}
          onChange={(e) => {
            set(e.target.value)
            select(0)
          }}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing || e.keyCode === 229) return
            if (e.key === 'Escape') {
              e.preventDefault()
              close()
              return
            }
            if (!results.length) return
            if (e.key === 'Enter') {
              e.preventDefault()
              choose(results[index] || results[0])
            }
            if (['ArrowUp', 'ArrowDown'].includes(e.key)) {
              e.preventDefault()
              select((index + (e.key === 'ArrowDown' ? 1 : -1) + results.length) % results.length)
            }
          }}
        />
        <div className="choices" role="listbox" id="palette-results" aria-label={t('Results', 'Ergebnisse')}>
          {results.map(({ name, hint, icon: I }, i) => (
            <button
              type="button"
              role="option"
              id={'choice-' + i}
              aria-selected={i === index}
              tabIndex={-1}
              key={i}
              className={i === index ? 'chosen' : ''}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => choose(results[i])}
            >
              <I size={17} />
              <span className="truncate">{name}</span>
              {hint && /^(⌘|⌃|Ctrl\+)/.test(hint) ? (
                <kbd>{hint}</kbd>
              ) : (
                <small className="truncate">{hint}</small>
              )}
            </button>
          ))}
          {!results.length && <p>{t('No matches', 'Keine Treffer')}</p>}
        </div>
      </div>
    </Modal>
  )
}
export function Broadcast({
  tabs,
  done,
  send,
  close,
}: {
  tabs: api.Connection[]
  done: () => void
  send: (target: api.Connection, s: string) => Promise<void>
  close: () => void
}) {
  const [ids, set] = useState<string[]>([]),
    [data, type] = useState(''),
    [execute, setExecute] = useState(false)
  const [review, setReview] = useState<api.Connection[]>()
  const chosen = tabs.filter((tab) => ids.includes(tab.id))
  const changed = review?.some(
    (target) => !tabs.some((tab) => tab.id === target.id && tab.backendId === target.backendId),
  )
  const message = data + (execute ? '\r' : '')
  const { busy, error, run, setError } = useTask()
  return (
    <Modal
      title={t('Send to multiple terminals', 'An mehrere Terminals senden')}
      close={() => {
        if (!busy) close()
      }}
    >
      {review ? (
        <div className="stack">
          <strong>{t('Review destinations', 'Ziele überprüfen')}</strong>
          <ul className="broadcast-list">
            {review.map((tab) => (
              <li key={tab.id}>
                {tabTitle(tab)} · {address(tab.profile)}
              </li>
            ))}
          </ul>
          <PastePreview text={message} />
          <Notice>
            {changed && !busy
              ? t(
                  'A session changed. Select destinations again.',
                  'Eine Sitzung hat sich geändert. Ziele erneut auswählen.',
                )
              : error}
          </Notice>
          <div className="bottom">
            <button className="btn" autoFocus disabled={busy} onClick={() => setReview(undefined)}>
              {t('Back', 'Zurück')}
            </button>
            <button
              className={'btn ' + (execute ? 'redbtn' : 'primary')}
              disabled={busy || changed || !!error}
              onClick={() =>
                run(async () => {
                  for (const [index, target] of review.entries()) {
                    // Do not preselect a possibly delivered message for a second try.
                    set((old) => old.filter((id) => id !== target.id))
                    try {
                      await send(target, message)
                    } catch (e) {
                      setReview(undefined)
                      throw Error(
                        t(
                          'Sent to ' +
                            index +
                            ' of ' +
                            review.length +
                            '. Check ' +
                            tabTitle(target) +
                            ' before retrying. ',
                          'An ' +
                            index +
                            ' von ' +
                            review.length +
                            ' gesendet. Prüfe ' +
                            tabTitle(target) +
                            ' vor einem neuen Versuch. ',
                        ) + String(e),
                      )
                    }
                  }
                  done()
                  close()
                })
              }
            >
              {review.length === 1
                ? t('Send to 1 terminal', 'An 1 Terminal senden')
                : t('Send to ' + review.length + ' terminals', 'An ' + review.length + ' Terminals senden')}
            </button>
          </div>
        </div>
      ) : (
        <form
          className="stack"
          onSubmit={(e) => {
            e.preventDefault()
            if (chosen.length && data) {
              setError('')
              setReview(chosen)
            }
          }}
        >
          <p>
            {t(
              'Choose the terminals for this message. Each one receives the same text.',
              'Wähle die Ziele für diese einzelne Eingabe. Jedes Terminal erhält denselben Text.',
            )}
          </p>
          <div className="picklist">
            {tabs.map((t) => (
              <label className="check" key={t.id}>
                <input
                  type="checkbox"
                  checked={ids.includes(t.id)}
                  onChange={(e) => set(e.target.checked ? [...ids, t.id] : ids.filter((id) => id !== t.id))}
                />
                {tabTitle(t)}
                <small>{address(t.profile)}</small>
              </label>
            ))}
          </div>
          <label>
            Text
            <input required autoComplete="off" value={data} onChange={(e) => type(e.target.value)} />
          </label>
          <label className="check">
            <input type="checkbox" checked={execute} onChange={(e) => setExecute(e.target.checked)} />
            {t('Press Enter after sending', 'Mit Eingabetaste ausführen')}
          </label>
          <Notice>{error}</Notice>
          <button disabled={!chosen.length || busy} className="btn primary">
            <Check />
            {t('Review input', 'Eingabe prüfen')}
          </button>
        </form>
      )}
    </Modal>
  )
}
