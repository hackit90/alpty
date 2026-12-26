import { useEffect, useRef, useState } from 'react'
import {
  ArrowRight,
  Bookmark,
  Check,
  Copy,
  Play,
  Plus,
  RefreshCw,
  Square,
  Terminal,
  Trash2,
  Waypoints,
} from 'lucide-react'
import {
  invoke,
  tunnelClose,
  tunnelList,
  tunnelOpen,
  type Connection,
  type SessionProfile,
  type TunnelConfig,
  type TunnelMode,
} from './api'
import { Busy, Empty, IconBtn, Modal, Notice, PageHead, native, useTask } from './common'
import { t, uiError } from './i18n'
import { tabTitle } from './profiles'
import './Tunnels.css'

function endpoint(host: string, port: number) {
  return (host.includes(':') ? '[' + host + ']' : host) + ':' + port
}

function available(tabs: Connection[]) {
  return tabs.flatMap((tab) => {
    const { profile, backendId, state } = tab
    const s = profile.session
    if (!backendId || state !== 'connected' || (s.type !== 'ssh' && s.type !== 'sftp' && s.type !== 'x11'))
      return []
    return [
      {
        id: backendId,
        profileId: profile.id,
        name: tabTitle(tab),
        label: tabTitle(tab) + ' · ' + s.username + '@' + endpoint(s.host, s.port),
      },
    ]
  })
}

function AddTunnel({
  sessions,
  close,
  created,
}: {
  sessions: ReturnType<typeof available>
  close: () => void
  created: () => void
}) {
  const [session, setSession] = useState(sessions[0]?.id || '')
  const { busy, error, run } = useTask()
  const [mode, setMode] = useState<TunnelMode>('local')
  const remote = mode === 'remote'
  const dynamic = mode === 'dynamic'
  const missing = !sessions.some((item) => item.id === session)
  function submit(form: HTMLFormElement) {
    const values = new FormData(form)
    void run(async () => {
      const host = dynamic
        ? ''
        : String(values.get('host'))
            .trim()
            .replace(/^\[([^\]]+)\]$/, '$1')
      if (!dynamic && (!host || /[\s@\\/?#\[\]]/.test(host) || host.split(':').length === 2)) {
        throw uiError(
          'Enter the destination host without the protocol or port.',
          'Gib den Zielhost ohne Protokoll und Port an.',
        )
      }
      await tunnelOpen(
        session,
        String(values.get('local')),
        Number(values.get('port')),
        host,
        dynamic ? 0 : Number(values.get('remote')),
        mode,
        dynamic ? String(values.get('password')) : undefined,
      )
      created()
    })
  }
  return (
    <Modal
      title={t('New SSH tunnel', 'Neuer SSH-Tunnel')}
      icon={Waypoints}
      close={() => {
        if (!busy) close()
      }}
    >
      <form
        className="stack"
        onSubmit={(event) => {
          event.preventDefault()
          submit(event.currentTarget)
        }}
      >
        <label>
          {t('SSH connection', 'SSH-Verbindung')}
          <select value={session} onChange={(event) => setSession(event.target.value)} required>
            {missing && (
              <option value={session} disabled>
                {t('Session ended', 'Sitzung beendet')}
              </option>
            )}
            {sessions.map((s) => (
              <option key={s.id} value={s.id}>
                {s.label}
              </option>
            ))}
          </select>
        </label>
        <label>
          {t('Forwarding', 'Weiterleitung')}
          <select value={mode} onChange={(e) => setMode(e.target.value as TunnelMode)}>
            <option value="local">
              {t('Local · this device → server', 'Lokal · dieses Gerät → Server')}
            </option>
            <option value="remote">
              {t('Remote · server → this device', 'Entfernt · Server → dieses Gerät')}
            </option>
            <option value="dynamic">{t('Dynamic · SOCKS5', 'Dynamisch · SOCKS5')}</option>
          </select>
        </label>
        <div className="fields">
          <label style={{ flex: 2 }}>
            {remote ? t('Server address', 'Serveradresse') : t('Local address', 'Lokale Adresse')}
            <select name="local">
              <option value="127.0.0.1">127.0.0.1 (IPv4)</option>
              <option value="::1">::1 (IPv6)</option>
            </select>
          </label>
          <label>
            {remote ? t('Server port', 'Serverport') : t('Local port', 'Lokaler Port')}
            <input
              autoFocus
              name="port"
              required
              type="number"
              min={remote ? 0 : 1}
              max={65535}
              placeholder="8080"
            />
          </label>
        </div>
        {dynamic ? (
          <label>
            {t('SOCKS5 password', 'SOCKS5-Passwort')}
            <input
              type="password"
              name="password"
              autoComplete="off"
              minLength={12}
              maxLength={255}
              required
            />
          </label>
        ) : (
          <div className="fields">
            <label style={{ flex: 2 }}>
              {t('Destination host', 'Zielhost')}
              <input name="host" required defaultValue="localhost" autoCapitalize="none" spellCheck={false} />
            </label>
            <label>
              {t('Destination port', 'Zielport')}
              <input name="remote" required type="number" min={1} max={65535} placeholder="80" />
            </label>
          </div>
        )}
        <div className="hint">
          {dynamic
            ? t(
                'Local SOCKS5, TCP only. Use username “alpty” and a unique password of 12–255 bytes. The password is discarded when the tunnel closes.',
                'Lokales SOCKS5, nur TCP. Verwende „alpty“ und ein eigenes Passwort mit 12–255 Bytes. Das Passwort wird beim Schließen verworfen.',
              )
            : remote
              ? t(
                  'A port on the SSH server forwards to localhost on this device. Use port 0 for automatic allocation. Other users on that server may reach it.',
                  'Ein Port auf dem SSH-Server leitet an localhost auf diesem Gerät weiter. Port 0 wählt automatisch. Auch andere Benutzer auf dem Server können darauf zugreifen.',
                )
              : t(
                  'Only this device can reach the local port. Use “localhost” as the destination to reach the SSH server itself.',
                  'Der lokale Port ist nur auf diesem Gerät erreichbar. Als Zielhost bezeichnet „localhost“ den SSH-Server.',
                )}
        </div>
        <Notice>
          {missing ? t('Choose an active SSH connection.', 'Wähle eine aktive SSH-Verbindung aus.') : error}
        </Notice>
        <div className="bottom">
          <button className="btn" type="button" onClick={close} disabled={busy}>
            {t('Cancel', 'Abbrechen')}
          </button>
          <button className="btn primary" disabled={busy || missing}>
            {busy ? <Busy /> : <Waypoints />}
            {t('Open tunnel', 'Tunnel öffnen')}
          </button>
        </div>
      </form>
    </Modal>
  )
}

type Saved = Pick<TunnelConfig, 'mode' | 'bind_host' | 'bind_port' | 'target_host' | 'target_port' | 'id'> & {
  profile_id: string
  restore: boolean
  route: { username: string; endpoint: string }[]
}

type Action =
  | { kind: 'save' | 'stop'; row: TunnelConfig; profileId?: string }
  | { kind: 'start' | 'forget'; row: Saved; profileId: string }

function target(row: Saved | TunnelConfig) {
  return row.mode === 'dynamic' ? 'SOCKS5 · alpty' : endpoint(row.target_host, row.target_port)
}

function listener(row: Saved | TunnelConfig) {
  return row.bind_port
    ? endpoint(row.bind_host, row.bind_port)
    : row.bind_host + ' · ' + t('Auto', 'Automatisch')
}

function route(row: Saved) {
  return row.route.map((peer) => peer.username + '@' + peer.endpoint).join(' → ')
}

function amount(n: number) {
  const unit = n < 1024 ? 0 : n < 1024 ** 2 ? 1 : n < 1024 ** 3 ? 2 : 3
  return (n / 1024 ** unit).toFixed(unit ? 1 : 0) + ' ' + ['B', 'KiB', 'MiB', 'GiB'][unit]
}

function TunnelAction({
  action,
  sessions,
  done,
  close,
}: {
  action: Action
  sessions: ReturnType<typeof available>
  done: () => void
  close: () => void
}) {
  const { kind, row } = action
  const { busy, error, run } = useTask()
  const candidates = sessions.filter((s) => s.profileId === action.profileId)
  const [sshId, setSshId] = useState(candidates[0]?.id || '')
  const missing = kind === 'start' && !candidates.some((s) => s.id === sshId)
  const destructive = kind === 'stop' || kind === 'forget'
  const title = {
    save: t('Save tunnel', 'Tunnel speichern'),
    start: t('Open saved tunnel', 'Gespeicherten Tunnel öffnen'),
    stop: t('Close tunnel', 'Tunnel beenden'),
    forget: t('Delete saved tunnel', 'Gespeicherten Tunnel löschen'),
  }[kind]
  const dynamic = row.mode === 'dynamic'
  function submit(form: HTMLFormElement) {
    const fields = new FormData(form)
    void run(async () => {
      switch (action.kind) {
        case 'save':
          await invoke('tunnel_save', {
            sshId: action.row.ssh_session_id,
            tunnelId: row.id,
            restore: fields.has('restore'),
          })
          break
        case 'stop':
          await tunnelClose(row.id)
          break
        case 'start':
          await invoke('tunnel_start', {
            id: row.id,
            sshId,
            socksPassword: dynamic ? String(fields.get('password')) : undefined,
          })
          break
        case 'forget':
          await invoke('tunnel_forget', { id: row.id })
          break
      }
      done()
    })
  }
  return (
    <Modal
      title={title}
      icon={Waypoints}
      close={() => {
        if (!busy) close()
      }}
    >
      <form
        className="stack"
        onSubmit={(e) => {
          e.preventDefault()
          submit(e.currentTarget)
        }}
      >
        <code className="tunnel-path">
          {listener(row)} → {target(row)}
        </code>
        {'route' in row && <small className="tunnel-path">{route(row)}</small>}
        {kind === 'stop' && (
          <p>
            {t(
              'This closes all connections through this tunnel. The SSH session stays open.',
              'Alle Verbindungen über diesen Tunnel werden getrennt. Die SSH-Sitzung bleibt geöffnet.',
            )}
          </p>
        )}
        {kind === 'forget' && (
          <p>{t('The SSH profile stays in your library.', 'Das SSH-Profil bleibt in deiner Bibliothek.')}</p>
        )}
        {kind === 'save' && (
          <>
            <p>
              {t(
                'Save the addresses and ports on this device for the current SSH profile. New sessions always start with this tunnel closed.',
                'Adressen und Ports lokal für dieses SSH-Profil speichern. In neuen Sitzungen bleibt der Tunnel zunächst geschlossen.',
              )}
            </p>
            {dynamic ? (
              <small>
                {t(
                  'You will need a new SOCKS5 password each time you open this tunnel.',
                  'Beim Öffnen des Tunnels legst du jedes Mal ein neues SOCKS5-Passwort fest.',
                )}
              </small>
            ) : (
              <label className="check">
                <input name="restore" type="checkbox" />
                {t(
                  'Restore after automatic SSH reconnect in this tab',
                  'Bei automatischer SSH-Wiederverbindung in diesem Tab wiederherstellen',
                )}
              </label>
            )}
          </>
        )}
        {kind === 'start' && (
          <>
            <label>
              {t('SSH connection', 'SSH-Verbindung')}
              <select required value={sshId} onChange={(e) => setSshId(e.target.value)}>
                {missing && (
                  <option value={sshId} disabled>
                    {t('Session ended', 'Sitzung beendet')}
                  </option>
                )}
                {candidates.map((s) => (
                  <option value={s.id} key={s.id}>
                    {s.label}
                  </option>
                ))}
              </select>
            </label>
            {dynamic && (
              <label>
                {t('SOCKS5 password', 'SOCKS5-Passwort')}
                <input
                  name="password"
                  type="password"
                  autoComplete="off"
                  required
                  minLength={12}
                  maxLength={255}
                />
                <small>
                  {t(
                    'Use username “alpty” and a unique password of 12–255 bytes.',
                    'Nutze „alpty“ mit einem eigenen Passwort von 12–255 Bytes.',
                  )}
                </small>
              </label>
            )}
            {'restore' in row && row.restore && (
              <small>
                {t(
                  'Restores after automatic SSH reconnect in this tab.',
                  'Wird bei automatischer SSH-Wiederverbindung in diesem Tab wiederhergestellt.',
                )}
              </small>
            )}
          </>
        )}
        {(kind === 'start' || kind === 'save') && row.mode === 'remote' && (
          <div className="hint warning">
            {t(
              'Other users on the SSH server may reach the forwarded local service.',
              'Andere Benutzer des SSH-Servers können den weitergeleiteten lokalen Dienst erreichen.',
            )}
          </div>
        )}
        <Notice>
          {missing ? t('Choose an active SSH connection.', 'Wähle eine aktive SSH-Verbindung aus.') : error}
        </Notice>
        <div className="bottom">
          <button className="btn" type="button" onClick={close} disabled={busy}>
            {t('Cancel', 'Abbrechen')}
          </button>
          <button
            className={'btn ' + (destructive ? 'redbtn' : 'primary')}
            type="submit"
            disabled={busy || missing}
          >
            {busy && <Busy />}
            {title}
          </button>
        </div>
      </form>
    </Modal>
  )
}

export default function Tunnels({
  tabs,
  profiles,
  connect,
}: {
  tabs: Connection[]
  profiles: SessionProfile[]
  connect: (profile?: SessionProfile) => void
}) {
  const sessions = available(tabs)
  const sessionIds = sessions.map((s) => s.id).join(',')
  const [rows, setRows] = useState<TunnelConfig[]>([])
  const [saved, setSaved] = useState<Saved[]>([])
  const [adding, setAdding] = useState(false)
  const [action, setAction] = useState<Action>()
  const [copied, setCopied] = useState('')
  const [copyError, setCopyError] = useState('')
  const [liveError, setLiveError] = useState('')
  const [savedError, setSavedError] = useState('')
  const [loading, setLoading] = useState(false)
  const version = useRef(0)
  const pending = useRef(false)

  async function refresh(poll = false) {
    if (poll && (pending.current || document.hidden)) return
    const request = ++version.current
    pending.current = true
    if (!poll) setLoading(true)
    try {
      const [active, presets] = await Promise.allSettled([
        tunnelList(),
        poll ? Promise.resolve(undefined) : invoke<Saved[]>('tunnel_saved'),
      ])
      if (request !== version.current) return
      if (active.status === 'fulfilled') {
        setRows(active.value)
        setLiveError('')
      } else setLiveError(String(active.reason))
      if (!poll) {
        if (presets.status === 'fulfilled') {
          setSaved(presets.value || [])
          setSavedError('')
        } else setSavedError(String(presets.reason))
      }
    } finally {
      if (request === version.current) {
        pending.current = false
        setLoading(false)
      }
    }
  }
  useEffect(() => {
    if (native || sessionIds) void refresh()
    const timer = sessionIds ? window.setInterval(() => void refresh(true), 1000) : undefined
    return () => {
      version.current++
      window.clearInterval(timer)
    }
  }, [sessionIds])
  useEffect(() => {
    if (!copied) return
    const timer = window.setTimeout(() => setCopied(''), 1800)
    return () => window.clearTimeout(timer)
  }, [copied])
  async function copy(id: string, address: string) {
    try {
      await navigator.clipboard.writeText(address)
      setCopied(id)
      setCopyError('')
    } catch {
      setCopyError(t('Could not copy the address.', 'Adresse konnte nicht kopiert werden.'))
    }
  }
  const stopped = saved.filter((item) => !rows.some((row) => row.saved_id === item.id))
  const items = [...rows, ...stopped]
  return (
    <div className="page tunnel-page">
      <PageHead
        title={t('SSH tunnels', 'SSH-Tunnel')}
        description={t(
          'Forward a port locally or remotely, or start a local SOCKS5 proxy.',
          'Lokale und entfernte Ports weiterleiten oder einen lokalen SOCKS5-Proxy starten.',
        )}
      >
        {(native || sessionIds) && (
          <IconBtn
            title={t('Refresh tunnels', 'Tunnel aktualisieren')}
            disabled={loading}
            onClick={() => void refresh()}
          >
            {loading ? <Busy /> : <RefreshCw />}
          </IconBtn>
        )}
        {sessions.length > 0 ? (
          <button className="btn primary" onClick={() => setAdding(true)}>
            <Plus />
            {t('New tunnel', 'Neuer Tunnel')}
          </button>
        ) : (
          <button className="btn primary" onClick={() => connect()}>
            <Terminal />
            {t('Connect via SSH', 'SSH verbinden')}
          </button>
        )}
      </PageHead>
      <Notice>{liveError || savedError || copyError}</Notice>
      {items.length > 0 ? (
        <div className="list">
          {items.map((row) => {
            const active = 'ssh_session_id' in row
            const session = active ? sessions.find((s) => s.id === row.ssh_session_id) : undefined
            const preset = active ? saved.find((item) => item.id === row.saved_id) : row
            const profile = profiles.find((p) => p.id === (preset?.profile_id ?? session?.profileId))
            const ready = profile && sessions.some((s) => s.profileId === profile.id)
            const label = session?.name || profile?.name || t('Profile removed', 'Profil entfernt')
            const local = listener(row)
            const destination = target(row)
            return (
              <div key={row.id} className="row tunnel-row">
                <div className="tunnel-info grow">
                  <div className="actions">
                    <small className={active ? 'mint' : ''}>
                      {active ? t('Open', 'Offen') : t('Closed', 'Geschlossen')}
                    </small>
                    <small>{row.mode === 'remote' ? t('Remote', 'Entfernt') : t('Local', 'Lokal')}</small>
                    <code>{local}</code>
                    {active && (
                      <IconBtn
                        title={
                          copied === row.id ? t('Copied', 'Kopiert') : t('Copy address', 'Adresse kopieren')
                        }
                        onClick={() => void copy(row.id, local)}
                      >
                        {copied === row.id ? <Check /> : <Copy />}
                      </IconBtn>
                    )}
                    <ArrowRight size={15} />
                    <code className="truncate" title={destination}>
                      {destination}
                    </code>
                  </div>
                  <small className="truncate" title={preset ? route(preset) : session?.label}>
                    {t('Via', 'Über')} {label}
                    {preset &&
                      ' · ' +
                        (preset.restore
                          ? t('Restore on reconnect', 'Bei Wiederverbindung öffnen')
                          : t('Saved', 'Gespeichert'))}
                  </small>
                </div>
                {active && (
                  <div className="tunnel-traffic">
                    <small title={t('To destination', 'Zum Ziel') + ' · ' + (row.bytes_forward ?? 0) + ' B'}>
                      → {amount(row.bytes_forward ?? 0)}
                    </small>
                    <small
                      title={t('To listener', 'Zum Eingangsport') + ' · ' + (row.bytes_return ?? 0) + ' B'}
                    >
                      ← {amount(row.bytes_return ?? 0)}
                    </small>
                  </div>
                )}
                <div className="actions">
                  {active ? (
                    <>
                      {!row.saved_id && profile && (
                        <IconBtn
                          title={t('Save tunnel', 'Tunnel speichern')}
                          onClick={() => setAction({ kind: 'save', row, profileId: profile.id })}
                        >
                          <Bookmark />
                        </IconBtn>
                      )}
                      <button className="btn danger" onClick={() => setAction({ kind: 'stop', row })}>
                        <Square />
                        {t('Close', 'Beenden')}
                      </button>
                    </>
                  ) : (
                    <>
                      <IconBtn
                        title={t('Delete saved tunnel', 'Gespeicherten Tunnel löschen')}
                        onClick={() => setAction({ kind: 'forget', row, profileId: row.profile_id })}
                      >
                        <Trash2 />
                      </IconBtn>
                      {ready ? (
                        <button
                          className="btn"
                          onClick={() => setAction({ kind: 'start', row, profileId: row.profile_id })}
                        >
                          <Play />
                          {t('Open', 'Öffnen')}
                        </button>
                      ) : (
                        profile && (
                          <button className="btn" onClick={() => connect(profile)}>
                            <Terminal />
                            {t('Connect', 'Verbinden')}
                          </button>
                        )
                      )}
                    </>
                  )}
                </div>
              </div>
            )
          })}
        </div>
      ) : (
        !loading &&
        !liveError &&
        !savedError && (
          <Empty icon={Waypoints} title={t('No active tunnels', 'Keine aktiven Tunnel')}>
            <p>
              {sessions.length > 0
                ? t(
                    'Open a tunnel on a saved SSH session to bookmark it here.',
                    'Öffne einen Tunnel in einer gespeicherten SSH-Sitzung, um ihn hier zu speichern.',
                  )
                : t(
                    'Open an SSH session to forward a local port.',
                    'Öffne zuerst eine SSH-Sitzung, um einen lokalen Port weiterzuleiten.',
                  )}
            </p>
          </Empty>
        )
      )}
      {adding && (
        <AddTunnel
          sessions={sessions}
          close={() => setAdding(false)}
          created={() => {
            setAdding(false)
            void refresh()
          }}
        />
      )}
      {action && (
        <TunnelAction
          action={action}
          sessions={sessions}
          close={() => setAction(undefined)}
          done={() => {
            setAction(undefined)
            void refresh()
          }}
        />
      )}
    </div>
  )
}
