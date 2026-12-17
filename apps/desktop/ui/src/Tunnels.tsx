import { useEffect, useRef, useState } from 'react'
import { ArrowRight, Check, Copy, Plus, RefreshCw, Square, Terminal, Waypoints } from 'lucide-react'
import { tunnelClose, tunnelList, tunnelOpen, type Connection, type TunnelConfig } from './api'
import { Busy, Empty, IconBtn, Modal, Notice, PageHead, native, useTask } from './common'

function endpoint(host: string, port: number) {
  return (host.includes(':') ? '[' + host + ']' : host) + ':' + port
}

function available(tabs: Connection[]) {
  return tabs.flatMap(({ profile, backendId, state }) => {
    const s = profile.session
    if (!backendId || state !== 'connected' || (s.type !== 'ssh' && s.type !== 'sftp')) return []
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
  const missing = !sessions.some((item) => item.id === session)
  function submit(form: HTMLFormElement) {
    const values = new FormData(form)
    void run(async () => {
      const host = String(values.get('host'))
        .trim()
        .replace(/^\[([^\]]+)\]$/, '$1')
      if (!host || /[\s@\\/?#\[\]]/.test(host) || host.split(':').length === 2) {
        throw Error('Gib den Zielhost ohne Protokoll und Port an.')
      }
      await tunnelOpen(
        session,
        String(values.get('local')),
        Number(values.get('port')),
        host,
        Number(values.get('remote')),
      )
      created()
    })
  }
  return (
    <Modal
      title="Neuer SSH-Tunnel"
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
          SSH-Verbindung
          <select value={session} onChange={(event) => setSession(event.target.value)} required>
            {missing && (
              <option value={session} disabled>
                Sitzung beendet
              </option>
            )}
            {sessions.map((s) => (
              <option key={s.id} value={s.id}>
                {s.label}
              </option>
            ))}
          </select>
        </label>
        <div className="fields">
          <label style={{ flex: 2 }}>
            Lokale Adresse
            <select name="local">
              <option value="127.0.0.1">127.0.0.1 (IPv4)</option>
              <option value="::1">::1 (IPv6)</option>
            </select>
          </label>
          <label>
            Lokaler Port
            <input autoFocus name="port" required type="number" min={1} max={65535} placeholder="8080" />
          </label>
        </div>
        <div className="fields">
          <label style={{ flex: 2 }}>
            Zielhost
            <input name="host" required defaultValue="localhost" autoCapitalize="none" spellCheck={false} />
          </label>
          <label>
            Zielport
            <input name="remote" required type="number" min={1} max={65535} placeholder="80" />
          </label>
        </div>
        <div className="hint">
          Der lokale Port ist nur auf diesem Gerät erreichbar. Als Zielhost bezeichnet „localhost“ den
          SSH-Server.
        </div>
        <Notice>{missing ? 'Wähle eine aktive SSH-Verbindung aus.' : error}</Notice>
        <div className="bottom">
          <button className="btn" type="button" onClick={close} disabled={busy}>
            Abbrechen
          </button>
          <button className="btn primary" disabled={busy || missing}>
            {busy ? <Busy /> : <Waypoints />}Tunnel öffnen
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
      setError('Adresse konnte nicht kopiert werden.')
    }
  }
  return (
    <div className="page">
      <PageHead
        title="SSH-Tunnel"
        description="Lokale TCP-Ports über eine bestehende SSH-Verbindung weiterleiten."
      >
        {(native || sessionIds) && (
          <IconBtn title="Tunnel aktualisieren" disabled={loading} onClick={() => void refresh()}>
            {loading ? <Busy /> : <RefreshCw />}
          </IconBtn>
        )}
        {sessions.length > 0 ? (
          <button className="btn primary" onClick={() => setAdding(true)}>
            <Plus />
            Neuer Tunnel
          </button>
        ) : (
          <button className="btn primary" onClick={connect}>
            <Terminal />
            SSH verbinden
          </button>
        )}
      </PageHead>
      <Notice>{error}</Notice>
      {rows.length > 0 ? (
        <div className="list">
          {rows.map((row) => {
            const local = endpoint(row.bind_host, row.bind_port)
            const target = endpoint(row.target_host, row.target_port)
            const session = sessions.find((s) => s.id === row.ssh_session_id)
            return (
              <div key={row.id} className="row">
                <Waypoints className="mint" size={19} />
                <div className="grow" style={{ minWidth: 0 }}>
                  <div className="actions">
                    <code>{local}</code>
                    <IconBtn
                      title={copied === row.id ? 'Kopiert' : 'Lokale Adresse kopieren'}
                      onClick={() => void copy(row.id, local)}
                    >
                      {copied === row.id ? <Check /> : <Copy />}
                    </IconBtn>
                    <ArrowRight size={15} />
                    <code className="truncate" title={target}>
                      {target}
                    </code>
                  </div>
                  <small title={session?.label}>Über {session?.name || 'SSH'}</small>
                </div>
                <button
                  className="btn danger"
                  onClick={() => {
                    stop.setError('')
                    setStopping(row)
                  }}
                >
                  <Square />
                  Beenden
                </button>
              </div>
            )
          })}
        </div>
      ) : (
        !loading &&
        !error && (
          <Empty icon={Waypoints} title="Keine aktiven Tunnel">
            <p>
              {sessions.length > 0
                ? 'Ein Tunnel bleibt geöffnet, bis du ihn oder die zugehörige Sitzung beendest.'
                : 'Öffne zuerst eine SSH-Sitzung, um einen lokalen Port weiterzuleiten.'}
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
        <Modal title="Tunnel beenden?" close={() => setStopping(undefined)}>
          <div className="stack">
            <p>
              Alle Verbindungen über <code>{endpoint(stopping.bind_host, stopping.bind_port)}</code> werden
              getrennt. Die SSH-Sitzung bleibt geöffnet.
            </p>
            <Notice>{stop.error}</Notice>
            <div className="bottom">
              <button className="btn" onClick={() => setStopping(undefined)}>
                Abbrechen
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
                {stop.busy ? <Busy /> : <Square />}Tunnel beenden
              </button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  )
}
