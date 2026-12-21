import { useState } from 'react'
import { Copy } from 'lucide-react'
import { Modal, Notice } from './common'
import { t } from './i18n'
import './SshLog.css'

// Only client-owned event types and numeric metadata enter the log. Never
// append raw errors, challenges, connection details or terminal input/output.
const labels = {
  opening: () => t('Connecting', 'Verbindungsaufbau gestartet'),
  gateway: (n: number) => t('Check host key for jump host ', 'Hostschlüssel prüfen für Jump Host ') + n,
  key: () => t('Check destination host key', 'Hostschlüssel des Ziels prüfen'),
  accepted: () => t('Host key accepted', 'Hostschlüssel bestätigt'),
  rejected: () => t('Host key declined', 'Hostschlüssel abgelehnt'),
  blocked: () =>
    t('Host key review required. Reconnect stopped.', 'Hostschlüssel prüfen. Wiederverbindung gestoppt.'),
  challenge: () => t('Authentication prompt received', 'Anmeldeabfrage erhalten'),
  connected: () => t('Connected', 'Verbunden'),
  restored: () => t('Reconnected', 'Verbindung wiederhergestellt'),
  tunnelError: () =>
    t('Could not restore all tunnels', 'Tunnel konnten nicht vollständig wiederhergestellt werden'),
  failed: () => t('Connection attempt failed', 'Verbindungsversuch fehlgeschlagen'),
  io: () => t('Session interrupted', 'Sitzung unterbrochen'),
  lost: () => t('Transport connection lost', 'Transportverbindung verloren'),
  scheduled: (n: number) => t('Reconnect in ', 'Neuer Versuch in ') + n + ' s',
  retry: (n: number) => t('Reconnect attempt ', 'Verbindungsversuch ') + n + '/3',
  exhausted: () => t('Retry limit reached', 'Keine weiteren automatischen Versuche'),
  cancelled: () => t('Connection attempt cancelled', 'Verbindungsaufbau abgebrochen'),
  cancelledRetry: () => t('Automatic reconnect cancelled', 'Automatische Wiederverbindung abgebrochen'),
  exit: (n: number) => t('Session ended with exit code ', 'Sitzung beendet mit Exit-Code ') + n,
}
export type SshEvent = keyof typeof labels
type Entry = { at: number; action: SshEvent; value: number }

export function useSshLog(enabled: boolean) {
  const [events, setEvents] = useState<Entry[]>([])
  const log = (action: SshEvent, value = 0) => {
    if (!enabled) return
    const entry = { at: Date.now(), action, value: Number.isSafeInteger(value) ? value : 0 }
    setEvents((old) => [entry, ...old.slice(0, 99)])
  }
  return { events, log }
}

export const logTitle = () => t('Connection log', 'Verbindungsprotokoll')

export function SshLog({
  events,
  keepalive,
  close,
}: {
  events: Entry[]
  keepalive: number
  close: () => void
}) {
  const [copy, setCopy] = useState<'copied' | 'error'>()
  const interval = keepalive ? keepalive + ' s' : t('off', 'aus')
  const lines = events.map(({ at, action, value }) => ({
    time: new Date(at).toISOString(),
    text: labels[action](value),
  }))
  async function copyLog() {
    try {
      await navigator.clipboard.writeText(lines.map(({ time, text }) => time + '  ' + text).join('\n'))
      setCopy('copied')
    } catch {
      setCopy('error')
    }
  }
  return (
    <Modal title={logTitle()} close={close} wide>
      <div className="stack ssh-log">
        <p>
          {t('SSH keepalive', 'SSH-Keepalive')} · {interval}
        </p>
        <ol tabIndex={0} aria-label={t('Events, newest first', 'Ereignisse, neueste zuerst')}>
          {lines.map(({ time, text }, i) => (
            <li key={i}>
              <time dateTime={time} title={time}>
                {time.slice(11, 19)} UTC
              </time>
              <span>{text}</span>
            </li>
          ))}
        </ol>
        <small>
          {t(
            'Only the last 100 events of this session are kept, in memory.',
            'Die letzten 100 Ereignisse bleiben bis zum Ende dieser Sitzung im Arbeitsspeicher.',
          )}
        </small>
        {copy === 'error' && (
          <Notice>{t('Could not copy the log.', 'Protokoll konnte nicht kopiert werden.')}</Notice>
        )}
        <div className="bottom">
          <button className="btn" onClick={close}>
            {t('Close', 'Schließen')}
          </button>
          {copy === 'copied' && <span role="status">{t('Copied', 'Kopiert')}</span>}
          <button className="btn" onClick={copyLog}>
            <Copy />
            {t('Copy log', 'Protokoll kopieren')}
          </button>
        </div>
      </div>
    </Modal>
  )
}
