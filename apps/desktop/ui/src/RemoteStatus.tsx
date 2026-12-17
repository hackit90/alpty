import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { Activity, Clock3, MemoryStick, RefreshCw } from 'lucide-react'
import { invoke } from './api'
import { Busy } from './common'
import { t } from './i18n'
import './RemoteStatus.css'

type Snapshot = {
  load: [number, number, number]
  used_kib: number
  total_kib: number
  uptime_secs: number
}

function subscribe(listener: () => void) {
  document.addEventListener('visibilitychange', listener)
  return () => document.removeEventListener('visibilitychange', listener)
}

function memory(kib: number) {
  const unit = Math.min(3, Math.floor(Math.log2(Math.max(1, kib)) / 10))
  const value = (kib / 1024 ** unit).toLocaleString(t('en-US', 'de-CH'), { maximumFractionDigits: 1 })
  return value + ' ' + ['KiB', 'MiB', 'GiB', 'TiB'][unit]
}

function uptime(seconds: number) {
  const days = Math.floor(seconds / 86400)
  const hours = Math.floor(seconds / 3600) % 24
  const minutes = Math.floor(seconds / 60) % 60
  if (days) return days + t('d ', ' T ') + hours + ' h'
  if (hours) return hours + ' h ' + minutes + ' min'
  return minutes ? minutes + ' min' : seconds + ' s'
}

function Metrics({ load, used_kib, total_kib, uptime_secs }: Snapshot) {
  const averages = load.map((n) => n.toFixed(2))
  const percent = Math.round((used_kib / total_kib) * 100) + '%'
  return (
    <>
      <span
        title={
          t('Load over 1, 5 and 15 minutes', 'Systemlast über 1, 5 und 15 Minuten') +
          ' · ' +
          averages.join(' / ')
        }
      >
        <Activity aria-hidden="true" />
        <span className="metric-label">{t('Load', 'Last')}</span>
        <b>
          {averages[0]}
          <span className="long-load"> {averages.slice(1).join(' ')}</span>
        </b>
      </span>
      <span title={t('RAM used', 'Belegter RAM') + ' · ' + percent}>
        <MemoryStick aria-hidden="true" />
        <span className="metric-label">RAM</span>
        <span className="ram-track" aria-hidden="true">
          <span style={{ width: percent }} />
        </span>
        <b>
          {memory(used_kib)} / {memory(total_kib)}
        </b>
      </span>
      <span title={t('Time since boot', 'Zeit seit dem Systemstart')}>
        <Clock3 aria-hidden="true" />
        <span className="metric-label">{t('Uptime', 'Laufzeit')}</span>
        <b>{uptime(uptime_secs)}</b>
      </span>
    </>
  )
}

export default function RemoteStatus({ id, visible }: { id?: string; visible: boolean }) {
  // A new SSH transport starts empty, even after an automatic reconnect.
  return id ? <Status key={id} id={id} visible={visible} /> : null
}

function Status({ id, visible }: { id: string; visible: boolean }) {
  const foreground = useSyncExternalStore(subscribe, () => !document.hidden)
  const [snapshot, setSnapshot] = useState<Snapshot>()
  const [failed, setFailed] = useState(false)
  const pending = useRef<Promise<Snapshot>>()
  useEffect(() => {
    setSnapshot(undefined)
    if (!visible || !foreground || failed) return
    let active = true
    let timer: number | undefined
    async function refresh() {
      // Reopening a hidden pane must not overlap its previous SFTP read.
      if (pending.current) await pending.current.catch(() => {})
      if (!active) return
      try {
        pending.current = invoke<Snapshot>('sftp_linux_status', { sshId: id })
        const result = await pending.current
        if (!active) return
        setSnapshot(result)
        // Schedule from completion so a slow server never builds up a queue.
        timer = window.setTimeout(refresh, 15000)
      } catch {
        if (active) setFailed(true)
      } finally {
        pending.current = undefined
      }
    }
    void refresh()
    return () => {
      active = false
      window.clearTimeout(timer)
    }
  }, [id, visible, foreground, failed])
  if (!visible) return null
  return (
    <div
      className="remote-status"
      role="group"
      aria-label={t('Linux status', 'Linux-Status')}
      title={t('Reads /proc over SFTP every 15 seconds', 'Liest /proc alle 15 Sekunden über SFTP')}
    >
      {failed ? (
        <>
          <span role="status">
            {t('Linux status unavailable over SFTP.', 'Linux-Status über SFTP nicht verfügbar.')}
          </span>
          <button type="button" onClick={() => setFailed(false)}>
            <RefreshCw />
            {t('Retry', 'Erneut versuchen')}
          </button>
        </>
      ) : snapshot ? (
        <Metrics {...snapshot} />
      ) : (
        <span>
          <Busy />
          {t('Reading Linux status…', 'Linux-Status wird abgerufen …')}
        </span>
      )}
    </div>
  )
}
