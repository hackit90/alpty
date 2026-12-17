import { useState, useEffect, useRef } from 'react'
import {
  ArrowUp,
  Download,
  FilePenLine,
  Link2,
  Search,
  File,
  Folder,
  FolderPlus,
  FolderDown,
  FolderUp,
  Home,
  Pencil,
  Terminal,
  RefreshCw,
  Trash2,
  Upload,
} from 'lucide-react'
import * as api from './api'
import { Busy, IconBtn, Modal, Notice, useTask } from './common'
import { t, uiError } from './i18n'
import { useTransfers } from './Transfers'
import RemoteEditor from './RemoteEditor'

function bytes(n?: number) {
  if (n === undefined || n === null) return ''
  return n < 1024 ? n + ' B' : n < 1048576 ? (n / 1024).toFixed(1) + ' KB' : (n / 1048576).toFixed(1) + ' MB'
}

type Props = { hidden: boolean; id?: string; target: string; directory?: string; standalone: boolean }
export default function Files(props: Props) {
  const [editor, setEditor] = useState<string>()
  const [revision, refresh] = useState(0)
  return (
    <>
      {props.id && (
        <Browser {...props} key={props.id} id={props.id} revision={revision} editFile={setEditor} />
      )}
      {editor && (
        <RemoteEditor
          target={props.target}
          key={editor}
          id={props.id}
          path={editor}
          close={() => setEditor(undefined)}
          saved={() => refresh((n) => n + 1)}
        />
      )}
    </>
  )
}

function Browser({
  id,
  target,
  directory,
  standalone,
  hidden,
  editFile,
  revision,
}: Props & {
  id: string
  editFile: (path: string) => void
  revision: number
}) {
  const [filter, setFilter] = useState('')
  const [selected, select] = useState<string[]>([])
  const [follow, setFollow] = useState(false)
  const [path, setPath] = useState(''),
    [input, setInput] = useState(''),
    [entries, setEntries] = useState<api.SftpEntry[]>([])
  const [edit, setEdit] = useState<{
      mode: 'delete' | 'rename' | 'mkdir'
      item?: api.SftpEntry
    }>(),
    [name, setName] = useState('')
  const editLabel =
    edit?.mode === 'delete'
      ? t('Delete', 'Löschen')
      : edit?.mode === 'rename'
        ? t('Rename', 'Umbenennen')
        : t('New folder', 'Neuer Ordner')
  const action = useTask()
  const serial = useRef(0)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | Error>('')
  const navigating = useRef(false)
  const go = async (where?: string, background = false) => {
    // A completed upload must not cancel navigation or replace a path being typed.
    if (background && navigating.current) return
    navigating.current = !background
    const request = ++serial.current
    setBusy(true)
    setError('')
    try {
      const p = where || (await api.invoke<string>('sftp_home', { sshId: id }))
      if (request !== serial.current) return
      const items = await api.sftpList(id, p)
      if (request !== serial.current) return
      if (p !== path) setFilter('')
      if (p !== path) select([])
      else select((old) => old.filter((path) => items.some((item) => item.path === path)))
      setPath(p)
      if (!background) setInput(p)
      setEntries(items)
    } catch (e) {
      if (request === serial.current) setError(e instanceof Error ? e : String(e))
    } finally {
      if (request === serial.current) {
        navigating.current = false
        setBusy(false)
      }
    }
  }
  function navigate(dest?: string) {
    setFollow(false)
    void go(dest)
  }
  useEffect(() => {
    void go(path)
    return () => {
      serial.current++
    }
  }, [revision])
  // Coalesce rapid shell changes. Never move a dialog's destination.
  useEffect(() => {
    if (hidden || !follow || !directory || edit || path === directory) return
    const timer = setTimeout(() => void go(directory), 250)
    return () => clearTimeout(timer)
  }, [follow, directory, edit, path, hidden])
  const transfers = useTransfers(id, path, () => void go(path, true), target)
  const shown = filter
    ? entries.filter((item) => item.name.toLowerCase().includes(filter.toLowerCase()))
    : entries
  const download = entries.filter((item) => selected.includes(item.path))
  const change = () =>
    action.run(async () => {
      if (!edit) return
      if (edit.mode === 'delete') await api.sftpDelete(id, edit.item!.path)
      else {
        if (!name.trim() || ['.', '..'].includes(name) || name.includes('/'))
          throw uiError('Invalid file name.', 'Ungültiger Dateiname.')
        const next = path.replace(/\/$/, '') + '/' + name
        if (edit.item) await api.sftpRename(id, edit.item.path, next)
        else await api.sftpMkdir(id, next)
      }
      setEdit(undefined)
      go(path)
    })
  return (
    <aside hidden={hidden} {...transfers.dropProps} className={'files ' + (standalone ? 'solo' : '')}>
      <div className="filebar transfer-toolbar">
        <b>SFTP</b>
        {busy && <Busy />}
        <div className="grow" />
        {!standalone && (
          <IconBtn
            title={t('Follow terminal folder', 'Terminalordner folgen')}
            aria-pressed={follow}
            className={follow ? 'lit' : ''}
            onClick={() => setFollow(!follow)}
          >
            <Link2 />
          </IconBtn>
        )}
        {directory && (
          <IconBtn
            title={t('Go to terminal directory · ', 'Zum Terminalpfad · ') + directory}
            onClick={() => navigate(directory)}
          >
            <Terminal />
          </IconBtn>
        )}
        <IconBtn title={t('Home directory', 'Home')} onClick={() => navigate()}>
          <Home />
        </IconBtn>
        <IconBtn title={t('Refresh', 'Aktualisieren')} onClick={() => go(path)}>
          <RefreshCw />
        </IconBtn>
        <IconBtn
          title={t('New folder', 'Neuer Ordner')}
          disabled={!path || busy}
          onClick={() => {
            setName('')
            action.setError('')
            setEdit({ mode: 'mkdir' })
          }}
        >
          <FolderPlus />
        </IconBtn>
        <IconBtn
          title={t('Upload', 'Hochladen')}
          disabled={!path || busy || transfers.picking}
          onClick={transfers.upload}
        >
          <Upload />
        </IconBtn>
        <IconBtn
          title={t('Upload folder', 'Ordner hochladen')}
          disabled={!path || busy || transfers.picking}
          onClick={transfers.uploadFolder}
        >
          <FolderUp />
        </IconBtn>
      </div>
      <form
        className="filebar"
        onSubmit={(e) => {
          e.preventDefault()
          if (input.startsWith('/')) navigate(input.replace(/\/+$/, '') || '/')
          else setError(uiError('Enter an absolute path.', 'Absoluten Pfad eingeben.'))
        }}
      >
        <IconBtn
          title={t('Parent directory', 'Übergeordneter Ordner')}
          onClick={() => navigate(path.slice(0, path.lastIndexOf('/')) || '/')}
        >
          <ArrowUp />
        </IconBtn>
        <input aria-label={t('Path', 'Pfad')} value={input} onChange={(e) => setInput(e.target.value)} />
      </form>
      <div className="filebar filefilter">
        <Search size={15} />
        <input
          aria-label={t('Filter files', 'Dateien filtern')}
          type="search"
          placeholder={t('Filter files', 'Dateien filtern')}
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
        />
        {download.length > 0 && (
          <button
            type="button"
            className="btn primary"
            title={t('Download selected', 'Auswahl herunterladen')}
            aria-label={t('Download selected', 'Auswahl herunterladen')}
            disabled={busy || transfers.picking}
            onClick={() => transfers.download(download)}
          >
            <Download /> {download.length}
          </button>
        )}
      </div>
      {follow && !directory && (
        <small>
          {t('Waiting for the shell to report its folder (OSC 7).', 'Warte auf den Terminalpfad (OSC 7).')}
        </small>
      )}
      <Notice>{String(error).replace(/^Error: /, '')}</Notice>
      <div className="filelist">
        {shown.map((item) => (
          <div className="file" key={item.name}>
            <input
              type="checkbox"
              aria-label={t('Select ', 'Auswählen · ') + item.name}
              checked={selected.includes(item.path)}
              onChange={(e) =>
                select(e.target.checked ? [...selected, item.path] : selected.filter((p) => p !== item.path))
              }
            />
            <button
              className="filelink"
              disabled={busy || (!item.is_dir && transfers.picking)}
              title={
                item.is_dir
                  ? t(`Open ${item.name}`, `${item.name} öffnen`)
                  : t(`Download ${item.name}`, `${item.name} herunterladen`)
              }
              onClick={() => (item.is_dir ? navigate(item.path) : transfers.download([item]))}
            >
              {item.is_dir ? <Folder className="blue" /> : <File />}
              <span className="truncate">{item.name}</span>
            </button>
            <small>{!item.is_dir && bytes(item.size)}</small>
            {standalone && (
              <>
                <small className="permissions">
                  {item.permissions != null ? (item.permissions & 0o777).toString(8) : '–'}
                </small>
                <small className="mtime">
                  {item.modified ? new Date(item.modified * 1000).toLocaleString(t('en-US', 'de-CH')) : '–'}
                </small>
              </>
            )}
            {item.is_dir && standalone && <span className="file-spacer folder" />}
            {item.is_dir ? (
              <IconBtn
                title={t('Download folder', 'Ordner herunterladen')}
                disabled={busy || transfers.picking}
                onClick={() => transfers.download([item])}
              >
                <FolderDown />
              </IconBtn>
            ) : (
              <>
                <IconBtn
                  title={t('Edit file', 'Datei bearbeiten')}
                  disabled={busy}
                  onClick={() => editFile(item.path)}
                >
                  <FilePenLine />
                </IconBtn>
                <IconBtn
                  title={t('Download', 'Herunterladen')}
                  disabled={busy || transfers.picking}
                  onClick={() => transfers.download([item])}
                >
                  <Download />
                </IconBtn>
              </>
            )}
            <IconBtn
              title={t('Rename', 'Umbenennen')}
              disabled={busy}
              onClick={() => {
                setName(item.name)
                action.setError('')
                setEdit({ mode: 'rename', item })
              }}
            >
              <Pencil />
            </IconBtn>
            <IconBtn
              title={t('Delete', 'Löschen')}
              disabled={busy}
              onClick={() => {
                action.setError('')
                setEdit({ mode: 'delete', item })
              }}
            >
              <Trash2 />
            </IconBtn>
          </div>
        ))}
        {!!entries.length && !shown.length && <p>{t('No matching files', 'Keine passenden Dateien')}</p>}
        {!entries.length && path && !busy && <p>{t('Empty folder', 'Leerer Ordner')}</p>}
      </div>
      {transfers.panel}
      <small className="filecount">
        {shown.length} / {entries.length} · {t('Drop files to upload', 'Dateien zum Hochladen ablegen')}
      </small>
      {edit && (
        <Modal title={editLabel} close={() => setEdit(undefined)}>
          <form
            className="stack"
            onSubmit={(e) => {
              e.preventDefault()
              change()
            }}
          >
            {edit.mode === 'delete' ? (
              <p>
                {t(
                  `Permanently delete “${edit.item?.name}” from the server?`,
                  `„${edit.item?.name}“ auf dem Server unwiderruflich löschen?`,
                )}
              </p>
            ) : (
              <label>
                Name
                <input autoFocus required value={name} onChange={(e) => setName(e.target.value)} />
              </label>
            )}
            <Notice>{action.error}</Notice>
            <div className="bottom">
              <button type="button" className="btn" onClick={() => setEdit(undefined)}>
                {t('Cancel', 'Abbrechen')}
              </button>
              <button
                className={'btn ' + (edit.mode === 'delete' ? 'redbtn' : 'primary')}
                disabled={action.busy}
              >
                {editLabel}
              </button>
            </div>
          </form>
        </Modal>
      )}
    </aside>
  )
}
