import { useEffect, useRef, useState, type FormEvent } from 'react'
import {
  ArrowLeftRight,
  Check,
  Copy,
  Archive,
  ArchiveRestore,
  FileKey,
  KeyRound,
  LockKeyhole,
  Pencil,
  RotateCw,
  Plus,
  RefreshCw,
  ShieldCheck,
  Trash2,
  UnlockKeyhole,
} from 'lucide-react'
import {
  invoke,
  vaultEntryDelete,
  vaultEntryList,
  vaultEntrySave,
  vaultLock,
  type VaultEntry,
  type SessionProfile,
} from './api'
import { Busy, Empty, IconBtn, Modal, Notice, PageHead, native, useTask } from './common'
import { t, uiError } from './i18n'
import { jumpHosts } from './jump'
import { keyLabel } from './shortcuts'
import VaultTransfer from './VaultTransfer'

// The native vault also expires when this WebView is suspended. A status
// poll or a focus event must never prolong the lifetime of a credential.
export function useVaultTimeout(
  unlocked: boolean,
  minutes: number,
  onLock: () => void,
  report: (error: unknown) => void,
) {
  const locked = useRef(onLock)
  locked.current = onLock
  useEffect(() => {
    if (!native || !unlocked) return
    let stopped = false
    let sent = -Infinity
    const duration = [1, 5, 15, 30, 60].includes(minutes) ? minutes : 15
    const check = (active: boolean) => {
      if (stopped) return
      invoke<boolean>('vault_activity', { minutes: duration, active })
        .then((open) => {
          if (!stopped && open === false) {
            stopped = true
            locked.current()
          }
        })
        .catch((error) => {
          if (stopped) return
          stopped = true
          locked.current()
          void vaultLock().catch(report)
          report(error)
        })
    }
    const status = () => check(false)
    const input = (event: Event) => {
      if (!event.isTrusted || performance.now() - sent < 500) return
      sent = performance.now()
      check(true)
    }
    const events = ['keydown', 'pointerdown', 'wheel']
    events.forEach((event) => window.addEventListener(event, input, true))
    window.addEventListener('focus', status)
    document.addEventListener('visibilitychange', status)
    const timer = window.setInterval(status, 2000)
    status()
    return () => {
      stopped = true
      window.clearInterval(timer)
      window.removeEventListener('focus', status)
      document.removeEventListener('visibilitychange', status)
      events.forEach((event) => window.removeEventListener(event, input, true))
    }
  }, [unlocked, minutes, report])
}

function validateNewPassword(value: string) {
  const chars = Array.from(value.trim())
  if (chars.length < 12 || new Set(chars).size < 2)
    throw uiError(
      'Use at least 12 characters and avoid a single repeated character.',
      'Verwende mindestens 12 Zeichen. Ein einzelnes wiederholtes Zeichen reicht nicht.',
    )
}

type VaultProps = {
  profiles: SessionProfile[]
  unlocked: boolean
  unlock: (pw: string, create?: boolean) => Promise<void>
  lock: () => Promise<void>
  notify: (message: string) => void
}

type Editor = { mode: 'add' | 'generate' } | { mode: 'edit' | 'delete'; entry: VaultEntry }
type PublicKey = { id: string; public_key: string }

export default function Vault({ profiles, unlocked, unlock, lock, notify }: VaultProps) {
  // Locking unmounts open dialogs, file inputs and all entry metadata.
  return (
    <div className="page vault-page">
      {!native ? (
        <>
          <PageHead
            title={t('Vault', 'Tresor')}
            description={t(
              'Passwords and SSH keys for your sessions',
              'Passwörter und SSH-Schlüssel für deine Sitzungen',
            )}
          />
          <Empty icon={LockKeyhole} title={t('Available in the desktop app', 'In der Desktop-App verfügbar')}>
            <p>
              {t(
                'Open Alpine Ty on your computer to manage local credentials.',
                'Öffne Alpine Ty auf deinem Rechner, um lokale Zugangsdaten zu verwalten.',
              )}
            </p>
          </Empty>
        </>
      ) : unlocked ? (
        <Entries profiles={profiles} lock={lock} notify={notify} />
      ) : (
        <Locked unlock={unlock} notify={notify} />
      )}
    </div>
  )
}

function Locked({ unlock, notify }: Pick<VaultProps, 'unlock' | 'notify'>) {
  const [restore, setRestore] = useState(false)
  const [checking, setChecking] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  const [exists, setExists] = useState<boolean>()
  const { busy, error, run, setError } = useTask()
  const check = () => run(async () => setExists(await invoke<boolean>('vault_exists')))
  useEffect(() => {
    void check()
  }, [])
  useEffect(() => {
    if (!busy) input.current?.focus()
  }, [busy, restore, exists])

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = event.currentTarget
    void run(async () => {
      const data = new FormData(form)
      const password = String(data.get('master') || '')
      if (!password || exists === undefined) return
      if (!exists && !restore && password !== data.get('confirm'))
        throw uiError('Passwords do not match.', 'Die Passwörter stimmen nicht überein.')
      if (!exists && !restore) validateNewPassword(password)
      form.reset()
      try {
        if (restore && !exists) {
          if (!(await invoke<boolean>('vault_restore', { password }))) return
          setRestore(false)
          setExists(true)
          notify(
            t('Backup restored. Unlock your vault.', 'Sicherung wiederhergestellt. Entsperre den Tresor.'),
          )
        } else {
          await unlock(password, !exists)
        }
      } catch (err) {
        const present = await invoke<boolean>('vault_exists').catch(() => undefined)
        setExists(present)
        if (present !== false) setRestore(false)
        throw err
      }
    })
  }

  return (
    <>
      <PageHead
        title={t('Vault', 'Tresor')}
        description={t(
          'Passwords and SSH keys for your sessions',
          'Passwörter und SSH-Schlüssel für deine Sitzungen',
        )}
      />
      <form
        key={exists ? 'open' : restore ? 'restore' : 'create'}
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
                {t('Try again', 'Erneut versuchen')}
              </button>
            )}
          </>
        ) : (
          <>
            <div className="actions">
              <LockKeyhole className="mint" size={21} />
              <h2>
                {exists
                  ? t('Vault locked', 'Tresor gesperrt')
                  : restore
                    ? t('Restore a vault', 'Tresor wiederherstellen')
                    : t('Set up a local vault', 'Lokalen Tresor einrichten')}
              </h2>
            </div>
            {!exists && restore && (
              <p>
                {t(
                  'Enter the backup’s original password and choose its .alptyvault file. The restored vault stays locked.',
                  'Gib das Passwort der Sicherung ein und wähle die .alptyvault-Datei aus. Der Tresor bleibt danach gesperrt.',
                )}
              </p>
            )}
            {!exists && !restore && (
              <p>
                {t(
                  'Use at least 12 characters. If you lose the password, you cannot recover the vault.',
                  'Wähle mindestens 12 Zeichen. Ohne Master-Passwort lässt sich der Tresor nicht wiederherstellen.',
                )}
              </p>
            )}
            <label>
              {restore
                ? t('Backup password', 'Passwort der Sicherung')
                : t('Master password', 'Master-Passwort')}
              <input
                ref={input}
                autoFocus
                type="password"
                required
                name="master"
                autoComplete={exists || restore ? 'current-password' : 'new-password'}
                disabled={busy}
              />
            </label>
            {!exists && !restore && (
              <label>
                {t('Confirm master password', 'Master-Passwort bestätigen')}
                <input type="password" required name="confirm" autoComplete="new-password" disabled={busy} />
              </label>
            )}
            <Notice>{error}</Notice>
            <button className="btn primary" disabled={busy}>
              {busy ? <Busy /> : exists ? <UnlockKeyhole /> : restore ? <ArchiveRestore /> : <ShieldCheck />}
              {exists
                ? t('Unlock', 'Entsperren')
                : restore
                  ? t('Choose backup', 'Sicherung auswählen')
                  : t('Create vault', 'Tresor erstellen')}
            </button>
            {!exists && (
              <button
                type="button"
                className="btn"
                disabled={busy}
                onClick={() => {
                  setError('')
                  setRestore(!restore)
                }}
              >
                {restore
                  ? t('Back to setup', 'Zurück zur Einrichtung')
                  : t('Restore from backup', 'Sicherung wiederherstellen')}
              </button>
            )}
            <div className="hint">
              {t(
                'Encrypted locally with AES-256-GCM and Argon2id.',
                'Lokal verschlüsselt mit AES-256-GCM und Argon2id.',
              )}
            </div>
          </>
        )}
        {exists === undefined && <Notice>{error}</Notice>}
        {exists !== undefined && (
          <button className="btn" type="button" disabled={busy} onClick={() => setChecking(true)}>
            <ShieldCheck />
            {t('Verify backup', 'Sicherung prüfen')}
          </button>
        )}
      </form>
      {checking && <Backups close={() => setChecking(false)} save={false} />}
    </>
  )
}

function Entries({ profiles, lock, notify }: Pick<VaultProps, 'profiles' | 'lock' | 'notify'>) {
  const [entries, setEntries] = useState<VaultEntry[]>([])
  const [editor, setEditor] = useState<Editor>()
  const [changing, setChanging] = useState(false)
  const [transferring, setTransferring] = useState(false)
  const [backups, setBackups] = useState(false)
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
      <PageHead
        title={t('Vault', 'Tresor')}
        description={t('Locally encrypted credentials', 'Lokal verschlüsselte Zugangsdaten')}
      >
        <button className="btn" onClick={() => setChanging(true)} disabled={busy}>
          <RotateCw />
          {t('Change password', 'Passwort ändern')}
        </button>
        <button className="btn" onClick={() => run(lock)} title={keyLabel('lock')}>
          <LockKeyhole />
          {t('Lock', 'Sperren')}
        </button>
        <button className="btn primary" onClick={() => setEditor({ mode: 'add' })} disabled={busy}>
          <Plus />
          {t('New entry', 'Neuer Eintrag')}
        </button>
      </PageHead>
      <div className="stack">
        <div className="actions vault-tools">
          <input
            className="grow"
            aria-label={t('Search entries', 'Einträge durchsuchen')}
            type="search"
            placeholder={t('Name or username', 'Name oder Login')}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          <button className="btn" disabled={busy} onClick={() => setTransferring(true)}>
            <ArrowLeftRight />
            Import / Export
          </button>
          <button className="btn" disabled={busy} onClick={() => setBackups(true)}>
            <Archive />
            {t('Backups', 'Sicherungen')}
          </button>
          <button className="btn" disabled={busy} onClick={() => setEditor({ mode: 'generate' })}>
            <KeyRound />
            {t('Generate key', 'Schlüssel erzeugen')}
          </button>
        </div>
        <Notice>{error}</Notice>
        {error && (
          <button className="btn" onClick={refresh}>
            <RefreshCw />
            {t('Refresh', 'Aktualisieren')}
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
                    {isKey
                      ? t('SSH key', 'SSH-Schlüssel')
                      : entry.kind === 'password'
                        ? t('Password', 'Passwort')
                        : entry.kind}
                  </small>
                  {isKey && (
                    <IconBtn
                      title={t('Show public key', 'Öffentlichen Schlüssel anzeigen')}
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
                    title={t(`Edit ${entry.label}`, `${entry.label} bearbeiten`)}
                    onClick={() => setEditor({ mode: 'edit', entry })}
                  >
                    <Pencil />
                  </IconBtn>
                  <IconBtn
                    title={t(`Delete ${entry.label}`, `${entry.label} löschen`)}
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
            <Empty
              icon={KeyRound}
              title={
                entries.length ? t('No matches', 'Keine Treffer') : t('No entries yet', 'Noch keine Einträge')
              }
            >
              <p>
                {entries.length
                  ? t('Try a different search.', 'Ändere deinen Suchbegriff.')
                  : t(
                      'Save a password or add an SSH key, then select “Vault” when signing in.',
                      'Lege ein Passwort ab oder füge einen SSH-Schlüssel hinzu. Bei der Anmeldung kannst du dann „Tresor“ auswählen.',
                    )}
              </p>
            </Empty>
          )
        )}
      </div>
      {transferring && (
        <VaultTransfer
          entries={entries}
          close={() => setTransferring(false)}
          done={(message) => {
            setTransferring(false)
            setSearch('')
            notify(message)
            void refresh()
          }}
        />
      )}
      {backups && <Backups close={() => setBackups(false)} save />}
      {changing && (
        <ChangePassword
          close={() => setChanging(false)}
          done={() => {
            setChanging(false)
            notify(t('Master password changed.', 'Master-Passwort geändert.'))
          }}
        />
      )}
      {editor && (
        <EntryDialog profiles={profiles} editor={editor} close={() => setEditor(undefined)} done={saved} />
      )}
      {key && <PublicKeyDialog value={key.public_key} close={() => setKey(undefined)} notify={notify} />}
    </>
  )
}

function Backups({ close, save }: { close: () => void; save: boolean }) {
  const { busy, error, run } = useTask()
  const [saved, setSaved] = useState(false)
  const [action, setAction] = useState<'save' | 'verify'>(save ? 'save' : 'verify')
  const [count, setCount] = useState<number>()
  const input = useRef<HTMLInputElement>(null)
  useEffect(() => {
    if (!busy && count === undefined && action === 'verify') input.current?.focus()
  }, [busy, count, action])
  const verify = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    const field = input.current
    if (!field || busy) return
    const password = field.value
    field.value = ''
    setAction('verify')
    setSaved(false)
    setCount(undefined)
    void run(async () => {
      const total = await invoke<number | null>('vault_verify_backup', { password })
      if (total !== null) setCount(total)
    })
  }
  return (
    <Modal
      icon={Archive}
      title={save ? t('Vault backups', 'Tresorsicherungen') : t('Verify backup', 'Sicherung prüfen')}
      close={() => {
        if (!busy) close()
      }}
    >
      <div className="stack">
        {save && (
          <>
            <p>
              {t(
                'The encrypted copy keeps your current password even if you change it later.',
                'Die verschlüsselte Kopie behält dein aktuelles Master-Passwort, auch wenn du es später änderst.',
              )}
            </p>
            <button
              className="btn primary"
              type="button"
              data-focus
              disabled={busy}
              onClick={() =>
                run(async () => {
                  setAction('save')
                  if (input.current) input.current.value = ''
                  setSaved(false)
                  setCount(undefined)
                  setSaved(await invoke<boolean>('vault_backup'))
                })
              }
            >
              {busy && action === 'save' ? <Busy /> : <Archive />}
              {t('Back up vault', 'Tresor sichern')}
            </button>
            {action === 'save' && <Notice>{error}</Notice>}
            {saved && (
              <p role="status">{t('Encrypted backup saved.', 'Verschlüsselte Sicherung gespeichert.')}</p>
            )}
            <h3>{t('Verify backup', 'Sicherung prüfen')}</h3>
          </>
        )}
        <p>
          {t(
            'Check a backup without replacing your vault. To restore on a new device, choose “Restore from backup” before creating a vault.',
            'Prüfe eine Sicherung, ohne den Tresor zu ändern. Wähle auf einem neuen Gerät vor dem Anlegen eines Tresors „Sicherung wiederherstellen“.',
          )}
        </p>
        <form className="stack" onSubmit={verify}>
          <label>
            {t('Backup password', 'Passwort der Sicherung')}
            <input
              type="password"
              ref={input}
              autoComplete="off"
              required
              disabled={busy}
              onChange={() => setCount(undefined)}
            />
          </label>
          {action === 'verify' && <Notice>{error}</Notice>}
          {count !== undefined && (
            <p role="status">
              {t('Backup verified. Entries', 'Sicherung geprüft. Einträge')} · {count}
            </p>
          )}
          <div className="bottom">
            <button type="button" className="btn" disabled={busy} onClick={close}>
              {t('Close', 'Schließen')}
            </button>
            <button className={save ? 'btn' : 'btn primary'} disabled={busy}>
              {busy && action === 'verify' ? <Busy /> : <ShieldCheck />}
              {t('Choose and verify', 'Auswählen und prüfen')}
            </button>
          </div>
        </form>
      </div>
    </Modal>
  )
}

function ChangePassword({ close, done }: { close: () => void; done: () => void }) {
  const { busy, error, run } = useTask()
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const form = event.currentTarget
    void run(async () => {
      const data = new FormData(form)
      const currentPassword = String(data.get('current') || '')
      const newPassword = String(data.get('next') || '')
      if (newPassword !== data.get('confirm')) {
        form.querySelector<HTMLInputElement>('[name=confirm]')?.select()
        throw uiError('Passwords do not match.', 'Die Passwörter stimmen nicht überein.')
      }
      if (currentPassword === newPassword) {
        form.querySelector<HTMLInputElement>('[name=next]')?.select()
        throw uiError('Choose a different master password.', 'Wähle ein anderes Master-Passwort.')
      }
      validateNewPassword(newPassword)
      form.reset()
      await invoke('vault_change_password', { currentPassword, newPassword })
      done()
    })
  }

  return (
    <Modal
      title={t('Change master password', 'Master-Passwort ändern')}
      icon={LockKeyhole}
      close={() => {
        if (!busy) close()
      }}
    >
      <form className="stack" onSubmit={submit}>
        <label>
          {t('Current master password', 'Aktuelles Master-Passwort')}
          <input
            autoFocus
            type="password"
            name="current"
            required
            autoComplete="current-password"
            disabled={busy}
          />
        </label>
        <label>
          {t('New master password', 'Neues Master-Passwort')}
          <input type="password" name="next" required autoComplete="new-password" disabled={busy} />
        </label>
        <label>
          {t('Confirm new master password', 'Neues Master-Passwort bestätigen')}
          <input type="password" name="confirm" required autoComplete="new-password" disabled={busy} />
        </label>
        <p className="hint">
          {t(
            'Use at least 12 characters. Older backups still require their original password.',
            'Wähle mindestens 12 Zeichen. Ältere Sicherungen benötigen weiterhin ihr ursprüngliches Passwort.',
          )}
        </p>
        <Notice>{error}</Notice>
        <div className="bottom">
          <button type="button" className="btn" disabled={busy} onClick={close}>
            {t('Cancel', 'Abbrechen')}
          </button>
          <button className="btn primary" disabled={busy}>
            {busy ? <Busy /> : <Check />}
            {t('Change password', 'Passwort ändern')}
          </button>
        </div>
      </form>
    </Modal>
  )
}

function EntryDialog({
  profiles,
  editor,
  close,
  done,
}: {
  profiles: SessionProfile[]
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
    const id = editor.entry.id
    const usedBy = profiles.filter(
      ({ session, gateway }) =>
        ('vault_id' in session && session.vault_id === id) ||
        jumpHosts(gateway).some((hop) => hop.vault_id === id),
    )
    if (usedBy.length)
      return (
        <Modal title={t('Entry in use', 'Eintrag in Verwendung')} icon={LockKeyhole} close={cancel}>
          <div className="stack">
            <p>
              {t(
                'Change the credentials in these saved sessions before deleting this entry. Check their jump hosts too.',
                'Ändere vor dem Löschen die Zugangsdaten dieser gespeicherten Sitzungen. Prüfe dabei auch die Jump Hosts.',
              )}
            </p>
            <ul className="vault-review">
              {usedBy.map((profile) => (
                <li key={profile.id}>
                  <bdi>{[profile.folder, profile.name].filter(Boolean).join(' / ')}</bdi>
                </li>
              ))}
            </ul>
            <button className="btn" onClick={cancel}>
              {t('Close', 'Schließen')}
            </button>
          </div>
        </Modal>
      )
    return (
      <Modal title={t('Delete entry', 'Eintrag löschen')} icon={Trash2} close={cancel}>
        <div className="stack">
          <p>
            {t(
              `Permanently delete “${editor.entry.label}”? Sessions that use this entry will need new credentials.`,
              `„${editor.entry.label}“ unwiderruflich löschen? Sitzungen, die diesen Eintrag verwenden, benötigen anschließend neue Zugangsdaten.`,
            )}
          </p>
          <Notice>{error}</Notice>
          <div className="bottom">
            <button className="btn" onClick={cancel} disabled={busy}>
              {t('Cancel', 'Abbrechen')}
            </button>
            <button
              className="btn redbtn"
              disabled={busy}
              onClick={() =>
                run(async () => {
                  await vaultEntryDelete(editor.entry.id)
                  done(t('Entry deleted.', 'Eintrag gelöscht.'))
                })
              }
            >
              {busy ? <Busy /> : <Trash2 />}
              {t('Delete', 'Löschen')}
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
    if (!label) throw uiError('Enter a name.', 'Bitte einen Namen angeben.')
    if (generate) {
      const key = await invoke<PublicKey>('vault_generate_key', {
        label,
        username,
        algorithm: data.get('algorithm'),
      })
      done(t('Key saved to vault.', 'Schlüssel im Tresor gespeichert.'), key)
      return
    }
    if (importing) {
      const passphrase = String(data.get('passphrase') || '')
      const field = form.querySelector<HTMLInputElement>('input[name=passphrase]')
      if (field) field.value = ''
      const id = await invoke<string | null>('vault_import_key', { label, username, passphrase })
      if (id) done(t('SSH key imported.', 'SSH-Schlüssel importiert.'))
      return
    }
    const field = form.querySelector<HTMLInputElement>('input[name=secret]')
    if (field) field.value = ''
    await vaultEntrySave(entry?.id ?? null, label, kind, username, String(data.get('secret') || ''))
    done(t('Entry saved.', 'Eintrag gespeichert.'))
  }

  return (
    <Modal
      title={
        entry
          ? t('Edit entry', 'Eintrag bearbeiten')
          : editor.mode === 'generate'
            ? t('Generate SSH key', 'SSH-Schlüssel erzeugen')
            : t('New entry', 'Neuer Eintrag')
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
            {t('Type', 'Typ')}
            <select disabled={busy} value={kind} onChange={(e) => setKind(e.target.value)}>
              <option value="password">{t('Password', 'Passwort')}</option>
              <option value="ssh_key">{t('Import SSH key', 'SSH-Schlüssel importieren')}</option>
              <option value="generate">{t('Generate SSH key', 'SSH-Schlüssel erzeugen')}</option>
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
            disabled={busy}
            defaultValue={entry?.label}
            placeholder={t('e.g. Home server', 'z. B. Heimserver')}
          />
        </label>
        <label>
          {t('Username (optional)', 'Benutzername (optional)')}
          <input name="username" autoComplete="off" disabled={busy} defaultValue={entry?.username} />
        </label>
        {generate ? (
          <>
            <label>
              {t('Key type', 'Schlüsseltyp')}
              <select name="algorithm" disabled={busy} defaultValue="ed25519">
                <option value="ed25519">Ed25519</option>
                <option value="ecdsa-p256">ECDSA P-256</option>
                <option value="ecdsa-p384">ECDSA P-384</option>
                <option value="ecdsa-p521">ECDSA P-521</option>
                <option value="rsa3072">RSA 3072</option>
                <option value="rsa4096">RSA 4096</option>
              </select>
            </label>
            <div className="hint" role="status">
              {busy
                ? t(
                    'Generating your key. RSA can take a moment.',
                    'Schlüssel wird erzeugt. RSA kann etwas dauern.',
                  )
                : t(
                    'The private key stays in the vault. You can copy the public key when it’s ready.',
                    'Der private Schlüssel bleibt im Tresor. Den öffentlichen Schlüssel kannst du anschließend kopieren.',
                  )}
            </div>
          </>
        ) : importing ? (
          <>
            <label>
              {t('Key file passphrase (optional)', 'Passphrase der Schlüsseldatei (optional)')}
              <input key="passphrase" type="password" name="passphrase" disabled={busy} autoComplete="off" />
            </label>
            <div className="hint">
              {t(
                'Next, choose an OpenSSH, PEM or PuTTY (.ppk) file. Alpine Ty verifies the key with your passphrase and does not store the passphrase.',
                'Wähle im nächsten Schritt eine OpenSSH-, PEM- oder PuTTY-Datei (.ppk) aus. Die Passphrase dient zur Prüfung und wird nicht gespeichert.',
              )}
            </div>
          </>
        ) : kind === 'ssh_key' ? (
          <div className="hint">
            {t('The private key will stay the same.', 'Der private Schlüssel bleibt unverändert.')}
          </div>
        ) : (
          <>
            <label>
              {entry ? t('New password', 'Neues Passwort') : t('Password', 'Passwort')}
              <input
                key="password"
                name="secret"
                disabled={busy}
                type="password"
                autoComplete="new-password"
                required={!entry}
              />
            </label>
            {entry && (
              <div className="hint">
                {t(
                  'Leave the password field blank to keep the current password.',
                  'Lass das Passwortfeld leer, um den bisherigen Wert zu behalten.',
                )}
              </div>
            )}
          </>
        )}
        <Notice>{error}</Notice>
        <div className="bottom">
          <button type="button" className="btn" onClick={cancel} disabled={busy}>
            {t('Cancel', 'Abbrechen')}
          </button>
          <button className="btn primary" disabled={busy}>
            {busy ? <Busy /> : <Check />}
            {generate
              ? t('Generate', 'Erzeugen')
              : importing
                ? t('Choose file', 'Datei auswählen')
                : t('Save', 'Speichern')}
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
    <Modal title={t('Public key', 'Öffentlicher Schlüssel')} close={close} icon={KeyRound}>
      <div className="stack">
        <p>
          {t('On the target system, add this line to ', 'Füge diese Zeile auf dem Zielsystem in ')}
          <code>~/.ssh/authorized_keys</code>
          {t('.', ' ein.')}
        </p>
        <textarea
          aria-label={t('Public key', 'Öffentlicher Schlüssel')}
          rows={4}
          readOnly
          value={value}
          onFocus={(e) => e.target.select()}
        />
        <Notice>{error}</Notice>
        <div className="bottom">
          <button className="btn" onClick={close}>
            {t('Done', 'Fertig')}
          </button>
          <button
            className="btn primary"
            disabled={busy}
            onClick={() =>
              run(async () => {
                await navigator.clipboard.writeText(value)
                notify(t('Public key copied.', 'Öffentlicher Schlüssel kopiert.'))
                close()
              })
            }
          >
            <Copy />
            {t('Copy', 'Kopieren')}
          </button>
        </div>
      </div>
    </Modal>
  )
}
