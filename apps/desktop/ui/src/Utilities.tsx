import { useEffect, useState } from 'react'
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
import { ThemePicker } from './ThemePicker'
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
        description="Textbausteine für deine Terminals. Inhalte werden lokal im Klartext gespeichert."
      >
        <button className="btn primary" onClick={create}>
          <Plus />
          Neues Snippet
        </button>
      </PageHead>
      {snippets.length > 0 && (
        <div className="filterbar">
          <div className="searchfield">
            <Search />
            <input placeholder="Snippets durchsuchen" value={q} onChange={(e) => query(e.target.value)} />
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
                <IconBtn title="In aktives Terminal einfügen" onClick={() => paste(s.content)}>
                  <ClipboardPaste />
                </IconBtn>
              )}
              <IconBtn
                title="Kopieren"
                onClick={() =>
                  navigator.clipboard.writeText(s.content).then(
                    () => notify('Kopiert.'),
                    () => notify('Kopieren nicht möglich.'),
                  )
                }
              >
                <Copy />
              </IconBtn>
              <IconBtn
                title="Bearbeiten"
                onClick={() => {
                  task.setError('')
                  set(s)
                }}
              >
                <Pencil />
              </IconBtn>
              <IconBtn
                title="Löschen"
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
        <Empty icon={Braces} title={q ? 'Keine Treffer' : 'Noch keine Snippets'}>
          {!q && (
            <button className="btn" onClick={create}>
              Snippet erstellen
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
              Inhalt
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
              Speichern
            </button>
          </form>
        </Modal>
      )}
      {deleting && (
        <Modal title="Snippet löschen?" close={() => remove(undefined)}>
          <div className="stack">
            <p>„{deleting.name}“ wird dauerhaft gelöscht.</p>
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
              Löschen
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
      <PageHead title="Einstellungen">
        <button className="btn" onClick={shortcuts}>
          <Keyboard />
          Tastenkürzel
        </button>
      </PageHead>
      <ThemePicker value={prefs.theme} change={(theme) => patch({ theme })} systemLight={systemLight} />
      <h2>Terminal</h2>
      <section className="list">
        <div className="row">
          <span>Terminalschrift</span>
          <select
            aria-label="Terminalschrift"
            value={prefs.font}
            onChange={(e) => patch({ font: e.target.value })}
          >
            {['JetBrains Mono', 'Menlo', 'Monaco', 'Consolas', 'Courier New'].map((f) => (
              <option key={f}>{f}</option>
            ))}
          </select>
        </div>
        <div className="row">
          <span>Schriftgröße</span>
          <div className="actions">
            <input
              aria-label="Schriftgröße"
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
            <option value="bar">Linie</option>
            <option value="underline">Unterstrich</option>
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
                {v} Zeilen
              </option>
            ))}
          </select>
        </div>
      </section>
      <h2>Sitzungen und Sicherheit</h2>
      <section className="list">
        <label className="row">
          <span>Bei SSH automatisch den SFTP-Browser öffnen</span>
          <input type="checkbox" checked={prefs.sftp} onChange={(e) => patch({ sftp: e.target.checked })} />
        </label>
        <label className="row">
          <span>
            Verlauf lokal speichern<small>Beim Deaktivieren wird der bisherige Verlauf gelöscht.</small>
          </span>
          <input
            type="checkbox"
            checked={prefs.history}
            onChange={(e) => patch({ history: e.target.checked })}
          />
        </label>
        <div className="row">
          <span>Tresor bei Inaktivität sperren</span>
          <select
            aria-label="Tresor bei Inaktivität sperren"
            value={prefs.autoLock}
            onChange={(e) => patch({ autoLock: +e.target.value })}
          >
            {[1, 5, 15, 30, 60].map((v) => (
              <option key={v} value={v}>
                Nach {v} Min.
              </option>
            ))}
          </select>
        </div>
      </section>
      <button className="btn" onClick={() => set(defaults)}>
        Standardwerte wiederherstellen
      </button>
    </div>
  )
}
export function Shortcuts({ close }: { close: () => void }) {
  return (
    <Modal title="Tastenkürzel" icon={Keyboard} close={close}>
      <div className="shortcuts">
        {Object.entries({
          K: 'Befehlspalette',
          L: 'Schnellverbindung',
          N: 'Neue Sitzung',
          T: 'Lokales Terminal',
          B: 'Seitenleiste umschalten',
          F: 'Im Terminal suchen',
          D: 'Terminal teilen',
          W: 'Aktiven Tab schließen',
          ',': 'Einstellungen',
          '1–9': 'Zum Tab wechseln',
          '+ / −': 'Schrift vergrößern oder verkleinern',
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
    <Modal title="Sitzungen und Befehle" icon={Search} close={close}>
      <div className="stack">
        <input
          type="text"
          role="searchbox"
          aria-label="Sitzungen und Befehle suchen"
          autoFocus
          placeholder="Suchen …"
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
          {!results.length && <p>Keine Treffer</p>}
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
    <Modal title="An mehrere Terminals senden" close={close}>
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
        <p>Wähle die Ziele für diese einzelne Eingabe. Jedes Terminal erhält denselben Text.</p>
        <div className="picklist">
          {tabs.map((t) => (
            <label className="check" key={t.id}>
              <input
                type="checkbox"
                checked={ids.includes(t.id)}
                onChange={(e) => set(e.target.checked ? [...ids, t.id] : ids.filter((id) => id !== t.id))}
              />
              {t.title || t.profile.name}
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
          Mit Eingabetaste ausführen
        </label>
        <Notice>{error}</Notice>
        <button disabled={!ids.length || busy} className={'btn ' + (execute ? 'redbtn' : 'primary')}>
          <Check />
          An {ids.length} Terminal(s) senden
        </button>
      </form>
    </Modal>
  )
}
