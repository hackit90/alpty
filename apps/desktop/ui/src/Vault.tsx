import { useEffect, useState, type FormEvent } from 'react'
import {
  Check,
  Copy,
  FileKey,
  KeyRound,
  LockKeyhole,
  Pencil,
  Plus,
  RefreshCw,
  ShieldCheck,
  Trash2,
  UnlockKeyhole,
} from 'lucide-react'
import { invoke, vaultEntryDelete, vaultEntryList, vaultEntrySave, type VaultEntry } from './api'
import { Busy, Empty, IconBtn, Modal, Notice, PageHead, native, useTask } from './common'

type VaultProps = {
  unlocked: boolean
  unlock: (pw: string) => Promise<void>
  lock: () => Promise<void>
  notify: (message: string) => void
}

type Editor = { mode: 'add' | 'generate' } | { mode: 'edit' | 'delete'; entry: VaultEntry }
type PublicKey = { id: string; public_key: string }

export default function Vault({ unlocked, unlock, lock, notify }: VaultProps) {
  // Locking unmounts open dialogs, file inputs and all entry metadata.
  return (
    <div className="page">
      {!native ? (
        <>
          <PageHead title="Tresor" description="Passwörter und SSH-Schlüssel für deine Sitzungen" />
          <Empty icon={LockKeyhole} title="In der Desktop-App verfügbar">
            <p>Öffne Alpty auf deinem Rechner, um lokale Zugangsdaten zu verwalten.</p>
          </Empty>
        </>
      ) : unlocked ? (
        <Entries lock={lock} notify={notify} />
      ) : (
        <Locked unlock={unlock} />
      )}
    </div>
  )
}

function Locked({ unlock }: Pick<VaultProps, 'unlock'>) {
  const [exists, setExists] = useState<boolean>()
  const { busy, error, run } = useTask()
  const check = () => run(async () => setExists(await invoke<boolean>('vault_exists')))
  useEffect(() => {
    void check()
  }, [])

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = event.currentTarget
    void run(async () => {
      const data = new FormData(form)
      const password = String(data.get('master') || '')
      if (!password || exists === undefined) return
      if (!exists && password !== data.get('confirm')) throw Error('Die Passwörter stimmen nicht überein.')
      form.reset()
      await unlock(password)
    })
  }

  return (
    <>
      <PageHead title="Tresor" description="Passwörter und SSH-Schlüssel für deine Sitzungen" />
      <form
        className="stack"
        style={{ maxWidth: 420, margin: 'clamp(0px, 20vh - 118px, 72px) auto 0' }}
        onSubmit={submit}
      >
        {exists === undefined ? (
          <>
            {busy ? (
              <Busy />
            ) : (
              <button type="button" className="btn" onClick={check}>
                <RefreshCw />
                Erneut versuchen
              </button>
            )}
          </>
        ) : (
          <>
            <div className="actions">
              <LockKeyhole className="mint" size={21} />
              <h2>{exists ? 'Tresor gesperrt' : 'Lokalen Tresor einrichten'}</h2>
            </div>
            {!exists && (
              <p>
                Bewahre das Master-Passwort gut auf. Ohne dieses Passwort lässt sich der Tresor nicht
                wiederherstellen.
              </p>
            )}
            <label>
              Master-Passwort
              <input
                autoFocus
                type="password"
                required
                name="master"
                autoComplete={exists ? 'current-password' : 'new-password'}
                disabled={busy}
              />
            </label>
            {!exists && (
              <label>
                Master-Passwort bestätigen
                <input type="password" required name="confirm" autoComplete="new-password" disabled={busy} />
              </label>
            )}
            <button className="btn primary" disabled={busy}>
              {busy ? <Busy /> : exists ? <UnlockKeyhole /> : <ShieldCheck />}
              {exists ? 'Entsperren' : 'Tresor erstellen'}
            </button>
            <div className="hint">Lokal verschlüsselt mit AES-256-GCM und Argon2id.</div>
          </>
        )}
        <Notice>{error}</Notice>
      </form>
    </>
  )
}

function Entries({ lock, notify }: Pick<VaultProps, 'lock' | 'notify'>) {
  const [entries, setEntries] = useState<VaultEntry[]>([])
  const [editor, setEditor] = useState<Editor>()
  const [key, setKey] = useState<PublicKey>()
  const [search, setSearch] = useState('')
  const { busy, error, run } = useTask()

  const refresh = () => run(async () => setEntries(await vaultEntryList()))
  useEffect(() => {
    void refresh()
  }, [])
  function saved(message: string, generated?: PublicKey) {
    setEditor(undefined)
    setKey(generated)
    setSearch('')
    notify(message)
    void refresh()
  }
  const filtered = entries.filter((e) =>
    [e.label, e.username].join(' ').toLowerCase().includes(search.trim().toLowerCase()),
  )

  return (
    <>
      <PageHead title="Tresor" description="Lokal verschlüsselte Zugangsdaten">
        <button className="btn" onClick={() => run(lock)} disabled={busy}>
          <LockKeyhole />
          Sperren
        </button>
        <button className="btn primary" onClick={() => setEditor({ mode: 'add' })} disabled={busy}>
          <Plus />
          Neuer Eintrag
        </button>
      </PageHead>
      <div className="stack">
        <div className="actions">
          <input
            className="grow"
            aria-label="Einträge durchsuchen"
            type="search"
            placeholder="Name oder Benutzername"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          <button className="btn" disabled={busy} onClick={() => setEditor({ mode: 'generate' })}>
            <KeyRound />
            Schlüssel erzeugen
          </button>
        </div>
        <Notice>{error}</Notice>
        {error && (
          <button className="btn" onClick={refresh}>
            <RefreshCw />
            Aktualisieren
          </button>
        )}
        {busy && <Busy />}
        {filtered.length ? (
          <div className="list">
            {filtered.map((entry) => {
              const isKey = entry.kind === 'ssh_key'
              return (
                <div className="row" key={entry.id}>
                  {isKey ? <FileKey className="mint" size={18} /> : <LockKeyhole size={18} />}
                  <div className="grow truncate">
                    <strong>{entry.label}</strong>
                    {entry.username && <div className="hint truncate">{entry.username}</div>}
                  </div>
                  <small>
                    {isKey ? 'SSH-Schlüssel' : entry.kind === 'password' ? 'Passwort' : entry.kind}
                  </small>
                  {isKey && (
                    <IconBtn
                      title="Öffentlichen Schlüssel anzeigen"
                      disabled={busy}
                      onClick={() =>
                        run(async () => {
                          const public_key = await invoke<string>('vault_public_key', { id: entry.id })
                          setKey({ id: entry.id, public_key })
                        })
                      }
                    >
                      <KeyRound />
                    </IconBtn>
                  )}
                  <IconBtn
                    title={entry.label + ' bearbeiten'}
                    onClick={() => setEditor({ mode: 'edit', entry })}
                  >
                    <Pencil />
                  </IconBtn>
                  <IconBtn
                    title={entry.label + ' löschen'}
                    onClick={() => setEditor({ mode: 'delete', entry })}
                  >
                    <Trash2 />
                  </IconBtn>
                </div>
              )
            })}
          </div>
        ) : (
          !busy &&
          !error && (
            <Empty icon={KeyRound} title={entries.length ? 'Keine Treffer' : 'Noch keine Einträge'}>
              <p>
                {entries.length
                  ? 'Ändere deinen Suchbegriff.'
                  : 'Lege ein Passwort ab oder füge einen SSH-Schlüssel hinzu. Bei der Anmeldung kannst du dann „Tresor“ auswählen.'}
              </p>
            </Empty>
          )
        )}
      </div>
      {editor && <EntryDialog editor={editor} close={() => setEditor(undefined)} done={saved} />}
      {key && <PublicKeyDialog value={key.public_key} close={() => setKey(undefined)} notify={notify} />}
    </>
  )
}

function EntryDialog({
  editor,
  close,
  done,
}: {
  editor: Editor
  close: () => void
  done: (message: string, key?: PublicKey) => void
}) {
  const entry = 'entry' in editor ? editor.entry : undefined
  const [kind, setKind] = useState(entry?.kind || (editor.mode === 'generate' ? 'generate' : 'password'))
  const { busy, error, run } = useTask()
  const cancel = () => {
    if (!busy) close()
  }
  if (editor.mode === 'delete') {
    return (
      <Modal title="Eintrag löschen" icon={Trash2} close={cancel}>
        <div className="stack">
          <p>
            „{editor.entry.label}“ unwiderruflich löschen? Sitzungen, die diesen Eintrag verwenden, benötigen
            anschließend neue Zugangsdaten.
          </p>
          <Notice>{error}</Notice>
          <div className="bottom">
            <button className="btn" onClick={cancel} disabled={busy}>
              Abbrechen
            </button>
            <button
              className="btn redbtn"
              disabled={busy}
              onClick={() =>
                run(async () => {
                  await vaultEntryDelete(editor.entry.id)
                  done('Eintrag gelöscht.')
                })
              }
            >
              {busy ? <Busy /> : <Trash2 />}Löschen
            </button>
          </div>
        </div>
      </Modal>
    )
  }

  const generate = kind === 'generate'
  const importing = !entry && kind === 'ssh_key'
  async function save(form: HTMLFormElement) {
    const data = new FormData(form)
    const label = String(data.get('label') || '').trim()
    const username = String(data.get('username') || '').trim() || null
    if (!label) throw Error('Bitte einen Namen angeben.')
    if (generate) {
      const key = await invoke<PublicKey>('vault_generate_key', { label, username })
      done('Schlüssel im Tresor gespeichert.', key)
      return
    }
    if (importing) {
      const passphrase = String(data.get('passphrase') || '')
      const id = await invoke<string | null>('vault_import_key', { label, username, passphrase })
      if (id) done('SSH-Schlüssel importiert.')
      return
    }
    await vaultEntrySave(entry?.id ?? null, label, kind, username, String(data.get('secret') || ''))
    done('Eintrag gespeichert.')
  }

  return (
    <Modal
      title={
        entry ? 'Eintrag bearbeiten' : editor.mode === 'generate' ? 'SSH-Schlüssel erzeugen' : 'Neuer Eintrag'
      }
      icon={KeyRound}
      close={cancel}
    >
      <form
        className="stack"
        onSubmit={(e) => {
          e.preventDefault()
          const form = e.currentTarget
          void run(() => save(form))
        }}
      >
        {editor.mode === 'add' && (
          <label>
            Typ
            <select value={kind} onChange={(e) => setKind(e.target.value)}>
              <option value="password">Passwort</option>
              <option value="ssh_key">SSH-Schlüssel importieren</option>
              <option value="generate">SSH-Schlüssel erzeugen</option>
            </select>
          </label>
        )}
        <label>
          Name
          <input
            autoFocus
            required
            name="label"
            autoComplete="off"
            defaultValue={entry?.label}
            placeholder="z. B. Heimserver"
          />
        </label>
        <label>
          Benutzername (optional)
          <input name="username" autoComplete="off" defaultValue={entry?.username} />
        </label>
        {generate ? (
          <div className="hint">
            Der private Ed25519-Schlüssel bleibt im Tresor. Den öffentlichen Schlüssel kannst du anschließend
            kopieren.
          </div>
        ) : importing ? (
          <>
            <label>
              Passphrase der Schlüsseldatei (optional)
              <input key="passphrase" type="password" name="passphrase" autoComplete="off" />
            </label>
            <div className="hint">
              Wähle im nächsten Schritt eine OpenSSH-, PEM- oder PuTTY-Datei (.ppk) aus. Die Passphrase dient
              zur Prüfung und wird nicht gespeichert.
            </div>
          </>
        ) : kind === 'ssh_key' ? (
          <div className="hint">Der private Schlüssel bleibt unverändert.</div>
        ) : (
          <>
            <label>
              {entry ? 'Neues Passwort' : 'Passwort'}
              <input
                key="password"
                name="secret"
                type="password"
                autoComplete="new-password"
                required={!entry}
              />
            </label>
            {entry && (
              <div className="hint">Lass das Passwortfeld leer, um den bisherigen Wert zu behalten.</div>
            )}
          </>
        )}
        <Notice>{error}</Notice>
        <div className="bottom">
          <button type="button" className="btn" onClick={cancel} disabled={busy}>
            Abbrechen
          </button>
          <button className="btn primary" disabled={busy}>
            {busy ? <Busy /> : <Check />}
            {generate ? 'Erzeugen' : importing ? 'Datei auswählen' : 'Speichern'}
          </button>
        </div>
      </form>
    </Modal>
  )
}

function PublicKeyDialog({
  value,
  close,
  notify,
}: {
  value: string
  close: () => void
  notify: VaultProps['notify']
}) {
  const { busy, error, run } = useTask()
  return (
    <Modal title="Öffentlicher Schlüssel" close={close} icon={KeyRound}>
      <div className="stack">
        <p>
          Füge diese Zeile auf dem Zielsystem in <code>~/.ssh/authorized_keys</code> ein.
        </p>
        <textarea
          aria-label="Öffentlicher Schlüssel"
          rows={4}
          readOnly
          value={value}
          onFocus={(e) => e.target.select()}
        />
        <Notice>{error}</Notice>
        <div className="bottom">
          <button className="btn" onClick={close}>
            Fertig
          </button>
          <button
            className="btn primary"
            disabled={busy}
            onClick={() =>
              run(async () => {
                await navigator.clipboard.writeText(value)
                notify('Öffentlicher Schlüssel kopiert.')
                close()
              })
            }
          >
            <Copy />
            Kopieren
          </button>
        </div>
      </div>
    </Modal>
  )
}
