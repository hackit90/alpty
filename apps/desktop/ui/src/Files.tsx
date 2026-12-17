import { useState, useEffect } from 'react'
import {
  ArrowUp,
  Download,
  File,
  Folder,
  FolderPlus,
  Home,
  Pencil,
  Terminal,
  RefreshCw,
  Trash2,
  Upload,
} from 'lucide-react'
import * as api from './api'
import { Busy, IconBtn, Modal, Notice, useTask } from './common'
function bytes(n?: number) {
  if (n === undefined || n === null) return ''
  return n < 1024 ? n + ' B' : n < 1048576 ? (n / 1024).toFixed(1) + ' KB' : (n / 1048576).toFixed(1) + ' MB'
}
export default function Files({
  directory,
  id,
  standalone,
  notify,
}: {
  directory?: string
  id: string
  standalone: boolean
  notify: (s: string) => void
}) {
  const [path, setPath] = useState(''),
    [input, setInput] = useState(''),
    [entries, setEntries] = useState<api.SftpEntry[]>([])
  const [edit, setEdit] = useState<{
      mode: 'Löschen' | 'Umbenennen' | 'Neuer Ordner'
      item?: api.SftpEntry
    }>(),
    [name, setName] = useState('')
  const load = useTask(),
    action = useTask()
  async function refresh(where?: string) {
    const p = where || (await api.invoke<string>('sftp_home', { sshId: id }))
    const items = await api.sftpList(id, p)
    setPath(p)
    setInput(p)
    setEntries(items)
  }
  const go = (where?: string) => load.run(() => refresh(where))
  useEffect(() => {
    go()
  }, [id])
  const transfer = (file?: api.SftpEntry) =>
    load.run(async () => {
      const count = await api.invoke<number | null>(file ? 'sftp_download' : 'sftp_upload', {
        sshId: id,
        path: file?.path || path,
      })
      if (count !== null) {
        notify(bytes(count) + ' übertragen.')
        if (!file) await refresh(path)
      }
    })
  const change = () =>
    action.run(async () => {
      if (!edit) return
      if (edit.mode === 'Löschen') await api.sftpDelete(id, edit.item!.path)
      else {
        if (!name.trim() || ['.', '..'].includes(name) || name.includes('/'))
          throw Error('Ungültiger Dateiname.')
        const next = path.replace(/\/$/, '') + '/' + name
        if (edit.item) await api.sftpRename(id, edit.item.path, next)
        else await api.sftpMkdir(id, next)
      }
      setEdit(undefined)
      go(path)
    })
  return (
    <aside className={'files ' + (standalone ? 'solo' : '')}>
      <div className="filebar">
        <b>SFTP</b>
        {load.busy && <Busy />}
        <div className="grow" />
        {directory && (
          <IconBtn title={'Zum Terminalpfad · ' + directory} onClick={() => go(directory)}>
            <Terminal />
          </IconBtn>
        )}
        <IconBtn title="Home" onClick={() => go()}>
          <Home />
        </IconBtn>
        <IconBtn title="Aktualisieren" onClick={() => go(path)}>
          <RefreshCw />
        </IconBtn>
        <IconBtn
          title="Neuer Ordner"
          disabled={!path}
          onClick={() => {
            setName('')
            action.setError('')
            setEdit({ mode: 'Neuer Ordner' })
          }}
        >
          <FolderPlus />
        </IconBtn>
        <IconBtn title="Hochladen" disabled={!path || load.busy} onClick={() => transfer()}>
          <Upload />
        </IconBtn>
      </div>
      <form
        className="filebar"
        onSubmit={(e) => {
          e.preventDefault()
          if (input.startsWith('/')) go(input.replace(/\/+$/, '') || '/')
          else load.setError('Absoluten Pfad eingeben.')
        }}
      >
        <IconBtn
          title="Übergeordneter Ordner"
          onClick={() => go(path.slice(0, path.lastIndexOf('/')) || '/')}
        >
          <ArrowUp />
        </IconBtn>
        <input aria-label="Pfad" value={input} onChange={(e) => setInput(e.target.value)} />
      </form>
      <Notice>{load.error}</Notice>
      <div className="filelist">
        {entries.map((item) => (
          <div className="file" key={item.name}>
            <button
              className="filelink"
              disabled={load.busy}
              title={item.name + (item.is_dir ? ' öffnen' : ' herunterladen')}
              onClick={() => (item.is_dir ? go(item.path) : transfer(item))}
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
                  {item.modified ? new Date(item.modified * 1000).toLocaleString('de-CH') : '–'}
                </small>
              </>
            )}
            {!item.is_dir && (
              <IconBtn title="Herunterladen" onClick={() => transfer(item)}>
                <Download />
              </IconBtn>
            )}
            <IconBtn
              title="Umbenennen"
              onClick={() => {
                setName(item.name)
                action.setError('')
                setEdit({ mode: 'Umbenennen', item })
              }}
            >
              <Pencil />
            </IconBtn>
            <IconBtn
              title="Löschen"
              onClick={() => {
                action.setError('')
                setEdit({ mode: 'Löschen', item })
              }}
            >
              <Trash2 />
            </IconBtn>
          </div>
        ))}
        {!entries.length && path && !load.busy && <p>Leerer Ordner</p>}
      </div>
      {edit && (
        <Modal title={edit.mode} close={() => setEdit(undefined)}>
          <form
            className="stack"
            onSubmit={(e) => {
              e.preventDefault()
              change()
            }}
          >
            {edit.mode === 'Löschen' ? (
              <p>„{edit.item?.name}“ auf dem Server unwiderruflich löschen?</p>
            ) : (
              <label>
                Name
                <input autoFocus required value={name} onChange={(e) => setName(e.target.value)} />
              </label>
            )}
            <Notice>{action.error}</Notice>
            <div className="bottom">
              <button type="button" className="btn" onClick={() => setEdit(undefined)}>
                Abbrechen
              </button>
              <button
                className={'btn ' + (edit.mode === 'Löschen' ? 'redbtn' : 'primary')}
                disabled={action.busy}
              >
                {edit.mode}
              </button>
            </div>
          </form>
        </Modal>
      )}
    </aside>
  )
}
