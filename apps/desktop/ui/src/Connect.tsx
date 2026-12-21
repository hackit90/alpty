import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { t } from './i18n'
import {
  ArrowRight,
  Check,
  CircleSlash,
  FileUp,
  FolderOpen,
  Plus,
  Save,
  ShieldCheck,
  TriangleAlert,
} from 'lucide-react'
import * as api from './api'
import type { Credentials, SessionProfile, SessionKind, Protocol } from './api'
import { Busy, Modal, Notice, ProtocolIcon, protocols, useTask } from './common'
import { local, names, profile } from './profiles'
import JumpEditor, { draftRoute, profileRoute } from './JumpEditor'
import { reusableJump } from './jump'
import './import-preview.css'

export type Draft = { initial: SessionProfile; mode: 'create' | 'edit' | 'connect'; replace?: string }
type Props = Draft & {
  close: () => void
  info: api.LocalInfo
  saved: SessionProfile[]
  save: (p: SessionProfile) => Promise<void>
  start: (p: SessionProfile, c: Credentials) => Promise<void>
  unlocked: boolean
  unlock: (pw: string) => Promise<void>
  cancelUnlock: () => void
}

export function Connect(props: Props) {
  const { initial, mode, info, unlocked } = props
  const [s, set] = useState<SessionKind>(initial.session)
  const [name, setName] = useState(initial.name),
    [folder, setFolder] = useState(initial.folder || ''),
    [tags, setTags] = useState(initial.tags.join(', '))
  const [auth, setAuth] = useState(
    'vault_id' in s && s.vault_id
      ? 'vault'
      : s.type === 'ssh' || s.type === 'sftp' || s.type === 'x11'
        ? s.auth_kind || 'password'
        : 'password',
  )
  const [pass, setPass] = useState(''),
    [path, setPath] = useState(''),
    [vaultId, setVaultId] = useState('vault_id' in s ? s.vault_id || '' : '')
  const [ports, setPorts] = useState<api.SerialPortInfo[]>([]),
    [entries, setEntries] = useState<api.VaultEntry[]>([])
  const [route, setRoute] = useState(() => draftRoute(initial.gateway))
  const routeUsesVault = route.some((hop) => hop.gateway.auth_kind === 'vault')
  const [auto, setAuto] = useState(!!initial.reconnect)
  const [keepalive, setKeepalive] = useState(String(initial.keepalive_secs ?? 15))
  const [backoff, setBackoff] = useState(String(initial.retry_secs ?? 2))
  const interval = Number(backoff) || 2
  const [confirmedVnc, confirmVnc] = useState('')
  const [tunnels, setTunnels] = useState<api.TunnelConfig[]>([])
  const [rdpLayout, setRdpLayout] = useState(0)
  const [external, setExternal] = useState(false)
  const [master, setMaster] = useState('')
  const pendingUnlock = useRef<AbortController>()
  const saved = props.saved.some((p) => p.id === initial.id)
  const [remember, rememberSet] = useState(mode === 'create')
  const { busy, error, run, setError } = useTask()
  // A closed dialog or a switch away from vault authentication revokes only
  // the request started here. A vault that was already open stays open.
  useLayoutEffect(() => {
    setMaster('')
    return () => pendingUnlock.current?.abort()
  }, [s.type, auth, routeUsesVault, external])
  function close() {
    pendingUnlock.current?.abort()
    props.close()
  }
  function unlockVault() {
    if (!master || pendingUnlock.current) return
    void run(async () => {
      const request = new AbortController()
      pendingUnlock.current = request
      setMaster('')
      try {
        const exists = await api.invoke<boolean>('vault_exists')
        if (request.signal.aborted) return
        if (!exists)
          throw Error(
            t(
              'Open Vault to create or restore a vault first.',
              'Zuerst unter „Tresor“ einen Tresor anlegen oder wiederherstellen.',
            ),
          )
        request.signal.addEventListener('abort', props.cancelUnlock, { once: true })
        await props.unlock(master)
      } catch (error) {
        if (!request.signal.aborted) throw error
      } finally {
        pendingUnlock.current = undefined
      }
    })
  }
  useEffect(() => {
    if (s.type !== 'serial') return
    let stop = false
    let timer: number | undefined
    async function refresh() {
      try {
        const latest = await api.serialListPorts()
        if (!stop) setPorts(latest)
      } catch (e) {
        if (!stop) setError(String(e))
      } finally {
        if (!stop) timer = window.setTimeout(refresh, 3000)
      }
    }
    void refresh()
    return () => {
      stop = true
      window.clearTimeout(timer)
    }
  }, [s.type, setError])
  useEffect(() => {
    if (unlocked && (auth === 'vault' || routeUsesVault))
      api
        .vaultEntryList()
        .then(setEntries)
        .catch((e) => setError(String(e)))
    else setEntries([])
  }, [unlocked, auth, routeUsesVault, setError])
  const secure = s.type === 'ssh' || s.type === 'sftp' || s.type === 'x11'
  const [tunnelId, selectTunnel] = useState('')
  const forward =
    s.type === 'vnc' &&
    tunnels.find((row) => row.id === tunnelId && row.bind_host === s.host && row.bind_port === s.port)
  const directVnc = s.type === 'vnc' && !external && !forward ? s.host.trim() + ':' + s.port : ''
  useEffect(() => {
    if (s.type === 'vnc' && !external)
      void api
        .tunnelList()
        .then((rows) => setTunnels(rows.filter((row) => row.mode === 'local')))
        .catch(() => {})
  }, [s.type, external])
  const canRetry =
    (auth === 'agent' || (auth === 'vault' && !pass)) && route.every(({ gateway }) => reusableJump(gateway))
  const embeddedRdp = s.type === 'rdp' && !external
  const desktop = s.type === 'rdp' || s.type === 'vnc'
  const serialLabels: Record<string, string> = {
    none: t('None', 'Keine'),
    even: t('Even', 'Gerade'),
    odd: t('Odd', 'Ungerade'),
    hardware: 'Hardware',
    software: 'Software',
  }
  const patch = (fields: Partial<SessionKind>) => set((prev) => ({ ...prev, ...fields }) as SessionKind)
  const selectProtocol = (type: Protocol) => {
    set(profile(type, 'host' in s ? s.host : '', 'username' in s ? s.username : '').session)
    setError('')
    setRoute([])
    setExternal(false)
    confirmVnc('')
    selectTunnel('')
    setKeepalive('15')
    setBackoff('2')
    setAuto(false)
    setAuth('password')
    setPass('')
    setPath('')
    setVaultId('')
  }
  const submit = (connect: boolean) =>
    run(async () => {
      let session = { ...s }
      if ('host' in session) {
        session.host = session.host.trim().replace(/^\[|\]$/g, '')
        if (!session.host || /[\s@/\\?#]/.test(session.host) || session.host.startsWith('-'))
          throw Error(
            t('Enter a valid hostname or IP address.', 'Gültigen Hostnamen oder IP-Adresse eingeben.'),
          )
        if ('username' in session) session.username = session.username?.trim() || ''
      }
      if ('port' in session && !session.port) throw Error(t('Enter a port.', 'Bitte einen Port angeben.'))
      const credentials: Credentials = {}
      if (secure) {
        if (session.type === 'ssh' || session.type === 'sftp' || session.type === 'x11')
          session.auth_kind = auth
        if (session.type === 'ssh' || session.type === 'sftp' || session.type === 'x11')
          session.vault_id = auth === 'vault' ? vaultId : undefined
        if (auth === 'vault') {
          if (!vaultId || !unlocked || !entries.some((e) => e.id === vaultId))
            throw Error(t('Select a vault entry.', 'Bitte einen Eintrag aus dem Tresor auswählen.'))
          credentials.vaultId = vaultId
          credentials.passphrase = pass || undefined
        } else if (auth === 'key') {
          if (connect && !path)
            throw Error(t('Select a private key file.', 'Bitte die private Schlüsseldatei auswählen.'))
          credentials.keyPath = path
          credentials.passphrase = pass || undefined
        } else if (auth === 'agent') credentials.useAgent = true
        else if (auth === 'interactive') credentials.interactive = true
        else credentials.password = pass
      }
      const gateway =
        session.type === 'ssh' || session.type === 'sftp' || session.type === 'x11'
          ? profileRoute(route, connect, unlocked ? entries : [], session)
          : undefined
      if (connect && gateway) credentials.jumpPasswords = route.map((hop) => hop.password)
      if (connect && directVnc && directVnc !== confirmedVnc)
        throw Error(
          t('Confirm the direct VNC connection first.', 'Bestätige zuerst die direkte VNC-Verbindung.'),
        )
      if (session.type === 'rdp') {
        session.vault_id = embeddedRdp && auth === 'vault' ? vaultId : undefined
        if (embeddedRdp && auth === 'vault') {
          if (!vaultId || !unlocked || !entries.some((e) => e.id === vaultId && e.kind === 'password'))
            throw Error(t('Choose a vault password.', 'Wähle ein Passwort aus dem Tresor.'))
          credentials.vaultId = vaultId
        }
      }
      if (connect && embeddedRdp && auth !== 'vault' && !pass)
        throw Error(t('Enter the RDP password.', 'RDP-Passwort eingeben.'))
      if (desktop) {
        if (s.type === 'vnc' && !external) {
          credentials.tunnelId = forward ? forward.id : undefined
          credentials.allowDirect = !!directVnc && confirmedVnc === directVnc
        }
        credentials.external = external
        if (s.type === 'rdp' && !external) {
          if (auth !== 'vault') credentials.password = pass
          credentials.rdpLayout = rdpLayout
        }
      }
      const p = {
        ...initial,
        gateway,
        keepalive_secs: secure && Number(keepalive) !== 15 ? Number(keepalive) : undefined,
        retry_secs: secure && interval !== 2 ? interval : undefined,
        reconnect: (auto && ((secure && canRetry) || (s.type === 'rdp' && !external))) || undefined,
        session,
        name:
          name.trim() ||
          ('host' in session ? session.host : session.type === 'serial' ? session.port : local.name),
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
          ? t('New session', 'Neue Sitzung')
          : mode === 'edit'
            ? t('Edit session', 'Sitzung bearbeiten')
            : t('Connect via ' + names[s.type], names[s.type] + ' verbinden')
      }
      close={close}
      icon={mode === 'create' ? Plus : protocols[s.type][0]}
      wide
    >
      <form
        className="stack connection-form"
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
                {t('Device', 'Gerät')}
                <input
                  required
                  list="devices"
                  value={s.port}
                  onChange={(e) => patch({ port: e.target.value })}
                  placeholder="/dev/cu.…"
                />
                <datalist id="devices">
                  {ports.map((p) => (
                    <option key={p.port_name} value={p.port_name}>
                      {p.description || p.port_name}
                    </option>
                  ))}
                </datalist>
              </label>
              <label>
                {t('Baud rate', 'Baudrate')}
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
                  ['data_bits', t('Data bits', 'Datenbits'), [5, 6, 7, 8]],
                  ['stop_bits', t('Stop bits', 'Stoppbits'), ['1', '2']],
                  ['parity', t('Parity', 'Parität'), ['none', 'odd', 'even']],
                  ['flow_control', t('Flow control', 'Flusskontrolle'), ['none', 'hardware', 'software']],
                ] as const
              ).map(([key, label, values]) => (
                <label key={key}>
                  {label}
                  <select
                    value={s[key] || 'none'}
                    onChange={(e) => patch({ [key]: key === 'data_bits' ? +e.target.value : e.target.value })}
                  >
                    {values.map((v) => (
                      <option key={v} value={v}>
                        {serialLabels[v] ?? v}
                      </option>
                    ))}
                  </select>
                </label>
              ))}
            </div>
            <label>
              {t('Send Enter as', 'Enter senden als')}
              <select value={s.eol ?? 'cr'} onChange={(e) => patch({ eol: e.target.value as typeof s.eol })}>
                <option value="cr">CR</option>
                <option value="lf">LF</option>
                <option value="crlf">CR + LF</option>
              </select>
            </label>
          </>
        ) : s.type === 'local_shell' ? (
          <div className="hint">
            {info.shell} · {info.home}
          </div>
        ) : (
          <>
            <div className="fields">
              <label style={{ flex: 3 }}>
                {t('Host or IP address', 'Host oder IP-Adresse')}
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
              {('username' in s || s.type === 'rdp') && (
                <label>
                  {t('Username', 'Benutzername')}
                  {s.type === 'rdp' && external ? ' (optional)' : ''}
                  <input
                    autoFocus={!!s.host && !s.username}
                    autoComplete="off"
                    required={s.type !== 'rdp' || (!external && mode !== 'edit')}
                    value={s.username || ''}
                    placeholder={s.type === 'rdp' ? 'DOMAIN\\user' : info.username || t('User', 'Benutzer')}
                    onChange={(e) => patch({ username: e.target.value })}
                  />
                </label>
              )}
              {(secure || embeddedRdp) && (
                <label>
                  {t('Authentication', 'Anmeldung')}
                  <select
                    value={auth}
                    onChange={(e) => {
                      setAuth(e.target.value)
                      setPass('')
                    }}
                  >
                    <option value="password">{t('Password', 'Passwort')}</option>
                    {secure && (
                      <>
                        <option value="key">{t('Private key file', 'Schlüsseldatei')}</option>
                        <option value="agent">{t('SSH agent', 'SSH-Agent')}</option>
                        <option value="interactive">
                          {t('Keyboard-interactive (MFA)', 'Interaktiv (MFA)')}
                        </option>
                      </>
                    )}
                    <option value="vault">{t('Vault', 'Tresor')}</option>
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
                <span className="truncate">
                  {path || t('Select a private key file', 'Private Schlüsseldatei auswählen')}
                </span>
              </button>
            )}
            {secure && auth === 'key' && (
              <span className="hint">
                {t(
                  'Choose the file each time you connect or import the key into the vault.',
                  'Wähle die Datei bei jeder Anmeldung aus oder importiere den Schlüssel in den Tresor.',
                )}
              </span>
            )}
            {(secure || embeddedRdp) &&
              (auth === 'vault' || (!unlocked && routeUsesVault)) &&
              (!unlocked ? (
                <div className="fields end">
                  <label>
                    {t('Master password', 'Master-Passwort')}
                    <input
                      type="password"
                      autoComplete="off"
                      value={master}
                      readOnly={busy}
                      onChange={(e) => setMaster(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key !== 'Enter' || e.nativeEvent.isComposing) return
                        e.preventDefault()
                        if (!e.repeat) unlockVault()
                      }}
                    />
                  </label>
                  <button type="button" className="btn" disabled={!master || busy} onClick={unlockVault}>
                    <ShieldCheck />
                    {t('Unlock', 'Entsperren')}
                  </button>
                </div>
              ) : (
                <label>
                  {t('Credentials', 'Zugangsdaten')}
                  <select
                    value={vaultId}
                    onChange={(e) => {
                      setPass('')
                      setVaultId(e.target.value)
                      const entry = entries.find((a) => a.id === e.target.value)
                      if (entry?.username) patch({ username: entry.username })
                    }}
                  >
                    <option value="">{t('Select an entry', 'Eintrag auswählen')}</option>
                    {entries
                      .filter((a) => !embeddedRdp || a.kind === 'password')
                      .map((a) => (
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
                  {auth === 'password' ? t('Password', 'Passwort') : 'Passphrase (optional)'}
                  <input
                    value={pass}
                    autoFocus={mode === 'connect' && 'username' in s && !!s.username}
                    type="password"
                    autoComplete="off"
                    placeholder={t('For this connection only', 'Nur für diese Verbindung')}
                    onChange={(e) => setPass(e.target.value)}
                  />
                </label>
              )}
            {secure && (
              <>
                <JumpEditor
                  route={route}
                  change={setRoute}
                  username={('username' in s && s.username) || info.username}
                  edit={mode === 'edit'}
                  entries={entries}
                  unlocked={unlocked}
                />
                <label className="check">
                  <input
                    type="checkbox"
                    checked={auto && canRetry}
                    disabled={!canRetry}
                    onChange={(e) => setAuto(e.target.checked)}
                  />
                  {t('Reconnect automatically', 'Automatisch neu verbinden')}
                </label>
                <details open={auto && canRetry ? true : undefined}>
                  <summary>{t('SSH timing', 'SSH-Zeitintervalle')}</summary>
                  <div className="fields">
                    <label>
                      {t('Keepalive (s, 0 = off)', 'Keepalive (s, 0 = aus)')}
                      <input
                        type="number"
                        required
                        min="0"
                        max="300"
                        value={keepalive}
                        onChange={(e) => setKeepalive(e.currentTarget.value)}
                      />
                    </label>
                    {auto && canRetry && (
                      <label>
                        {t('First retry (s)', 'Erster Versuch (s)')}
                        <input
                          type="number"
                          required
                          min="1"
                          max="60"
                          value={backoff}
                          onChange={(e) => setBackoff(e.currentTarget.value)}
                        />
                      </label>
                    )}
                  </div>
                </details>
                <small>
                  {canRetry
                    ? t(
                        `Retry after ${interval}, ${interval * 2} and ${interval * 4} seconds. Opens a new session without replaying commands.`,
                        `Neuer Versuch nach ${interval}, ${interval * 2} und ${interval * 4} Sekunden. Startet eine neue Sitzung ohne Befehle zu wiederholen.`,
                      )
                    : t(
                        'Automatic retries require an SSH agent or unlocked vault at each hop, with no extra passphrase.',
                        'Automatische Versuche erfordern für jedes Ziel einen SSH-Agenten oder offenen Tresor ohne zusätzliche Passphrase.',
                      )}
                </small>
              </>
            )}
            {desktop && mode !== 'edit' && (
              <>
                <label className="check">
                  <input
                    type="checkbox"
                    checked={external}
                    onChange={(e) => {
                      setExternal(e.target.checked)
                      setPass('')
                    }}
                  />
                  {t('Open in an external client', 'Im externen Client öffnen')}
                </label>
                {!external &&
                  (s.type === 'rdp' ? (
                    <>
                      {auth !== 'vault' && (
                        <label>
                          {t('Password', 'Passwort')}
                          <input
                            type="password"
                            autoComplete="off"
                            value={pass}
                            placeholder={t('For this connection only', 'Nur für diese Verbindung')}
                            onChange={(e) => setPass(e.target.value)}
                          />
                        </label>
                      )}
                      <label>
                        {t('Remote keyboard layout', 'Remote-Tastaturlayout')}
                        <select
                          value={rdpLayout}
                          onChange={(e) => setRdpLayout(Number(e.currentTarget.value))}
                        >
                          <option value={0}>{t('Server default', 'Servervorgabe')}</option>
                          <option value={0x0807}>{t('German (Switzerland)', 'Deutsch (Schweiz)')}</option>
                          <option value={0x100c}>{t('French (Switzerland)', 'Französisch (Schweiz)')}</option>
                          <option value={0x0407}>{t('German (Germany)', 'Deutsch (Deutschland)')}</option>
                          <option value={0x0409}>{t('English (US)', 'Englisch (USA)')}</option>
                          <option value={0x0809}>{t('English (UK)', 'Englisch (UK)')}</option>
                        </select>
                      </label>
                      <label className="check">
                        <input type="checkbox" checked={auto} onChange={(e) => setAuto(e.target.checked)} />
                        {t('Reconnect automatically', 'Automatisch neu verbinden')}
                      </label>
                      {auto && (
                        <small>
                          {auth === 'vault'
                            ? t(
                                'Retries require an unlocked vault and the same server certificate.',
                                'Neue Versuche erfordern einen offenen Tresor und dasselbe Serverzertifikat.',
                              )
                            : t(
                                'Keeps the password in memory until this session ends. Retries only with the same server certificate.',
                                'Hält das Passwort bis zum Sitzungsende im Arbeitsspeicher. Neue Versuche nur mit demselben Serverzertifikat.',
                              )}
                        </small>
                      )}
                    </>
                  ) : (
                    <>
                      {tunnels.length > 0 && (
                        <label>
                          {t('Use an active SSH tunnel', 'Aktiven SSH-Tunnel verwenden')}
                          <select
                            value={forward ? forward.id : ''}
                            onChange={(e) => {
                              selectTunnel(e.target.value)
                              confirmVnc('')
                              const row = tunnels.find((r) => r.id === e.target.value)
                              if (row) patch({ host: row.bind_host, port: row.bind_port })
                            }}
                          >
                            <option value="">
                              {t('Choose a local forward', 'Lokale Weiterleitung auswählen')}
                            </option>
                            {tunnels.map((r) => (
                              <option key={r.id} value={r.id}>
                                {r.bind_host}:{r.bind_port} → {r.target_host}:{r.target_port}
                              </option>
                            ))}
                          </select>
                        </label>
                      )}
                      <div className="hint warning">
                        {t(
                          'VNC may expose your desktop or password. Prefer an SSH tunnel. Saved profiles keep only the address.',
                          'VNC kann Desktop oder Passwort unverschlüsselt übertragen. Nutze möglichst einen SSH-Tunnel. Profile speichern nur die Adresse.',
                        )}
                      </div>
                      {!!directVnc && (
                        <label className="check">
                          <input
                            type="checkbox"
                            checked={confirmedVnc === directVnc}
                            onChange={(e) => confirmVnc(e.target.checked ? directVnc : '')}
                          />
                          {t(
                            'I trust this network and want to connect directly',
                            'Ich vertraue diesem Netzwerk und möchte mich direkt verbinden',
                          )}
                        </label>
                      )}
                    </>
                  ))}
              </>
            )}
            {s.type === 'telnet' && (
              <div className="hint warning">
                {t('Telnet sends passwords in plain text.', 'Telnet überträgt auch Passwörter im Klartext.')}
              </div>
            )}
            {s.type === 'mosh' && (
              <div className="hint">
                {t(
                  'Mosh must be installed on both computers.',
                  'Benötigt Mosh auf diesem Rechner und dem Zielsystem.',
                )}
              </div>
            )}
            {s.type === 'x11' && (
              <div className="hint">
                {t(
                  'Starts a private X11 display in this tab. The server needs X11 forwarding and xauth.',
                  'Startet ein eigenes X11-Display in diesem Tab. Der Server benötigt X11-Weiterleitung und xauth.',
                )}
              </div>
            )}
          </>
        )}
        {mode !== 'edit' && (
          <label className="check">
            <input type="checkbox" checked={remember} onChange={(e) => rememberSet(e.target.checked)} />
            {saved
              ? t('Update profile', 'Profil aktualisieren')
              : t('Save as session', 'Als Sitzung speichern')}
          </label>
        )}
        {(remember || mode === 'edit') && (
          <>
            <label>
              Name
              <input
                value={name}
                placeholder={'host' in s ? s.host || t('e.g. Web server', 'z. B. Webserver') : names[s.type]}
                onChange={(e) => setName(e.target.value)}
              />
            </label>
            <div className="fields">
              <label>
                {t('Folder', 'Ordner')}
                <input
                  value={folder}
                  placeholder={t('e.g. Production/Web', 'z. B. Produktion/Web')}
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
            {t('Cancel', 'Abbrechen')}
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
              {t('Save', 'Speichern')}
            </button>
          )}
          {mode !== 'edit' && (
            <button type="submit" className="btn primary" disabled={busy}>
              {busy ? <Busy /> : <ArrowRight />}
              {external
                ? t('Open externally', 'Extern öffnen')
                : s.type === 'local_shell'
                  ? t('Start', 'Starten')
                  : t('Connect', 'Verbinden')}
            </button>
          )}
        </div>
      </form>
    </Modal>
  )
}

const importable = (item: api.ImportedSession) =>
  item.kind.type !== 'unknown' && !item.warnings?.includes('unsupported_protocol')
// Same folder and name can hide different hosts or authentication choices.
// Keep conflicts out of bulk selection. Native merge still performs exact deduplication.
function importConflicts(items: api.ImportedSession[], saved: api.SessionProfile[]) {
  const key = (row: { name: string; folder?: string }) =>
    JSON.stringify([(row.folder || '').split(/[\\/]/).filter(Boolean), row.name.trim()])
      .normalize('NFC')
      .toLowerCase()
  const counts = new Map<string, number>()
  for (const row of saved) counts.set(key(row), 1)
  for (const item of items) {
    if (!importable(item)) continue
    const id = key(item)
    counts.set(id, (counts.get(id) || 0) + 1)
  }
  return new Set(items.filter((item) => importable(item) && (counts.get(key(item)) || 0) > 1))
}

function importTarget(kind: api.ImportedSession['kind']) {
  if (kind.type === 'unknown') return ''
  if (kind.type === 'serial') return kind.port + ' · ' + kind.baud_rate + ' baud'
  const host = kind.host.includes(':') ? '[' + kind.host + ']' : kind.host
  return ('username' in kind && kind.username ? kind.username + '@' : '') + host + ':' + kind.port
}

function importWarning(item: api.ImportedSession, conflict: boolean) {
  if (!importable(item))
    return t('Skipped. Unsupported protocol.', 'Übersprungen. Dieses Protokoll wird nicht unterstützt.')
  const warnings = item.warnings || []
  const messages: string[] = []
  if (conflict)
    messages.push(
      t(
        'Same name in this folder. Selecting keeps both profiles and skips exact duplicates.',
        'Gleicher Name in diesem Ordner. Bei Auswahl bleiben beide Profile erhalten. Exakte Duplikate werden übersprungen.',
      ),
    )
  if (warnings.includes('omitted_fields'))
    messages.push(
      t(
        'Additional settings are omitted. Check the destination.',
        'Weitere Einstellungen entfallen. Prüfe das Ziel.',
      ),
    )
  const route = []
  if (warnings.includes('gateway')) route.push(t('gateway', 'Gateway'))
  if (warnings.includes('proxy')) route.push(t('proxy', 'Proxy'))
  if (warnings.includes('tls_tunnel')) route.push(t('TLS tunnel', 'TLS-Tunnel'))
  if (route.length) {
    const omitted =
      route.length === 1
        ? route[0]
        : route.slice(0, -1).join(', ') + t(' or ', ' oder ') + route[route.length - 1]
    messages.push(
      t(
        'This session will connect directly without a ' + omitted + '.',
        'Direktverbindung ohne ' + omitted + '.',
      ),
    )
  }
  if (warnings.includes('startup_command'))
    messages.push(t('The startup command will not run.', 'Der Startbefehl wird nicht ausgeführt.'))
  if (warnings.includes('identity_file'))
    messages.push(
      t(
        'The key path is omitted. Choose a private key when connecting.',
        'Der Schlüsselpfad entfällt. Wähle den privaten Schlüssel beim Verbinden aus.',
      ),
    )
  return (
    messages.join(' ') || t('Review this session before importing.', 'Prüfe diese Sitzung vor dem Import.')
  )
}

export function ImportDialog({ close, done }: { close: () => void; done: (n: number) => Promise<void> }) {
  const [items, setItems] = useState<api.ImportedSession[]>([]),
    [selected, setSelected] = useState(new Set<api.ImportedSession>()),
    [conflicts, setConflicts] = useState(new Set<api.ImportedSession>()),
    [backup, setBackup] = useState<{ content: string; count: number }>()
  const { busy, error, run } = useTask()
  const supported = items.filter(importable)
  const skipped = items.length - supported.length
  const clean = supported.filter((item) => !item.warnings?.length && !conflicts.has(item))
  const warned = supported.length - clean.length
  const cleanSelected = clean.filter((item) => selected.has(item)).length
  const toImport = supported.filter((item) => selected.has(item))
  function toggle(rows: api.ImportedSession[], checked: boolean) {
    setSelected((previous) => {
      const next = new Set(previous)
      for (const row of rows) {
        if (checked && importable(row)) next.add(row)
        else next.delete(row)
      }
      return next
    })
  }
  const parse = (file: File) =>
    run(async () => {
      setItems([])
      setConflicts(new Set())
      setSelected(new Set())
      setBackup(undefined)
      if (file.size > 16 * 1024 * 1024)
        throw Error(t('The file exceeds the 16 MB limit.', 'Die Datei ist größer als 16 MB.'))
      const bytes = await file.arrayBuffer()
      let content = ''
      try {
        content = new TextDecoder(new Uint8Array(bytes)[0] === 255 ? 'utf-16le' : 'utf-8', {
          fatal: true,
        }).decode(bytes)
      } catch {
        content = new TextDecoder('windows-1252').decode(bytes)
      }
      if (file.name.toLowerCase().endsWith('.json')) {
        let data: unknown
        try {
          data = JSON.parse(content)
        } catch {
          throw Error(t('This file contains invalid JSON.', 'Die Datei enthält ungültiges JSON.'))
        }
        if (!Array.isArray(data) || !data.length)
          throw Error(
            t(
              'No Alpine Ty sessions found in this file.',
              'Keine Alpine Ty-Sitzungen in der Datei gefunden.',
            ),
          )
        setBackup({ content, count: data.length })
        return
      }
      const format = file.name.toLowerCase().endsWith('.xml') ? 'xml' : 'auto'
      const [result, saved] = await Promise.all([
        api.invoke<api.ImportedSession[]>('import_sessions', { format, content }),
        api.sessionList(),
      ])
      if (!result.length)
        throw Error(
          t(
            'No supported sessions found in this file.',
            'Keine unterstützten Sitzungen in der Datei gefunden.',
          ),
        )
      const collisions = importConflicts(result, saved)
      setItems(result)
      setConflicts(collisions)
      setSelected(
        new Set(result.filter((item) => importable(item) && !item.warnings?.length && !collisions.has(item))),
      )
    })
  return (
    <Modal
      title={t('Import sessions', 'Sitzungen importieren')}
      icon={FileUp}
      close={close}
      wide={!!items.length}
    >
      <div className="stack">
        {!items.length && (
          <p>
            {t(
              'Import MobaXterm (.mxtsessions, .ini), PuTTY (.reg), OpenSSH (config), session XML (.xml) or an Alpine Ty backup (.json). Passwords are excluded.',
              'MobaXterm (.mxtsessions, .ini), PuTTY (.reg), OpenSSH (config), Sitzungs-XML (.xml) oder eine Alpine Ty-Sicherung (.json). Passwörter werden nicht übernommen.',
            )}
          </p>
        )}
        <label
          className={items.length ? 'filedrop import-replace' : 'filedrop'}
          onDrop={(e) => {
            e.preventDefault()
            const file = e.dataTransfer.files[0]
            if (file) parse(file)
          }}
          onDragOver={(e) => e.preventDefault()}
        >
          <FileUp size={items.length ? 16 : 24} />
          {items.length
            ? t('Choose another file', 'Andere Datei auswählen')
            : t('Choose a file or drop it here', 'Datei auswählen oder hier ablegen')}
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
        {backup && (
          <p>
            {backup.count === 1
              ? t('This backup contains one session.', 'Die Sicherung enthält eine Sitzung.')
              : t(
                  'This backup contains ' + backup.count + ' sessions.',
                  'Die Sicherung enthält ' + backup.count + ' Sitzungen.',
                )}{' '}
            {t('Existing profiles will be kept.', 'Vorhandene Profile bleiben erhalten.')}
          </p>
        )}
        {!!items.length && (
          <section className="import-preview" aria-label={t('Import preview', 'Importvorschau')}>
            <div className="import-summary" role="status">
              <strong>
                {toImport.length}/{supported.length} {t('selected', 'ausgewählt')}
              </strong>
              {warned > 0 && (
                <span className="warning">
                  {warned} {t('with warnings', 'mit Hinweisen')}
                </span>
              )}
              {skipped > 0 && (
                <span>
                  {skipped} {t('skipped', 'übersprungen')}
                </span>
              )}
            </div>
            {warned > 0 && (
              <p>
                {t(
                  'Review the warnings and select those sessions individually.',
                  'Prüfe die Hinweise und wähle diese Sitzungen einzeln aus.',
                )}
              </p>
            )}
            {supported.length > 0 && (
              <div className="import-actions">
                <label className="check">
                  <input
                    type="checkbox"
                    disabled={busy || !clean.length}
                    ref={(box) => {
                      if (box) box.indeterminate = cleanSelected > 0 && cleanSelected < clean.length
                    }}
                    checked={clean.length > 0 && cleanSelected === clean.length}
                    onChange={(e) => toggle(clean, e.target.checked)}
                  />
                  {warned
                    ? t('Select all without warnings', 'Alle ohne Hinweise auswählen')
                    : t('Select all', 'Alle auswählen')}
                </label>
                <button
                  className="textbutton"
                  disabled={busy || !toImport.length}
                  onClick={() => setSelected(new Set())}
                >
                  {t('Clear selection', 'Auswahl aufheben')}
                </button>
              </div>
            )}
            <ul className="import-rows">
              {items.map((item, i) => {
                const canSelect = importable(item)
                const conflict = conflicts.has(item)
                const warning = !canSelect || !!item.warnings?.length || conflict
                const details = (
                  <span className="import-details">
                    <span className="import-name">
                      <strong>
                        {item.folder ? item.folder + ' / ' : ''}
                        {item.name}
                      </strong>
                      {item.kind.type !== 'unknown' && <small>{names[item.kind.type]}</small>}
                    </span>
                    {canSelect && <code>{importTarget(item.kind)}</code>}
                    {warning && (
                      <span className={canSelect ? 'import-warning warning' : 'hint'}>
                        {canSelect && <TriangleAlert size={14} aria-hidden="true" />}
                        {importWarning(item, conflict)}
                      </span>
                    )}
                  </span>
                )
                return (
                  <li key={i}>
                    {canSelect ? (
                      <label>
                        <input
                          type="checkbox"
                          checked={selected.has(item)}
                          disabled={busy}
                          onChange={(e) => toggle([item], e.target.checked)}
                        />
                        {details}
                      </label>
                    ) : (
                      <div>
                        <CircleSlash size={15} aria-hidden="true" />
                        {details}
                      </div>
                    )}
                  </li>
                )
              })}
            </ul>
          </section>
        )}
        <Notice>{error}</Notice>
        <div className="bottom">
          <button className="btn" onClick={close}>
            {t('Cancel', 'Abbrechen')}
          </button>
          <button
            className="btn primary"
            disabled={!(toImport.length || backup) || busy}
            onClick={() =>
              run(async () => {
                await done(
                  backup
                    ? await api.invoke<number>('session_import_json', { content: backup.content })
                    : await api.sessionImportAdd(toImport),
                )
                close()
              })
            }
          >
            {busy ? <Busy /> : <Check />}
            {t('Import', 'Importieren')}
          </button>
        </div>
      </div>
    </Modal>
  )
}
