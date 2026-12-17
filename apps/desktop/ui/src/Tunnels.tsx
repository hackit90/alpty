import { useEffect, useRef, useState } from 'react'
import { ArrowRight, Check, Copy, Plus, RefreshCw, Square, Terminal, Waypoints } from 'lucide-react'
import {
  tunnelClose,
  tunnelList,
  tunnelOpen,
  type Connection,
  type TunnelConfig,
  type TunnelMode,
} from './api'
import { Busy, Empty, IconBtn, Modal, Notice, PageHead, native, useTask } from './common'
import { t, uiError } from './i18n'

function endpoint(host: string, port: number) {
  return (host.includes(':') ? '[' + host + ']' : host) + ':' + port
}

function available(tabs: Connection[]) {
  return tabs.flatMap(({ profile, backendId, state }) => {
    const s = profile.session
    if (!backendId || state !== 'connected' || (s.type !== 'ssh' && s.type !== 'sftp' && s.type !== 'x11'))
      return []
    return [
      {
        id: backendId,
        name: profile.name,
        label: profile.name + ' · ' + s.username + '@' + endpoint(s.host, s.port),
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

export default function Tunnels({ tabs, connect }: { tabs: Connection[]; connect: () => void }) {
  const sessions = available(tabs)
  const sessionIds = sessions.map((s) => s.id).join(',')
  const [rows, setRows] = useState<TunnelConfig[]>([])
  const [adding, setAdding] = useState(false)
  const [stopping, setStopping] = useState<TunnelConfig>()
  const [copied, setCopied] = useState('')
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  const version = useRef(0)
  const stop = useTask()

  async function refresh() {
    const request = ++version.current
    setLoading(true)
    setError('')
    try {
      const result = await tunnelList()
      if (request === version.current) setRows(result)
    } catch (e) {
      if (request === version.current) setError(String(e))
    } finally {
      if (request === version.current) setLoading(false)
    }
  }
  useEffect(() => {
    if (native || sessionIds) void refresh()
    return () => {
      version.current++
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
    } catch {
      setError(t('Could not copy the address.', 'Adresse konnte nicht kopiert werden.'))
    }
  }
  return (
    <div className="page">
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
          <button className="btn primary" onClick={connect}>
            <Terminal />
            {t('Connect via SSH', 'SSH verbinden')}
          </button>
        )}
      </PageHead>
      <Notice>{error}</Notice>
      {rows.length > 0 ? (
        <div className="list">
          {rows.map((row) => {
            const local = endpoint(row.bind_host, row.bind_port)
            const target =
              row.mode === 'dynamic' ? 'SOCKS5 · alpty' : endpoint(row.target_host, row.target_port)
            const session = sessions.find((s) => s.id === row.ssh_session_id)
            return (
              <div key={row.id} className="row">
                <Waypoints className="mint" size={19} />
                <div className="grow" style={{ minWidth: 0 }}>
                  <div className="actions">
                    <small>{row.mode === 'remote' ? t('Remote', 'Entfernt') : t('Local', 'Lokal')}</small>
                    <code>{local}</code>
                    <IconBtn
                      title={
                        copied === row.id ? t('Copied', 'Kopiert') : t('Copy address', 'Adresse kopieren')
                      }
                      onClick={() => void copy(row.id, local)}
                    >
                      {copied === row.id ? <Check /> : <Copy />}
                    </IconBtn>
                    <ArrowRight size={15} />
                    <code className="truncate" title={target}>
                      {target}
                    </code>
                  </div>
                  <small title={session?.label}>
                    {t('Via', 'Über')} {session?.name || 'SSH'}
                  </small>
                </div>
                <button
                  className="btn danger"
                  onClick={() => {
                    stop.setError('')
                    setStopping(row)
                  }}
                >
                  <Square />
                  {t('Close', 'Beenden')}
                </button>
              </div>
            )
          })}
        </div>
      ) : (
        !loading &&
        !error && (
          <Empty icon={Waypoints} title={t('No active tunnels', 'Keine aktiven Tunnel')}>
            <p>
              {sessions.length > 0
                ? t(
                    'A tunnel stays open until you close it or end its SSH session.',
                    'Ein Tunnel bleibt geöffnet, bis du ihn oder die zugehörige Sitzung beendest.',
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
      {stopping && (
        <Modal title={t('Close tunnel?', 'Tunnel beenden?')} close={() => setStopping(undefined)}>
          <div className="stack">
            <p>
              {t('This closes all connections through ', 'Alle Verbindungen über ')}
              <code>{endpoint(stopping.bind_host, stopping.bind_port)}</code>
              {t('. The SSH session stays open.', ' werden getrennt. Die SSH-Sitzung bleibt geöffnet.')}
            </p>
            <Notice>{stop.error}</Notice>
            <div className="bottom">
              <button className="btn" onClick={() => setStopping(undefined)}>
                {t('Cancel', 'Abbrechen')}
              </button>
              <button
                className="btn redbtn"
                disabled={stop.busy}
                onClick={() =>
                  void stop.run(async () => {
                    await tunnelClose(stopping.id)
                    setStopping(undefined)
                    await refresh()
                  })
                }
              >
                {stop.busy ? <Busy /> : <Square />}
                {t('Close tunnel', 'Tunnel beenden')}
              </button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  )
}
