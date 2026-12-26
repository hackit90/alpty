import { useEffect, useRef, useState, type FormEvent } from 'react'
import { ArrowLeftRight, FileKey, LockKeyhole, ArrowRight } from 'lucide-react'
import { invoke, type VaultEntry } from './api'
import { Busy, Modal, Notice, useTask } from './common'
import { t, uiError } from './i18n'
import './VaultTransfer.css'

type Row = VaultEntry & { duplicate?: boolean }
type Preview = { token: string; entries: Row[] }
type Props = { entries: VaultEntry[]; close: () => void; done: (message: string) => void }

function discard(token: string) {
  // The native session also expires pending imports when the vault locks.
  void invoke('vault_cancel_import', { token }).catch(() => {})
}

export default function VaultTransfer({ entries, close, done }: Props) {
  const [mode, setMode] = useState<'import' | 'export'>('import')
  const [preview, setPreview] = useState<Preview>()
  const [confirm, setConfirm] = useState(false)
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [search, setSearch] = useState('')
  const { run, error, busy, setError } = useTask()
  const token = useRef<string>()
  const mounted = useRef(false)
  const invalidField = useRef<'password' | 'confirm'>()
  const form = useRef<HTMLFormElement>(null)
  const importing = mode === 'import'
  const rows: Row[] = importing ? (preview?.entries ?? []) : entries
  const available = rows.filter((row) => !row.duplicate)
  const visible = rows.filter((row) =>
    [row.label, row.username].join(' ').toLowerCase().includes(search.trim().toLowerCase()),
  )
  const selectable = visible.filter((row) => !row.duplicate)
  const allVisible = selectable.length > 0 && selectable.every((row) => selected.has(row.id))
  const picking = importing ? !!preview : !confirm
  const chosen = available.filter((row) => selected.has(row.id))
  const hidden = chosen.length - selectable.filter((row) => selected.has(row.id)).length
  const invalidSelection = !chosen.length || chosen.length > 1000

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      if (token.current) discard(token.current)
    }
  }, [])
  useEffect(() => {
    if (busy) return
    const name = invalidField.current
    invalidField.current = undefined
    form.current
      ?.querySelector<HTMLElement>(name ? `[name="${name}"]` : '[data-start]:not(:disabled)')
      ?.focus()
  }, [mode, confirm, preview, busy])

  function reset(next: typeof mode) {
    if (token.current) discard(token.current)
    token.current = undefined
    setPreview(undefined)
    setSearch('')
    setSelected(new Set())
    setConfirm(false)
    setError('')
    setMode(next)
  }
  function toggle(items: Row[], on: boolean) {
    const ids = new Set(selected)
    for (const row of items) {
      if (on) ids.add(row.id)
      else ids.delete(row.id)
    }
    setSelected(ids)
    setError('')
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const current = event.currentTarget
    if (busy || (picking && invalidSelection)) return
    if (!importing && !confirm) {
      setError('')
      setConfirm(true)
      return
    }
    void run(async () => {
      const ids = chosen.map((entry) => entry.id)
      if (preview) {
        const count = await invoke<number>('vault_import_entries', { token: preview.token, ids })
        token.current = undefined
        if (mounted.current)
          done(
            count === 1
              ? t('Imported 1 entry.', '1 Eintrag importiert.')
              : t(`Imported ${count} entries.`, `${count} Einträge importiert.`),
          )
        return
      }
      const data = new FormData(current)
      const password = String(data.get('password') ?? '')
      if (importing) {
        current.reset()
        const next = await invoke<Preview | null>('vault_preview_import', { password })
        if (next && !mounted.current) return discard(next.token)
        if (next) {
          token.current = next.token
          setPreview(next)
        }
        return
      }
      const currentPassword = String(data.get('master') ?? '')
      function invalid(field: 'password' | 'confirm', english: string, german: string): never {
        invalidField.current = field
        form.current?.querySelector<HTMLInputElement>(`[name="${field}"]`)?.select()
        throw uiError(english, german)
      }
      const chars = Array.from(password.trim())
      if (chars.length < 12 || new Set(chars).size < 2)
        invalid(
          'password',
          'Use at least 12 characters. Vary the characters and avoid padding with spaces.',
          'Verwende mindestens 12 Zeichen. Ein Zeichen zu wiederholen oder Leerzeichen anzuhängen reicht nicht.',
        )
      if (password.trim() === currentPassword.trim())
        invalid(
          'password',
          'Use a different password for the file.',
          'Wähle für die Datei ein anderes Passwort.',
        )
      if (password !== data.get('confirm'))
        invalid('confirm', 'Passwords do not match.', 'Die Passwörter stimmen nicht überein.')
      current.reset()
      const saved = await invoke<boolean>('vault_export_entries', { ids, currentPassword, password })
      if (saved && mounted.current) done(t('Encrypted export saved.', 'Verschlüsselter Export gespeichert.'))
    })
  }

  return (
    <Modal
      title="Import / Export"
      icon={ArrowLeftRight}
      wide
      close={() => {
        if (!busy) close()
      }}
    >
      <form ref={form} onSubmit={submit} className="stack vault-transfer" aria-busy={busy}>
        {!preview && !confirm && (
          <div className="vault-direction" role="group" aria-label={t('Direction', 'Richtung')}>
            <button
              type="button"
              className="btn"
              aria-pressed={importing}
              disabled={busy}
              onClick={() => {
                if (!importing) reset('import')
              }}
            >
              {t('Import entries', 'Einträge importieren')}
            </button>
            <button
              type="button"
              className="btn"
              aria-pressed={!importing}
              disabled={busy || !entries.length}
              onClick={() => {
                if (importing) reset('export')
              }}
            >
              {t('Export entries', 'Einträge exportieren')}
            </button>
          </div>
        )}
        {picking ? (
          <>
            {importing ? (
              <p>
                {t(
                  'Only selected entries will be added. Existing entries and session links stay unchanged.',
                  'Nur die Auswahl wird hinzugefügt. Vorhandene Einträge und Sitzungszuordnungen bleiben unverändert.',
                )}
              </p>
            ) : (
              <p>
                {t(
                  'Choose the passwords and SSH keys for the encrypted file. Use Backups for a full copy.',
                  'Wähle Passwörter und SSH-Schlüssel für die verschlüsselte Datei aus. Für eine vollständige Kopie nutze „Sicherungen“.',
                )}
              </p>
            )}
            {!!rows.length && (
              <>
                <input
                  data-start
                  type="search"
                  value={search}
                  disabled={busy}
                  aria-label={t('Filter entries', 'Einträge filtern')}
                  placeholder={t('Name or username', 'Name oder Benutzername')}
                  onChange={(e) => setSearch(e.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') event.preventDefault()
                  }}
                />
                <div className="vault-selection">
                  <button
                    type="button"
                    className="textbutton"
                    disabled={busy || !selectable.length}
                    onClick={() => toggle(selectable, !allVisible)}
                  >
                    {allVisible
                      ? t('Deselect visible', 'Sichtbare abwählen')
                      : t('Select visible', 'Sichtbare auswählen')}
                  </button>
                  <span role="status">
                    {t(
                      `${chosen.length} of ${available.length} available selected`,
                      `${chosen.length} von ${available.length} verfügbaren ausgewählt`,
                    )}
                  </span>
                </div>
                <div className="vault-picks">
                  {visible.map((item) => (
                    <label key={item.id} className="check">
                      <input
                        type="checkbox"
                        checked={selected.has(item.id)}
                        disabled={busy || item.duplicate}
                        onChange={(e) => toggle([item], e.target.checked)}
                      />
                      {item.kind === 'ssh_key' ? <FileKey size={16} /> : <LockKeyhole size={16} />}
                      <span>
                        <bdi>{item.label}</bdi>
                        {item.username && (
                          <small>
                            <bdi>{item.username}</bdi>
                          </small>
                        )}
                      </span>
                      <small>
                        {item.duplicate
                          ? t('Conflict', 'Konflikt')
                          : item.kind === 'ssh_key'
                            ? t('SSH key', 'SSH-Schlüssel')
                            : t('Password', 'Passwort')}
                      </small>
                    </label>
                  ))}
                  {!visible.length && <p>{t('No matches', 'Keine Treffer')}</p>}
                </div>
              </>
            )}
            {importing && available.length !== rows.length && (
              <p className="hint">
                {t(
                  'Matching IDs or matching names, types and usernames are skipped, even if the password or key differs.',
                  'Gleiche IDs oder dieselbe Kombination aus Name, Typ und Benutzername werden übersprungen. Das gilt auch bei geändertem Passwort oder Schlüssel.',
                )}
              </p>
            )}
            {hidden > 0 && (
              <p role="status">
                {t(
                  `Hidden by the filter but still selected: ${hidden}`,
                  `Trotz Filter weiterhin ausgewählt: ${hidden}`,
                )}
              </p>
            )}
            {chosen.length > 1000 && (
              <Notice>{t('Select up to 1,000 entries.', 'Wähle höchstens 1.000 Einträge aus.')}</Notice>
            )}
            {!available.length && (
              <p role="status">
                {rows.length
                  ? t('No entries available for import.', 'Keine Einträge zum Importieren verfügbar.')
                  : t('The file contains no entries.', 'Die Datei enthält keine Einträge.')}
              </p>
            )}
            {preview && (
              <button
                type="button"
                data-start={!rows.length || undefined}
                className="textbutton"
                disabled={busy}
                onClick={() => reset('import')}
              >
                {t('Choose another file', 'Andere Datei wählen')}
              </button>
            )}
          </>
        ) : importing ? (
          <>
            <p>
              {t(
                'Enter the password for an .alptytransfer file or an .alptyvault backup. You can review the entries before importing.',
                'Gib das Passwort der Exportdatei (.alptytransfer) oder Sicherung (.alptyvault) ein. Vor dem Import kannst du die Einträge prüfen.',
              )}
            </p>
            <label>
              {t('File password', 'Dateipasswort')}
              <input
                key="import"
                name="password"
                data-start
                type="password"
                autoComplete="off"
                required
                disabled={busy}
              />
            </label>
          </>
        ) : (
          <>
            <div>
              <h3>{t(`Export selection (${chosen.length})`, `Auswahl exportieren (${chosen.length})`)}</h3>
              <ul className="vault-review">
                {chosen.map((item) => (
                  <li key={item.id}>
                    <bdi>{item.label}</bdi>
                    {item.username && (
                      <>
                        {' '}
                        · <bdi>{item.username}</bdi>
                      </>
                    )}{' '}
                    · {item.kind === 'ssh_key' ? t('SSH key', 'SSH-Schlüssel') : t('Password', 'Passwort')}
                  </li>
                ))}
              </ul>
            </div>
            <label>
              {t('Current master password', 'Aktuelles Master-Passwort')}
              <input name="master" data-start type="password" autoComplete="off" required disabled={busy} />
            </label>
            <div className="fields">
              <label>
                {t('File password', 'Dateipasswort')}
                <input
                  name="password"
                  type="password"
                  autoComplete="new-password"
                  required
                  disabled={busy}
                  aria-describedby="transfer-hint"
                />
              </label>
              <label>
                {t('Confirm file password', 'Dateipasswort bestätigen')}
                <input name="confirm" type="password" autoComplete="new-password" required disabled={busy} />
              </label>
            </div>
            <p className="hint" id="transfer-hint">
              {t(
                'Use a separate password with at least 12 characters. Keep it separate from the .alptytransfer file.',
                'Wähle ein eigenes Passwort mit mindestens 12 Zeichen. Bewahre es getrennt von der .alptytransfer-Datei auf.',
              )}
            </p>
          </>
        )}
        <Notice>{error}</Notice>
        <div className="bottom">
          <button
            className="btn"
            type="button"
            disabled={busy}
            onClick={() => {
              setError('')
              if (confirm) setConfirm(false)
              else close()
            }}
          >
            {confirm ? t('Back', 'Zurück') : t('Cancel', 'Abbrechen')}
          </button>
          <button className="btn primary" disabled={busy || (picking && invalidSelection)}>
            {busy ? <Busy /> : confirm ? <LockKeyhole /> : <ArrowRight />}
            {importing
              ? preview
                ? t(`Import selected (${chosen.length})`, `Auswahl importieren (${chosen.length})`)
                : t('Choose file and preview', 'Datei wählen und prüfen')
              : confirm
                ? t('Save encrypted file', 'Verschlüsselt speichern')
                : t('Review selection', 'Auswahl prüfen')}
          </button>
        </div>
      </form>
    </Modal>
  )
}
