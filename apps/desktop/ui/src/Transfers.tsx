import { useEffect, useRef, useState, type DragEvent } from 'react'
import { Channel } from '@tauri-apps/api/core'
import {
  ArrowDownToLine,
  ArrowUpFromLine,
  Check,
  ChevronDown,
  ChevronUp,
  ListX,
  Upload,
  X,
} from 'lucide-react'
import { invoke, type SftpEntry } from './api'
import { IconBtn, Modal, Notice } from './common'
import { t, uiError } from './i18n'
import './Transfers.css'

type Selection = { kind: 'upload' } | { kind: 'download'; names: string[] } | { kind: 'drop'; files: File[] }
type Ticket = { id: string; name: string }
type Progress = { bytes: number; total: number | null; request: number }
type Job = Ticket & {
  directory: string
  download: boolean
  file?: File
  running?: boolean
  cancelled?: boolean
}
type Row = Ticket & {
  download: boolean
  status: 'queued' | 'running' | 'cancelling' | 'cancelled' | 'done' | 'failed'
  bytes: number
  total?: number | null
  error?: unknown
}

const active = (row: Row) => ['queued', 'running', 'cancelling'].includes(row.status)
const stop = (id: string) => invoke<void>('sftp_transfer_cancel', { id })

function size(bytes: number) {
  const unit = Math.min(4, Math.floor(Math.log2(Math.max(1, bytes)) / 10))
  return (
    (bytes / 1024 ** unit).toLocaleString(t('en-US', 'de-CH'), { maximumFractionDigits: 1 }) +
    ' ' +
    ['B', 'KiB', 'MiB', 'GiB', 'TiB'][unit]
  )
}

function status(row: Row) {
  switch (row.status) {
    case 'queued':
      return t('Queued', 'Wartet')
    case 'running':
      return row.total ? Math.floor((100 * row.bytes) / row.total) + '%' : size(row.bytes)
    case 'cancelling':
      return t('Cancelling…', 'Wird abgebrochen…')
    case 'cancelled':
      return t('Cancelled', 'Abgebrochen')
    case 'failed':
      return t('Failed', 'Fehler')
    case 'done':
      return size(row.bytes)
  }
}

export function useTransfers(sshId: string, path: string, refresh: () => void, target?: string) {
  const [rows, setRows] = useState<Row[]>([])
  const [picking, setPicking] = useState(false)
  const [collapsed, setCollapsed] = useState(false)
  const [error, setError] = useState<unknown>()
  const [dragging, setDragging] = useState(false)
  const [drop, setDrop] = useState<{ directory: string; files: File[] }>()
  // One queue per connected pane. Never retain a File after its transfer ends.
  const pending = useRef(new Map<string, Job>()).current
  const mounted = useRef(true)
  const current = useRef({ path, refresh })
  current.current = { path, refresh }
  const running = rows.find((row) => row.status === 'running')?.id
  const runningRow = useRef<HTMLDivElement>(null)

  useEffect(() => {
    runningRow.current?.scrollIntoView({ block: 'nearest' })
  }, [running, collapsed])

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      for (const job of pending.values()) {
        job.cancelled = true
        void stop(job.id).catch(() => {})
      }
      pending.clear()
    }
  }, [sshId, pending])

  function update(id: string, change: Partial<Row>) {
    if (mounted.current) setRows((items) => items.map((row) => (row.id === id ? { ...row, ...change } : row)))
  }

  function cancel(id: string) {
    const job = pending.get(id)
    if (!job || job.cancelled) return
    job.cancelled = true
    if (!job.running) pending.delete(id)
    update(id, { status: job.running ? 'cancelling' : 'cancelled' })
    void stop(id).catch((err) => {
      if (mounted.current) setError(err)
    })
  }

  async function runNext() {
    const job: Job | undefined = pending.values().next().value
    if (!job || job.running) return
    const { id, file } = job
    job.running = true
    update(id, { status: 'running' })
    let readError: unknown
    let lastUpdate = -Infinity
    const onProgress = new Channel<Progress>()
    onProgress.onmessage = async ({ bytes, total, request }) => {
      if (job.cancelled || !pending.has(id)) return
      const now = performance.now()
      if (!request || now - lastUpdate >= 80) {
        update(id, { bytes, total })
        lastUpdate = now
      }
      if (!request || !file) return
      try {
        // Rust requests exactly one slice at a time, providing backpressure
        // even for very large files and slow connections.
        const chunk = await file.slice(bytes, bytes + request).arrayBuffer()
        if (!job.cancelled && pending.has(id)) {
          await invoke('sftp_transfer_chunk', chunk, { headers: { 'x-transfer-id': id } })
        }
      } catch (err) {
        if (job.cancelled || !pending.has(id)) return
        readError = err
        void stop(id).catch(() => {})
      }
    }
    try {
      const bytes = await invoke<number>('sftp_transfer', { id, onProgress })
      update(id, { status: 'done', bytes, total: bytes })
      if (mounted.current && !job.download && job.directory === current.current.path)
        current.current.refresh()
    } catch (err) {
      update(id, job.cancelled ? { status: 'cancelled' } : { status: 'failed', error: readError ?? err })
    } finally {
      pending.delete(id)
      void runNext()
    }
  }

  async function prepare(selection: Selection, directory = path) {
    if (!directory || picking) return
    setPicking(true)
    setError(undefined)
    const files = selection.kind === 'drop' ? selection.files : undefined
    try {
      const tickets = await invoke<Ticket[]>('sftp_prepare', {
        sshId,
        path: directory,
        selection: files
          ? { kind: 'drop', files: files.map(({ name, size }) => ({ name, size })) }
          : selection,
      })
      if (!mounted.current) {
        for (const ticket of tickets) void stop(ticket.id).catch(() => {})
        return
      }
      if (!tickets.length) return
      const download = selection.kind === 'download'
      tickets.forEach((ticket, index) => {
        pending.set(ticket.id, { ...ticket, directory, download, file: files?.[index] })
      })
      setRows((items) => [
        ...items,
        ...tickets.map((ticket): Row => ({ ...ticket, download, bytes: 0, status: 'queued' })),
      ])
      setCollapsed(false)
      void runNext()
    } catch (err) {
      if (mounted.current) setError(err)
    } finally {
      if (mounted.current) setPicking(false)
    }
  }

  const busy = rows.filter(active).length
  const dropProps = {
    'data-transferring': picking || busy > 0 ? 'true' : undefined,
    onDragOver(event: DragEvent<HTMLElement>) {
      if (!event.dataTransfer.types.includes('Files')) return
      event.preventDefault()
      const allowed = !!path && !picking && !drop
      event.dataTransfer.dropEffect = allowed ? 'copy' : 'none'
      setDragging(allowed)
    },
    onDragLeave(event: DragEvent<HTMLElement>) {
      if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false)
    },
    onDrop(event: DragEvent<HTMLElement>) {
      event.preventDefault()
      setDragging(false)
      if (!path || picking || drop) return
      const { items, files } = event.dataTransfer
      if (Array.from(items).some((item) => item.webkitGetAsEntry?.()?.isDirectory)) {
        setError(
          uiError(
            'Drop files only. Folders cannot be uploaded.',
            'Bitte nur Dateien ablegen. Ordner können nicht hochgeladen werden.',
          ),
        )
      } else if (files.length) {
        setDrop({ directory: path, files: Array.from(files) })
      }
    },
  }

  const panel = (
    <>
      {dragging && (
        <div className="transfer-drop">
          <Upload size={24} />
          <strong>{t('Drop files to upload', 'Dateien zum Hochladen ablegen')}</strong>
          <bdi>{path}</bdi>
        </div>
      )}
      {drop && (
        <Modal
          title={t('Confirm upload', 'Upload bestätigen')}
          icon={Upload}
          close={() => setDrop(undefined)}
        >
          <div className="stack transfer-confirm">
            <div>
              <strong>{t('Upload to', 'Hochladen nach')}</strong>
              <div>
                <bdi>{target}</bdi> <bdi>{drop.directory}</bdi>
              </div>
            </div>
            <ul>
              {drop.files.map((file, index) => (
                <li key={index}>
                  <bdi>{file.name}</bdi>
                  <small>{size(file.size)}</small>
                </li>
              ))}
            </ul>
            <p>
              {t('Existing files will not be replaced.', 'Vorhandene Dateien werden nicht überschrieben.')}
            </p>
            <div className="bottom">
              <button className="btn" onClick={() => setDrop(undefined)}>
                {t('Cancel', 'Abbrechen')}
              </button>
              <button
                className="btn primary"
                onClick={() => {
                  setDrop(undefined)
                  void prepare({ kind: 'drop', files: drop.files }, drop.directory)
                }}
              >
                {t('Upload', 'Hochladen')} ({drop.files.length})
              </button>
            </div>
          </div>
        </Modal>
      )}
      {error != null && (
        <Notice>
          {String(error)}{' '}
          <IconBtn title={t('Dismiss', 'Schließen')} onClick={() => setError(undefined)}>
            <X />
          </IconBtn>
        </Notice>
      )}
      {rows.length > 0 && (
        <section className="transfers" aria-label={t('Transfers', 'Übertragungen')}>
          <div className="transfer-heading">
            <button aria-expanded={!collapsed} onClick={() => setCollapsed(!collapsed)}>
              {collapsed ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
              <span className="truncate">{t('Transfers', 'Übertragungen')}</span>
              <small aria-live="polite">
                {rows.length - busy}/{rows.length}
              </small>
            </button>
            {busy > 0 && (
              <IconBtn
                title={t('Cancel all transfers', 'Alle Übertragungen abbrechen')}
                onClick={() => {
                  for (const id of pending.keys()) cancel(id)
                }}
              >
                <ListX />
              </IconBtn>
            )}
            {busy < rows.length && (
              <IconBtn
                title={t('Clear finished transfers', 'Beendete Übertragungen entfernen')}
                onClick={() => setRows((items) => items.filter(active))}
              >
                <X />
              </IconBtn>
            )}
          </div>
          {!collapsed && (
            <div className="transfer-list">
              {rows.map((row) => (
                <div
                  key={row.id}
                  ref={row.id === running ? runningRow : undefined}
                  className={'transfer-row ' + row.status}
                >
                  {row.download ? (
                    <ArrowDownToLine size={15} aria-label={t('Download', 'Herunterladen')} />
                  ) : (
                    <ArrowUpFromLine size={15} aria-label={t('Upload', 'Hochladen')} />
                  )}
                  <bdi title={row.name} className="truncate">
                    {row.name}
                  </bdi>
                  <small>{status(row)}</small>
                  {active(row) && (
                    <IconBtn
                      title={t('Cancel ', 'Abbrechen · ') + row.name}
                      disabled={row.status === 'cancelling'}
                      onClick={() => cancel(row.id)}
                    >
                      <X />
                    </IconBtn>
                  )}
                  {row.status === 'done' && <Check size={15} aria-label={t('Completed', 'Abgeschlossen')} />}
                  {row.status === 'running' && (
                    <progress
                      aria-label={row.name}
                      max={row.total || 1}
                      value={row.total ? row.bytes : undefined}
                    />
                  )}
                  {row.status === 'failed' && <span role="alert">{String(row.error)}</span>}
                </div>
              ))}
            </div>
          )}
        </section>
      )}
    </>
  )
  return {
    picking,
    upload: () => prepare({ kind: 'upload' }),
    download: (items: SftpEntry[]) =>
      prepare({ kind: 'download', names: items.filter((item) => !item.is_dir).map((item) => item.name) }),
    dropProps,
    panel,
  }
}
