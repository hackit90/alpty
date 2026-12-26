import { useEffect, useRef, useState, type DragEvent } from 'react'
import { Channel } from '@tauri-apps/api/core'
import {
  ArrowDownToLine,
  ArrowUpFromLine,
  Check,
  ChevronDown,
  ChevronUp,
  FolderDown,
  FolderUp,
  ListX,
  Upload,
  X,
} from 'lucide-react'
import { invoke, type SftpEntry } from './api'
import { IconBtn, Modal, Notice } from './common'
import { t, uiError } from './i18n'
import './Transfers.css'

type Selection =
  | { kind: 'upload' | 'uploadfolder' }
  | { kind: 'pane'; grant: string; download: boolean; names: string[]; folders: string[] }
  | { kind: 'download'; names: string[]; folders?: string[] }
  | { kind: 'drop'; files: File[] }
type Ticket = { verify?: boolean; id: string; name: string; folder?: boolean; parent?: string }
type Tree = { items: number; count: number | null; path: string }
type Progress = { verifying?: boolean; bytes: number; total: number | null; request: number; tree?: Tree }
type Job = Ticket & {
  directory: string
  download: boolean
  localLabel?: string
  file?: File
  running?: boolean
  cancelled?: boolean
}
type Row = Ticket & {
  verifying?: boolean
  download: boolean
  tree?: Tree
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
      if (row.verifying) return t('Checking SHA-256…', 'Prüfe SHA-256 …')
      if (row.folder && row.tree?.count == null) return t('Scanning…', 'Wird geprüft …')
      if (row.folder && row.tree && !row.total && row.tree.count)
        return Math.floor((100 * row.tree.items) / row.tree.count) + '%'
      return row.total ? Math.floor((100 * row.bytes) / row.total) + '%' : size(row.bytes)
    case 'cancelling':
      return t('Cancelling…', 'Wird abgebrochen…')
    case 'cancelled':
      return t('Cancelled', 'Abgebrochen')
    case 'failed':
      return t('Failed', 'Fehler')
    case 'done':
      return size(row.bytes) + (row.verify ? ' · SHA-256' : '')
  }
}

export function useTransfers(
  sshId: string,
  path: string,
  refresh: () => void,
  target: string,
  refreshLocal: (label: string) => void,
) {
  const [verify, setVerify] = useState(false)
  const verificationHint = t(
    'Verify each file before publishing. Uploads are read back over SFTP, doubling file traffic.',
    'Jede Datei vor der Freigabe prüfen. Uploads werden über SFTP zurückgelesen. Das verdoppelt den Datenverkehr.',
  )
  const [rows, setRows] = useState<Row[]>([])
  const [picking, setPicking] = useState(false)
  const [collapsed, setCollapsed] = useState(false)
  const [error, setError] = useState<unknown>()
  const [dragging, setDragging] = useState(false)
  // Keep picker results separate from pending. A running job may complete
  // while the confirmation dialog is open and must never start these tickets.
  const [review, setReview] = useState<Job[]>()
  const awaiting = useRef<Job[]>([])
  const [drop, setDrop] = useState<{ directory: string; files: File[] }>()
  // One queue per connected pane. Never retain a File after its transfer ends.
  const pending = useRef(new Map<string, Job>()).current
  const mounted = useRef(true)
  const current = useRef({ path, refresh, refreshLocal })
  current.current = { path, refresh, refreshLocal }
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
      for (const job of awaiting.current) void stop(job.id).catch(() => {})
      awaiting.current = []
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
    onProgress.onmessage = async ({ bytes, total, request, tree, verifying }) => {
      if (job.cancelled || !pending.has(id)) return
      const now = performance.now()
      if (!request || now - lastUpdate >= 80) {
        update(id, { bytes, total, tree, verifying })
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
      if (mounted.current && job.download && job.localLabel) current.current.refreshLocal(job.localLabel)
      if (mounted.current && !job.download && job.directory === current.current.path)
        current.current.refresh()
    } catch (err) {
      // A cancellation may race a failed copy or incomplete cleanup. Surface
      // the backend reason even when the user asked to stop the transfer.
      update(id, { status: job.cancelled ? 'cancelled' : 'failed', error: readError ?? err })
      if (job.folder && !job.download && mounted.current && job.directory === current.current.path)
        current.current.refresh()
    } finally {
      pending.delete(id)
      void runNext()
    }
  }

  function enqueue(jobs: Job[]) {
    for (const job of jobs) pending.set(job.id, job)
    setRows((items) => [
      ...items,
      ...jobs.map(({ id, download, name, folder, verify }): Row => ({
        verify,
        id,
        download,
        name,
        folder,
        bytes: 0,
        status: 'queued',
      })),
    ])
    setCollapsed(false)
    void runNext()
  }
  function finishReview(accept: boolean) {
    const jobs = awaiting.current
    awaiting.current = []
    setReview(undefined)
    if (accept) enqueue(jobs)
    else
      for (const job of jobs)
        void stop(job.id).catch((err) => {
          if (mounted.current) setError(err)
        })
  }

  async function prepare(selection: Selection, directory = path, localLabel?: string) {
    if (!directory || picking || awaiting.current.length) return
    setPicking(true)
    setError(undefined)
    const files = selection.kind === 'drop' ? selection.files : undefined
    try {
      const tickets = await invoke<Ticket[]>('sftp_prepare', {
        ...(verify ? { verify: true } : {}),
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
      const download = selection.kind === 'download' || (selection.kind === 'pane' && selection.download)
      const jobs = tickets.map((ticket, index) => ({
        ...ticket,
        directory,
        download,
        localLabel,
        file: files?.[index],
      }))
      if (localLabel || jobs.some((job) => job.folder)) {
        awaiting.current = jobs
        setReview(jobs)
      } else enqueue(jobs)
    } catch (err) {
      if (mounted.current) setError(err)
    } finally {
      if (mounted.current) setPicking(false)
    }
  }

  const busy = rows.filter(active).length
  const failed = rows.filter((row) => row.status === 'failed').length
  const cancelled = rows.filter((row) => row.status === 'cancelled').length
  const succeeded = rows.length - busy - failed - cancelled
  const dropProps = {
    'data-transferring': picking || review || busy > 0 ? 'true' : undefined,
    onDragOver(event: DragEvent<HTMLElement>) {
      if (!event.dataTransfer.types.includes('Files')) return
      event.preventDefault()
      const allowed = !!path && !picking && !review && !drop
      event.dataTransfer.dropEffect = allowed ? 'copy' : 'none'
      setDragging(allowed)
    },
    onDragLeave(event: DragEvent<HTMLElement>) {
      if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false)
    },
    onDrop(event: DragEvent<HTMLElement>) {
      event.preventDefault()
      setDragging(false)
      if (!path || picking || review || drop) return
      const { items, files } = event.dataTransfer
      if (Array.from(items).some((item) => item.webkitGetAsEntry?.()?.isDirectory)) {
        setError(
          uiError(
            'For folders, choose Upload folder in the toolbar.',
            'Für Ordner wähle oben „Ordner hochladen“.',
          ),
        )
      } else if (files.length) {
        setDrop({ directory: path, files: Array.from(files) })
      }
    },
  }

  const reviewingFolder = review?.some((job) => job.folder)
  const panel = (
    <>
      {review && (
        <Modal
          title={
            reviewingFolder
              ? review[0].download
                ? t('Confirm folder download', 'Ordnerdownload bestätigen')
                : t('Confirm folder upload', 'Ordnerupload bestätigen')
              : review[0].download
                ? t('Confirm download', 'Download bestätigen')
                : t('Confirm upload', 'Upload bestätigen')
          }
          icon={review[0].download ? FolderDown : FolderUp}
          close={() => finishReview(false)}
        >
          <div className="stack transfer-confirm">
            {verify && <small className="transfer-note">SHA-256 · {verificationHint}</small>}
            <div>
              <strong>
                {review[0].download
                  ? t('Download from', 'Herunterladen von')
                  : t('Upload to', 'Hochladen nach')}
              </strong>
              <div>
                <bdi>{target}</bdi> <bdi>{review[0].directory}</bdi>
              </div>
            </div>
            {(review[0].download || review[0].localLabel) && (
              <div>
                <strong>{t('Local folder', 'Lokaler Ordner')}</strong>
                <div>
                  <bdi>
                    {review[0].localLabel ||
                      review.find((job) => job.parent)?.parent ||
                      t('Selected folder', 'Ausgewählter Ordner')}
                  </bdi>
                </div>
              </div>
            )}
            <ul>
              {review.map((job) => (
                <li key={job.id}>
                  <bdi>{job.name}</bdi>
                  <small>{job.folder ? t('Folder', 'Ordner') : t('File', 'Datei')}</small>
                </li>
              ))}
            </ul>
            {reviewingFolder ? (
              <>
                <p>
                  {t(
                    'All subfolders and hidden files are included. A link or special file stops that folder. Existing items are never replaced or merged.',
                    'Alle Unterordner und versteckten Dateien sind enthalten. Ein Link oder eine Sonderdatei stoppt den betroffenen Ordner. Bestehende Einträge bleiben unverändert.',
                  )}
                </p>
                {!review[0].download && (
                  <small className="transfer-note">
                    {t(
                      'If the upload stops, the server keeps the partial folder. Check it before retrying.',
                      'Bei Abbruch bleibt der unvollständige Ordner auf dem Server. Prüfe ihn vor einem neuen Versuch.',
                    )}
                  </small>
                )}
                <small className="transfer-note">
                  {t(
                    'Up to 10,000 items, 64 levels and 1 TiB per folder.',
                    'Pro Ordner bis zu 10 000 Einträge, 64 Ebenen und 1 TiB.',
                  )}
                </small>
              </>
            ) : (
              <p>
                {t('Existing files will not be replaced.', 'Vorhandene Dateien werden nicht überschrieben.')}
              </p>
            )}
            <div className="bottom">
              <button className="btn" onClick={() => finishReview(false)}>
                {t('Cancel', 'Abbrechen')}
              </button>
              <button className="btn primary" onClick={() => finishReview(true)}>
                {review[0].download ? t('Download', 'Herunterladen') : t('Upload', 'Hochladen')} (
                {review.length})
              </button>
            </div>
          </div>
        </Modal>
      )}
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
            {verify && <small className="transfer-note">SHA-256 · {verificationHint}</small>}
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
                {succeeded}/{rows.length}
                {!!failed && (
                  <span className="transfer-failed">{t(` · ${failed} failed`, ` · ${failed} Fehler`)}</span>
                )}
                {!!cancelled && t(` · ${cancelled} cancelled`, ` · ${cancelled} abgebrochen`)}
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
                  {row.folder ? (
                    row.download ? (
                      <FolderDown size={15} aria-label={t('Download folder', 'Ordner herunterladen')} />
                    ) : (
                      <FolderUp size={15} aria-label={t('Upload folder', 'Ordner hochladen')} />
                    )
                  ) : row.download ? (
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
                      value={!row.verifying && row.total ? row.bytes : undefined}
                    />
                  )}
                  {row.tree && (
                    <small className="transfer-count">
                      <span>
                        {row.tree.items}
                        {row.tree.count !== null && ' / ' + row.tree.count} {t('items', 'Einträge')}
                      </span>
                      {row.status === 'running' && (
                        <bdi className="truncate" title={row.tree.path}>
                          {row.tree.path}
                        </bdi>
                      )}
                    </small>
                  )}
                  {row.error != null && <span role="alert">{String(row.error)}</span>}
                </div>
              ))}
            </div>
          )}
        </section>
      )}
    </>
  )
  return {
    verify,
    setVerify,
    verificationHint,
    picking,
    pane: (
      local: { grant: string; label: string },
      items: { name: string; is_dir: boolean }[],
      download: boolean,
    ) =>
      prepare(
        {
          kind: 'pane',
          grant: local.grant,
          download,
          names: items.map((item) => item.name),
          folders: items.filter((item) => item.is_dir).map((item) => item.name),
        },
        path,
        local.label,
      ),
    upload: () => prepare({ kind: 'upload' }),
    uploadFolder: () => prepare({ kind: 'uploadfolder' }),
    download: (items: SftpEntry[]) => {
      const folders = items.filter((item) => item.is_dir).map((item) => item.name)
      return prepare({
        kind: 'download',
        names: items.map((item) => item.name),
        ...(folders.length ? { folders } : {}),
      })
    },
    dropProps,
    panel,
  }
}
