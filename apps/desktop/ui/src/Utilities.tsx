import { useEffect, useState } from 'react'
import { t } from './i18n'
import { tabTitle } from './profiles'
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
import { Modal, PageHead, IconBtn, Empty, mod, Notice, useTask } from './common'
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
                <strong>{s.name}</strong>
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
              {t('Content', 'Inhalt')}
              <textarea
                rows={6}
                required
                value={draft.content}
                onChange={(e) => set({ ...draft, content: e.target.value })}
                spellCheck={false}
              />
            </label>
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
  theme: 'neon',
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
      <h2>Terminal</h2>
      <section className="list">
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
export function Shortcuts({ close }: { close: () => void }) {
  return (
    <Modal title={t('Keyboard shortcuts', 'Tastenkürzel')} icon={Keyboard} close={close}>
      <div className="shortcuts">
        {Object.entries({
          K: t('Command palette', 'Befehlspalette'),
          L: t('Quick connect', 'Schnellverbindung'),
          N: t('New session', 'Neue Sitzung'),
          T: t('Local terminal', 'Lokales Terminal'),
          B: t('Toggle sidebar', 'Seitenleiste umschalten'),
          F: t('Find in terminal', 'Im Terminal suchen'),
          D: t('Split terminal', 'Terminal teilen'),
          W: t('Close active tab', 'Aktiven Tab schließen'),
          ',': t('Settings', 'Einstellungen'),
          '1–9': t('Switch to tab', 'Zum Tab wechseln'),
          '+ / −': t('Increase or decrease font size', 'Schrift vergrößern oder verkleinern'),
        }).map(([k, v]) => (
          <div key={k}>
            <span>{v}</span>
            <kbd>
              {mod}
              {k}
            </kbd>
          </div>
        ))}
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
          role="searchbox"
          aria-label={t('Search sessions and commands', 'Sitzungen und Befehle suchen')}
          autoFocus
          placeholder={t('Search…', 'Suchen …')}
          value={q}
          onChange={(e) => {
            set(e.target.value)
            select(0)
          }}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              e.preventDefault()
              close()
              return
            }
            if (!results.length) return
            if (e.key === 'Enter') choose(results[index] || results[0])
            if (['ArrowUp', 'ArrowDown'].includes(e.key)) {
              e.preventDefault()
              select((index + (e.key === 'ArrowDown' ? 1 : -1) + results.length) % results.length)
            }
          }}
        />
        <div className="choices">
          {results.map(({ name, hint, icon: I }, i) => (
            <button key={i} className={i === index ? 'chosen' : ''} onClick={() => choose(results[i])}>
              <I size={17} />
              <span className="truncate">{name}</span>
              <small className="truncate">{hint}</small>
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
  send,
  close,
}: {
  tabs: api.Connection[]
  send: (ids: string[], s: string) => Promise<void>
  close: () => void
}) {
  const [ids, set] = useState<string[]>([]),
    [data, type] = useState(''),
    [execute, setExecute] = useState(false)
  const { busy, error, run } = useTask()
  return (
    <Modal title={t('Send to multiple terminals', 'An mehrere Terminals senden')} close={close}>
      <form
        className="stack"
        onSubmit={(e) => {
          e.preventDefault()
          run(async () => {
            await send(ids, data + (execute ? '\r' : ''))
            close()
          })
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
              <small>{t.profile.id === t.id ? '' : t.id.slice(0, 6)}</small>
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
        <button disabled={!ids.length || busy} className={'btn ' + (execute ? 'redbtn' : 'primary')}>
          <Check />
          {ids.length === 1
            ? t('Send to 1 terminal', 'An 1 Terminal senden')
            : t('Send to ' + ids.length + ' terminals', 'An ' + ids.length + ' Terminals senden')}
        </button>
      </form>
    </Modal>
  )
}
