import { useState } from 'react'
import {
  Activity,
  ArrowRight,
  Check,
  CircleX,
  Globe,
  Network as NetworkIcon,
  Play,
  RefreshCw,
  Route,
  Search,
} from 'lucide-react'
import * as api from './api'
import { Busy, Empty, Notice, PageHead, native, useTask } from './common'
import { t, uiError } from './i18n'

const diagnosticTools = () => ({
  ping: {
    name: t('TCP ping', 'TCP-Ping'),
    icon: Activity,
    hint: t(
      'Measure how long it takes to connect to the specified TCP port in four attempts.',
      'Misst viermal, wie lange der Verbindungsaufbau zum angegebenen TCP-Port dauert.',
    ),
  },
  dns: {
    name: 'DNS',
    icon: Globe,
    hint: t(
      'Look up the selected record type using the system DNS resolver.',
      'Fragt den gewählten Eintrag beim DNS-Resolver des Systems ab.',
    ),
  },
  trace: {
    name: 'Traceroute',
    icon: Route,
    hint: t(
      'Trace the route to the destination. Some routers may not respond.',
      'Zeigt die Stationen auf dem Weg zum Ziel. Manche Router antworten nicht.',
    ),
  },
  whois: {
    name: 'Whois',
    icon: Search,
    hint: t(
      'Look up public registration details for a domain or IP address.',
      'Ruft die öffentlichen Registrierungsdaten einer Domain oder IP-Adresse ab.',
    ),
  },
  netstat: {
    name: 'Netstat',
    icon: NetworkIcon,
    hint: t(
      'Show TCP connections and listening ports on this device.',
      'Zeigt die TCP-Verbindungen und offenen TCP-Listener auf diesem Rechner.',
    ),
  },
})
type Tool = keyof ReturnType<typeof diagnosticTools>
type Result =
  | { tool: 'ping'; data: api.TcpPingResult }
  | { tool: 'dns'; data: api.DnsLookupResult }
  | { tool: 'trace'; data: api.TracerouteHop[]; target: string }
  | { tool: 'whois'; data: string; target: string }
  | { tool: 'netstat'; data: api.NetstatEntry[] }

const ms = (n: number) =>
  n === 0 ? '< 1 ms' : n.toLocaleString(t('en-US', 'de-CH'), { maximumFractionDigits: 3 }) + ' ms'

function Results({ result }: { result: Result }) {
  const [filter, setFilter] = useState('')
  switch (result.tool) {
    case 'ping': {
      const { host, port, success_count, attempts, avg_ms } = result.data
      return (
        <>
          <div className="actions">
            <b className="grow truncate">
              {host} · Port {port}
            </b>
            <span>
              {t(
                `${success_count} of ${attempts.length} successful`,
                `${success_count} von ${attempts.length} erfolgreich`,
              )}
            </span>
            {avg_ms !== null && <b>Ø {ms(avg_ms)}</b>}
          </div>
          <div className="list">
            {attempts.map((rtt, i) => (
              <div className="row" key={i}>
                {rtt === null ? (
                  <CircleX className="danger" size={16} />
                ) : (
                  <Check className="mint" size={16} />
                )}
                <span className="grow">
                  {t('Attempt', 'Versuch')} {i + 1}
                </span>
                <code>{rtt === null ? t('Connection failed', 'Keine Verbindung') : ms(rtt)}</code>
              </div>
            ))}
          </div>
        </>
      )
    }
    case 'dns': {
      const { host, record_type, records } = result.data
      return (
        <>
          <b>
            {host} · {record_type}
          </b>
          {records.length ? (
            <div className="list">
              {records.map((item, i) => (
                <div className="row" key={i}>
                  <b>{item.record_type}</b>
                  <code className="grow" style={{ overflowWrap: 'anywhere' }}>
                    {item.value}
                  </code>
                  <small>TTL {item.ttl} s</small>
                </div>
              ))}
            </div>
          ) : (
            <p>{t('No matching DNS records found.', 'Keine passenden DNS-Einträge gefunden.')}</p>
          )}
        </>
      )
    }
    case 'trace':
      return (
        <>
          <b>
            {t('Route to', 'Route zu')} {result.target}
          </b>
          {result.data.length ? (
            <div className="list">
              {result.data.map(({ hop, ip, host, rtt_ms }, i) => (
                <div className="row" key={i}>
                  <small>{hop}</small>
                  <span className="grow truncate" title={host || ip}>
                    {host || ip || t('No response', 'Keine Antwort')}
                  </span>
                  {host && ip && host !== ip && <code>{ip}</code>}
                  <code>{rtt_ms == null ? '—' : ms(rtt_ms)}</code>
                </div>
              ))}
            </div>
          ) : (
            <p>{t('No hops reported.', 'Keine Stationen gemeldet.')}</p>
          )}
        </>
      )
    case 'whois':
      return (
        <>
          <b>
            {t('Whois for', 'Whois für')} {result.target}
          </b>
          <div className="list">
            <pre
              style={{
                whiteSpace: 'pre-wrap',
                overflowWrap: 'anywhere',
                margin: 16,
              }}
            >
              {result.data.trim() ||
                t('No registration details available.', 'Keine Registrierungsdaten verfügbar.')}
            </pre>
          </div>
        </>
      )
    case 'netstat': {
      const visible = result.data.filter((item) =>
        [item.proto, item.local_addr, item.foreign_addr, item.state]
          .join(' ')
          .toLowerCase()
          .includes(filter.trim().toLowerCase()),
      )
      return (
        <>
          <div className="fields end">
            <label>
              {t('Filter results', 'Ergebnisse filtern')}
              <input
                type="search"
                placeholder={t('Address, port or status', 'Adresse, Port oder Status')}
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
              />
            </label>
            <span>
              {visible.length} {t('of', 'von')} {result.data.length}
            </span>
          </div>
          {visible.length ? (
            <div className="list">
              <div className="row">
                <small className="grow">{t('Local', 'Lokal')}</small>
                <small className="grow">{t('Remote', 'Gegenstelle')}</small>
                <small style={{ width: 108 }}>Status</small>
              </div>
              {visible.map((row, i) => (
                <div className="row" key={i}>
                  <code className="grow truncate" title={row.local_addr}>
                    {row.local_addr}
                  </code>
                  <ArrowRight size={14} />
                  <code className="grow truncate" title={row.foreign_addr}>
                    {row.foreign_addr}
                  </code>
                  <small style={{ width: 108 }}>{row.state || '—'}</small>
                </div>
              ))}
            </div>
          ) : (
            <p>
              {filter
                ? t('No matches.', 'Keine Treffer.')
                : t('No TCP connections found.', 'Keine TCP-Verbindungen gefunden.')}
            </p>
          )}
        </>
      )
    }
  }
}

export default function Network() {
  const [tool, setTool] = useState<Tool>('ping')
  const [target, setTarget] = useState('')
  const [port, setPort] = useState('22')
  const [record, setRecord] = useState('A')
  const [result, setResult] = useState<Result>()
  const { busy, error, setError, run } = useTask()
  const tools = diagnosticTools()
  const current = tools[tool]
  const local = tool === 'netstat'
  const start = () =>
    run(async () => {
      setResult(undefined)
      const host = target.trim()
      if (!native)
        throw uiError(
          'Network diagnostics are available in the desktop app.',
          'Die Netzwerkdiagnose ist in der Desktop-App verfügbar.',
        )
      if (!local && (!host || /^-|[\s/@?#\\]/.test(host)))
        throw uiError(
          'Enter a single hostname or IP address.',
          'Bitte einen einzelnen Hostnamen oder eine IP-Adresse eingeben.',
        )
      switch (tool) {
        case 'ping':
          setResult({
            tool,
            data: await api.tcpPing(host, Number(port), 4, 2000),
          })
          break
        case 'dns':
          setResult({ tool, data: await api.dnsLookup(host, record) })
          break
        case 'whois':
          setResult({ tool, target: host, data: await api.whois(host) })
          break
        case 'trace':
          setResult({ tool, target: host, data: await api.traceroute(host) })
          break
        case 'netstat':
          setResult({ tool, data: await api.netstat() })
          break
      }
    })
  return (
    <div className="page">
      <PageHead
        title={t('Network', 'Netzwerk')}
        description={t(
          'Test connections and troubleshoot network issues.',
          'Verbindungen prüfen und Netzwerkprobleme eingrenzen.',
        )}
      />
      <div className="stack">
        <div className="segments" role="group" aria-label={t('Diagnostic tool', 'Diagnosewerkzeug')}>
          {(Object.keys(tools) as Tool[]).map((id) => {
            const { name, icon: Icon } = tools[id]
            return (
              <button
                key={id}
                disabled={busy}
                aria-pressed={tool === id}
                className={tool === id ? 'active' : ''}
                onClick={() => {
                  if (tool === id) return
                  setTool(id)
                  setResult(undefined)
                  setError('')
                }}
              >
                <Icon size={15} />
                {name}
              </button>
            )
          })}
        </div>
        <form
          className="fields end"
          onSubmit={(event) => {
            event.preventDefault()
            void start()
          }}
        >
          {local ? (
            <span className="grow">{t('Local TCP connections', 'Lokale TCP-Verbindungen')}</span>
          ) : (
            <label style={{ flex: 3 }}>
              {tool === 'whois' || tool === 'dns'
                ? t('Domain or IP address', 'Domain oder IP-Adresse')
                : t('Host or IP address', 'Host oder IP-Adresse')}
              <input
                required
                spellCheck={false}
                autoCapitalize="none"
                autoComplete="off"
                value={target}
                disabled={busy}
                maxLength={254}
                placeholder={tool === 'whois' || tool === 'dns' ? 'example.org' : 'server.example.org'}
                onChange={(e) => setTarget(e.target.value)}
              />
            </label>
          )}
          {tool === 'ping' && (
            <label>
              Port
              <input
                type="number"
                min={1}
                max={65535}
                required
                disabled={busy}
                value={port}
                onChange={(e) => setPort(e.target.value)}
              />
            </label>
          )}
          {tool === 'dns' && (
            <label>
              {t('Record type', 'Eintragstyp')}
              <select value={record} disabled={busy} onChange={(e) => setRecord(e.target.value)}>
                {['A', 'AAAA', 'CNAME', 'MX', 'NS', 'PTR', 'SOA', 'TXT'].map((r) => (
                  <option key={r}>{r}</option>
                ))}
              </select>
            </label>
          )}
          <button type="submit" disabled={busy || (!local && !target.trim())} className="btn primary">
            {busy ? <Busy /> : local ? <RefreshCw /> : <Play />}
            {busy
              ? t('Running…', 'Läuft …')
              : local
                ? result
                  ? t('Refresh', 'Aktualisieren')
                  : t('Show', 'Anzeigen')
                : t('Run', 'Starten')}
          </button>
        </form>
        <Notice>{error}</Notice>
        {busy && (
          <div className="hint" role="status">
            {t(`Running ${current.name}…`, `${current.name} läuft …`)}
          </div>
        )}
        {result ? (
          <Results result={result} />
        ) : (
          !busy &&
          !error && (
            <Empty title={current.name} icon={current.icon}>
              <p>{current.hint}</p>
            </Empty>
          )
        )}
      </div>
    </div>
  )
}
