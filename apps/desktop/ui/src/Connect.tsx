import { useEffect, useState } from 'react'
import { ArrowRight, Check, FileUp, FolderOpen, Plus, Save, ShieldCheck } from 'lucide-react'
import * as api from './api'
import type { Credentials, SessionProfile, SessionKind, Protocol } from './api'
import { Busy, Modal, Notice, ProtocolIcon, protocols, useTask } from './common'
import { names, profile } from './profiles'

export type Draft = { initial: SessionProfile; mode: 'create' | 'edit' | 'connect'; replace?: string }
type Props = Draft & {
  close: () => void
  info: api.LocalInfo
  saved: SessionProfile[]
  save: (p: SessionProfile) => Promise<void>
  start: (p: SessionProfile, c: Credentials) => Promise<void>
  unlocked: boolean
  unlock: (pw: string) => Promise<void>
}

export function Connect(props: Props) {
  const { initial, mode, close, info, unlocked } = props
  const [s, set] = useState<SessionKind>(initial.session)
  const [name, setName] = useState(initial.name),
    [folder, setFolder] = useState(initial.folder || ''),
    [tags, setTags] = useState(initial.tags.join(', '))
  const [auth, setAuth] = useState(
    'vault_id' in s && s.vault_id
      ? 'vault'
      : s.type === 'ssh' || s.type === 'sftp'
        ? s.auth_kind || 'password'
        : 'password',
  )
  const [pass, setPass] = useState(''),
    [path, setPath] = useState(''),
    [vaultId, setVaultId] = useState('vault_id' in s ? s.vault_id || '' : '')
  const [ports, setPorts] = useState<api.SerialPortInfo[]>([]),
    [entries, setEntries] = useState<api.VaultEntry[]>([])
  const [master, setMaster] = useState('')
  const saved = props.saved.some((p) => p.id === initial.id)
  const [remember, rememberSet] = useState(mode === 'create')
  const { busy, error, run, setError } = useTask()
  useEffect(() => {
    if (s.type === 'serial')
      api
        .serialListPorts()
        .then(setPorts)
        .catch((e) => setError(String(e)))
  }, [s.type, setError])
  useEffect(() => {
    if (unlocked && auth === 'vault')
      api
        .vaultEntryList()
        .then(setEntries)
        .catch((e) => setError(String(e)))
    else setEntries([])
  }, [unlocked, auth, setError])
  const secure = s.type === 'ssh' || s.type === 'sftp'
  const external = s.type === 'rdp' || s.type === 'vnc'
  const patch = (fields: Partial<SessionKind>) => set((prev) => ({ ...prev, ...fields }) as SessionKind)
  const selectProtocol = (type: Protocol) => {
    set(profile(type, 'host' in s ? s.host : '', 'username' in s ? s.username : '').session)
    setError('')
    setAuth('password')
    setPass('')
    setPath('')
    setVaultId('')
    setMaster('')
  }
  const submit = (connect: boolean) =>
    run(async () => {
      let session = { ...s }
      if ('host' in session) {
        session.host = session.host.trim().replace(/^\[|\]$/g, '')
        if (!session.host || /[\s@/\\?#]/.test(session.host) || session.host.startsWith('-'))
          throw Error('Gültigen Hostnamen oder IP-Adresse eingeben.')
        if ('username' in session) session.username = session.username?.trim() || ''
      }
      if ('port' in session && !session.port) throw Error('Bitte einen Port angeben.')
      const credentials: Credentials = {}
      if (secure) {
        if (session.type === 'ssh' || session.type === 'sftp') session.auth_kind = auth
        if (session.type === 'ssh' || session.type === 'sftp')
          session.vault_id = auth === 'vault' ? vaultId : undefined
        if (auth === 'vault') {
          if (!vaultId || !unlocked || !entries.some((e) => e.id === vaultId))
            throw Error('Bitte einen Eintrag aus dem Tresor auswählen.')
          credentials.vaultId = vaultId
          credentials.passphrase = pass || undefined
        } else if (auth === 'key') {
          if (connect && !path) throw Error('Bitte die private Schlüsseldatei auswählen.')
          credentials.keyPath = path
          credentials.passphrase = pass || undefined
        } else if (auth === 'agent') credentials.useAgent = true
        else if (auth === 'interactive') credentials.interactive = true
        else credentials.password = pass
      }
      const p = {
        ...initial,
        session,
        name:
          name.trim() ||
          ('host' in session ? session.host : session.type === 'serial' ? session.port : 'Lokales Terminal'),
        folder: folder.trim() || undefined,
        tags: [
          ...new Set(
            tags
              .split(',')
              .map((t) => t.trim())
              .filter(Boolean),
          ),
        ],
      }
      if (!connect || remember) await props.save(p)
      if (connect) await props.start(p, credentials)
      close()
    })
  return (
    <Modal
      title={
        mode === 'create'
          ? 'Neue Sitzung'
          : mode === 'edit'
            ? 'Sitzung bearbeiten'
            : names[s.type] + ' verbinden'
      }
      close={close}
      icon={mode === 'create' ? Plus : protocols[s.type][0]}
      wide
    >
      <form
        className="stack"
        onSubmit={(e) => {
          e.preventDefault()
          void submit(mode !== 'edit')
        }}
      >
        {mode === 'create' && (
          <div className="proto-picker">
            {(Object.keys(protocols) as Protocol[]).map((t) => (
              <button key={t} type="button" aria-pressed={s.type === t} onClick={() => selectProtocol(t)}>
                <ProtocolIcon type={t} />
                {names[t]}
              </button>
            ))}
          </div>
        )}
        {s.type === 'serial' ? (
          <>
            <div className="fields">
              <label>
                Gerät
                <input
                  required
                  list="devices"
                  value={s.port}
                  onChange={(e) => patch({ port: e.target.value })}
                  placeholder="/dev/cu.…"
                />
                <datalist id="devices">
                  {ports.map((p) => (
                    <option key={p.port_name}>{p.port_name}</option>
                  ))}
                </datalist>
              </label>
              <label>
                Baudrate
                <input
                  type="number"
                  min={300}
                  max={4000000}
                  required
                  value={s.baud_rate || ''}
                  onChange={(e) => patch({ baud_rate: +e.target.value })}
                />
              </label>
            </div>
            <div className="fields">
              {(
                [
                  ['data_bits', 'Datenbits', [5, 6, 7, 8]],
                  ['stop_bits', 'Stoppbits', ['1', '2']],
                  ['parity', 'Parität', ['none', 'odd', 'even']],
                  ['flow_control', 'Flusskontrolle', ['none', 'hardware', 'software']],
                ] as const
              ).map(([key, label, values]) => (
                <label key={key}>
                  {label}
                  <select
                    value={s[key] || 'none'}
                    onChange={(e) => patch({ [key]: key === 'data_bits' ? +e.target.value : e.target.value })}
                  >
                    {values.map((v) => (
                      <option key={v}>{v}</option>
                    ))}
                  </select>
                </label>
              ))}
            </div>
          </>
        ) : s.type === 'local_shell' ? (
          <div className="hint">
            {info.shell} · {info.home}
          </div>
        ) : (
          <>
            <div className="fields">
              <label style={{ flex: 3 }}>
                Host oder IP-Adresse
                <input
                  required
                  autoFocus={!s.host}
                  value={s.host}
                  placeholder="server.example.org"
                  onChange={(e) => patch({ host: e.target.value })}
                />
              </label>
              {'port' in s && (
                <label>
                  Port
                  <input
                    required
                    type="number"
                    min={1}
                    max={65535}
                    value={s.port || ''}
                    onChange={(e) => patch({ port: +e.target.value })}
                  />
                </label>
              )}
            </div>
            <div className="fields">
              {'username' in s && (
                <label>
                  Benutzername{s.type === 'rdp' ? ' (optional)' : ''}
                  <input
                    autoFocus={!!s.host && !s.username}
                    autoComplete="off"
                    required={s.type !== 'rdp'}
                    value={s.username || ''}
                    placeholder={info.username || 'Benutzer'}
                    onChange={(e) => patch({ username: e.target.value })}
                  />
                </label>
              )}
              {secure && (
                <label>
                  Anmeldung
                  <select
                    value={auth}
                    onChange={(e) => {
                      setAuth(e.target.value)
                      setPass('')
                    }}
                  >
                    <option value="password">Passwort</option>
                    <option value="key">Schlüsseldatei</option>
                    <option value="agent">SSH-Agent</option>
                    <option value="interactive">Interaktiv (MFA)</option>
                    <option value="vault">Tresor</option>
                  </select>
                </label>
              )}
            </div>
            {secure && mode !== 'edit' && auth === 'key' && (
              <button
                type="button"
                className="btn path"
                onClick={() =>
                  run(async () => {
                    const p = await api.invoke<string | null>('pick_key_file')
                    if (p) setPath(p)
                  })
                }
              >
                <FolderOpen />
                <span className="truncate">{path || 'Private Schlüsseldatei auswählen'}</span>
              </button>
            )}
            {secure && auth === 'key' && (
              <span className="hint">
                Wähle die Datei bei jeder Anmeldung aus oder importiere den Schlüssel in den Tresor.
              </span>
            )}
            {secure &&
              auth === 'vault' &&
              (!unlocked ? (
                <div className="fields end">
                  <label>
                    Master-Passwort
                    <input
                      type="password"
                      autoComplete="off"
                      value={master}
                      onChange={(e) => setMaster(e.target.value)}
                    />
                  </label>
                  <button
                    type="button"
                    className="btn"
                    disabled={!master || busy}
                    onClick={() =>
                      run(async () => {
                        if (!(await api.invoke('vault_exists')))
                          throw Error('Zuerst unter „Tresor“ einen Tresor anlegen.')
                        await props.unlock(master)
                        setMaster('')
                      })
                    }
                  >
                    <ShieldCheck />
                    Entsperren
                  </button>
                </div>
              ) : (
                <label>
                  Zugangsdaten
                  <select
                    value={vaultId}
                    onChange={(e) => {
                      setPass('')
                      setVaultId(e.target.value)
                      const entry = entries.find((a) => a.id === e.target.value)
                      if (entry?.username) patch({ username: entry.username })
                    }}
                  >
                    <option value="">Eintrag auswählen</option>
                    {entries.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.label}
                      </option>
                    ))}
                  </select>
                </label>
              ))}
            {secure &&
              mode !== 'edit' &&
              (auth === 'password' ||
                auth === 'key' ||
                (auth === 'vault' && entries.find((e) => e.id === vaultId)?.kind === 'ssh_key')) && (
                <label>
                  {auth === 'password' ? 'Passwort' : 'Passphrase (optional)'}
                  <input
                    value={pass}
                    autoFocus={mode === 'connect' && 'username' in s && !!s.username}
                    type="password"
                    autoComplete="off"
                    placeholder="Nur für diese Verbindung"
                    onChange={(e) => setPass(e.target.value)}
                  />
                </label>
              )}
            {external && (
              <div className="hint">
                Öffnet die Verbindung im installierten {names[s.type]}-Client. Die Anmeldung erfolgt dort.
              </div>
            )}
            {s.type === 'telnet' && (
              <div className="hint warning">Telnet überträgt auch Passwörter im Klartext.</div>
            )}
            {s.type === 'mosh' && (
              <div className="hint">Benötigt Mosh auf diesem Rechner und dem Zielsystem.</div>
            )}
            {s.type === 'x11' && (
              <div className="hint">
                Verwendet OpenSSH mit X11-Weiterleitung. Auf macOS wird XQuartz benötigt.
              </div>
            )}
          </>
        )}
        {mode !== 'edit' && (
          <label className="check">
            <input type="checkbox" checked={remember} onChange={(e) => rememberSet(e.target.checked)} />
            {saved ? 'Profil aktualisieren' : 'Als Sitzung speichern'}
          </label>
        )}
        {(remember || mode === 'edit') && (
          <>
            <label>
              Name
              <input
                value={name}
                placeholder={'host' in s ? s.host || 'z. B. Webserver' : names[s.type]}
                onChange={(e) => setName(e.target.value)}
              />
            </label>
            <div className="fields">
              <label>
                Ordner
                <input
                  value={folder}
                  placeholder="z. B. Produktion/Web"
                  list="folders"
                  onChange={(e) => setFolder(e.target.value)}
                />
                <datalist id="folders">
                  {[...new Set(props.saved.map((p) => p.folder).filter(Boolean))].map((f) => (
                    <option key={f}>{f}</option>
                  ))}
                </datalist>
              </label>
              <label>
                Tags
                <input value={tags} placeholder="Linux, Web" onChange={(e) => setTags(e.target.value)} />
              </label>
            </div>
          </>
        )}
        <Notice>{error}</Notice>
        <div className="bottom">
          <button type="button" className="btn ghost" onClick={close}>
            Abbrechen
          </button>
          <div className="grow" />
          {(mode === 'create' || mode === 'edit') && (
            <button
              type={mode === 'edit' ? 'submit' : 'button'}
              className={'btn ' + (mode === 'edit' ? 'primary' : '')}
              disabled={busy}
              onClick={
                mode === 'edit'
                  ? undefined
                  : (e) => {
                      if (e.currentTarget.form?.reportValidity()) void submit(false)
                    }
              }
            >
              <Save />
              Speichern
            </button>
          )}
          {mode !== 'edit' && (
            <button type="submit" className="btn primary" disabled={busy}>
              {busy ? <Busy /> : <ArrowRight />}
              {external ? 'Extern öffnen' : s.type === 'local_shell' ? 'Starten' : 'Verbinden'}
            </button>
          )}
        </div>
      </form>
    </Modal>
  )
}

export function ImportDialog({ close, done }: { close: () => void; done: (n: number) => Promise<void> }) {
  const [items, setItems] = useState<api.ImportedSession[]>([]),
    [selected, setSelected] = useState<number[]>([]),
    [json, setJson] = useState('')
  const { busy, error, run } = useTask()
  const parse = (file: File) =>
    run(async () => {
      setItems([])
      setSelected([])
      setJson('')
      if (file.size > 16 * 1024 * 1024) throw Error('Die Datei ist größer als 16 MB.')
      const bytes = await file.arrayBuffer()
      let content = ''
      try {
        content = new TextDecoder(new Uint8Array(bytes)[0] === 255 ? 'utf-16le' : 'utf-8', {
          fatal: true,
        }).decode(bytes)
      } catch {
        content = new TextDecoder('windows-1252').decode(bytes)
      }
      if (file.name.endsWith('.json')) {
        const data = JSON.parse(content)
        if (!Array.isArray(data) || !data.length)
          throw Error('Keine Alpty-Sitzungen in der Datei gefunden.')
        setJson(content)
        return
      }
      const result = await api.invoke<api.ImportedSession[]>('import_sessions', { format: 'auto', content })
      if (!result.length) throw Error('Keine unterstützten Sitzungen in der Datei gefunden.')
      setItems(result)
      setSelected(result.map((_, i) => i))
    })
  return (
    <Modal title="Sitzungen importieren" icon={FileUp} close={close}>
      <div className="stack">
        <p>
          MobaXterm (.mxtsessions, .ini), PuTTY (.reg), OpenSSH (config) oder eine Alpty-Sicherung
          (.json). Passwörter werden nicht übernommen.
        </p>
        <label
          className="filedrop"
          onDrop={(e) => {
            e.preventDefault()
            const file = e.dataTransfer.files[0]
            if (file) parse(file)
          }}
          onDragOver={(e) => e.preventDefault()}
        >
          <FileUp size={24} />
          Datei auswählen oder hier ablegen
          <input
            type="file"
            disabled={busy}
            onChange={(e) => {
              const f = e.target.files?.[0]
              if (f) parse(f)
              e.target.value = ''
            }}
          />
        </label>
        {json && (
          <p>
            {JSON.parse(json).length} Sitzungen aus der Sicherung hinzufügen. Vorhandene Profile bleiben
            erhalten.
          </p>
        )}
        {!!items.length && (
          <>
            <label className="check">
              <input
                type="checkbox"
                checked={selected.length === items.length}
                onChange={(e) => setSelected(e.target.checked ? items.map((_, i) => i) : [])}
              />
              Alle auswählen ({selected.length}/{items.length})
            </label>
            <div className="picklist">
              {items.map((item, i) => (
                <label key={i} className="check">
                  <input
                    type="checkbox"
                    checked={selected.includes(i)}
                    onChange={(e) =>
                      setSelected(e.target.checked ? [...selected, i] : selected.filter((x) => x !== i))
                    }
                  />
                  {item.folder ? item.folder + ' / ' : ''}
                  {item.name}
                  <small>{item.kind.type.toUpperCase()}</small>
                </label>
              ))}
            </div>
          </>
        )}
        <Notice>{error}</Notice>
        <div className="bottom">
          <button className="btn" onClick={close}>
            Abbrechen
          </button>
          <button
            className="btn primary"
            disabled={!(selected.length || json) || busy}
            onClick={() =>
              run(async () => {
                await done(
                  json
                    ? await api.invoke<number>('session_import_json', { content: json })
                    : await api.sessionImportAdd(items.filter((_, i) => selected.includes(i))),
                )
                close()
              })
            }
          >
            {busy ? <Busy /> : <Check />}Importieren
          </button>
        </div>
      </div>
    </Modal>
  )
}
