import { useState, useEffect, useRef } from 'react'
import {
  ArrowUp,
  ChevronUp,
  ChevronDown,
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
  Laptop,
  ShieldCheck,
  X,
  Pencil,
  Terminal,
  RefreshCw,
  Trash2,
  Upload,
} from 'lucide-react'
import * as api from './api'
import { Busy, IconBtn, Notice } from './common'
import { t, uiError } from './i18n'
import { useTransfers } from './Transfers'
import RemoteEditor from './RemoteEditor'

import FileChanges, { type Change, octal } from './FileChanges'
import { LocalFiles, useFileNavigation, useLocalFolder, usePaneDrag, fileSize, type Leaf } from './LocalFiles'
import './Files.css'

type SortKey = 'name' | 'size' | 'modified' | 'uid' | 'gid' | 'permissions'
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
  const [order, setOrder] = useState<{ key: SortKey; reverse: boolean }>({ key: 'name', reverse: false })
  const [selected, select] = useState<string[]>([])
  const [follow, setFollow] = useState(false)
  const [path, setPath] = useState(''),
    [input, setInput] = useState(''),
    [entries, setEntries] = useState<api.SftpEntry[]>([])
  const [edit, setEdit] = useState<Change>()
  const local = useLocalFolder(id)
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
      if (p !== path) {
        setFilter('')
        select([])
      } else {
        const paths = new Set(items.map((item) => item.path))
        select((old) => old.filter((path) => paths.has(path)))
      }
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
  const up = () => navigate(path.slice(0, path.lastIndexOf('/')) || '/')
  const navigation = useFileNavigation(busy, path, path && path !== '/' ? up : undefined)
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
  const transfers = useTransfers(id, path, () => void go(path, true), target, local.refresh)
  function heading(key: SortKey, title: string, className: string) {
    const active = key === order.key
    return (
      <button
        className={className}
        onClick={() => setOrder({ key, reverse: active && !order.reverse })}
        aria-label={t('Sort by ', 'Sortieren nach ') + title}
        aria-pressed={active}
      >
        {title}
        {active && (order.reverse ? <ChevronDown /> : <ChevronUp />)}
      </button>
    )
  }
  const stamp = new Intl.DateTimeFormat(t('en-US', 'de-CH'), { dateStyle: 'short', timeStyle: 'short' })
  const shown = entries.filter((item) => !filter || item.name.toLowerCase().includes(filter.toLowerCase()))
  if (order.key !== 'name' || order.reverse)
    shown.sort((a, b) => {
      if (a.is_dir !== b.is_dir) return a.is_dir ? -1 : 1
      const cmp =
        order.key === 'name' ? a.name.localeCompare(b.name) : (a[order.key] ?? -1) - (b[order.key] ?? -1)
      return order.reverse ? -cmp : cmp
    })
  const selectedSet = new Set(selected)
  const checked = shown.filter((item) => selectedSet.has(item.path))
  const full = shown.length === checked.length && !!shown.length
  const blocked = busy || transfers.picking || local.busy || !path
  const copy = (items: Leaf[], download: boolean) => {
    if (!blocked && local.view) void transfers.pane(local.view, items, download)
  }
  const drag = usePaneDrag(local.view, path, blocked, copy)
  function download(items: api.SftpEntry[]) {
    if (local.view) copy(items, true)
    else void transfers.download(items)
  }
  function change(mode: Change['mode'], items = checked) {
    if (!busy) setEdit({ mode, items })
  }
  const { 'data-transferring': transferring, ...nativeDrop } = transfers.dropProps
  return (
    <aside hidden={hidden} data-transferring={transferring} className={'files ' + (standalone ? 'solo' : '')}>
      {local.error != null && (
        <Notice>
          {String(local.error)}
          <IconBtn title={t('Close local folder', 'Lokalen Ordner schließen')} onClick={local.close}>
            <X />
          </IconBtn>
        </Notice>
      )}
      <div className="file-panes">
        {local.view && (
          <LocalFiles
            view={local.view}
            local={local}
            disabled={blocked}
            drag={drag}
            upload={(items) => copy(items, false)}
          />
        )}
        <section className="remote-pane" aria-label={t('Remote files', 'Remote-Dateien')} {...nativeDrop}>
          <div className="remote-content" {...drag.destination(false)}>
            <div className="filebar transfer-toolbar">
              <b>SFTP</b>
              {busy && <Busy />}
              <div className="grow" />
              {!local.view && (
                <IconBtn
                  title={t('Choose local folder', 'Lokalen Ordner wählen')}
                  disabled={local.busy}
                  onClick={() => local.browse({ kind: 'pick' })}
                >
                  {local.busy ? <Busy /> : <Laptop />}
                </IconBtn>
              )}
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
                onClick={() => change('mkdir', [])}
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
              <IconBtn title={t('Parent directory', 'Übergeordneter Ordner')} onClick={up}>
                <ArrowUp />
              </IconBtn>
              <input
                aria-label={t('Path', 'Pfad')}
                value={input}
                onChange={(e) => setInput(e.target.value)}
              />
            </form>
            <div className="filebar filefilter">
              <Search size={15} />
              <input
                aria-label={t('Filter files', 'Dateien filtern')}
                type="search"
                placeholder={t('Filter files', 'Dateien filtern')}
                value={filter}
                onChange={(e) => {
                  setFilter(e.target.value)
                  select([])
                }}
              />
              {checked.length > 0 && (
                <div className="filebar file-selection">
                  <button
                    type="button"
                    className="btn primary"
                    title={t('Download selected', 'Auswahl herunterladen')}
                    aria-label={t('Download selected', 'Auswahl herunterladen')}
                    disabled={blocked || checked.some((item) => item.is_link)}
                    onClick={() => download(checked)}
                  >
                    <Download /> {checked.length}
                  </button>
                  <IconBtn
                    title={t('Permissions for selected', 'Rechte der Auswahl')}
                    disabled={busy}
                    onClick={() => change('permissions')}
                  >
                    <ShieldCheck />
                  </IconBtn>
                  <IconBtn
                    title={t('Rename selected', 'Auswahl umbenennen')}
                    disabled={busy}
                    onClick={() => change('rename')}
                  >
                    <Pencil />
                  </IconBtn>
                  <IconBtn
                    title={t('Delete selected', 'Auswahl löschen')}
                    disabled={busy}
                    onClick={() => change('delete')}
                  >
                    <Trash2 />
                  </IconBtn>
                  <IconBtn title={t('Clear selection', 'Auswahl aufheben')} onClick={() => select([])}>
                    <X />
                  </IconBtn>
                </div>
              )}
            </div>
            {follow && !directory && (
              <small>
                {t(
                  'Waiting for the shell to report its folder (OSC 7).',
                  'Warte auf den Terminalpfad (OSC 7).',
                )}
              </small>
            )}
            <Notice>{String(error).replace(/^Error: /, '')}</Notice>
            <div
              className="filelist"
              {...navigation.listProps}
              onKeyDown={(e) => {
                if (e.key === 'Escape') select([])
                if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a') {
                  e.preventDefault()
                  select(shown.map((item) => item.path))
                }
              }}
            >
              <div className="file file-heading">
                <input
                  aria-label={t('Select all remote files', 'Alle Remote-Dateien auswählen')}
                  type="checkbox"
                  checked={full}
                  disabled={!shown.length}
                  onChange={() => select(full ? [] : shown.map((item) => item.path))}
                />
                {heading('name', 'Name', 'grow')}
                {heading('size', t('Size', 'Größe'), 'file-size')}
                {heading('uid', t('Owner', 'Eigentümer'), 'file-owner')}
                {heading('gid', t('Group', 'Gruppe'), 'file-owner')}
                {heading('modified', t('Modified', 'Geändert'), 'file-time')}
                {heading('permissions', t('Mode', 'Modus'), 'file-mode')}
                <span className="file-actions" />
              </div>
              {shown.map((item) => (
                <div
                  className="file"
                  key={item.name}
                  onKeyDown={(e) => {
                    let mode: Change['mode'] | undefined
                    if (e.key === 'F2') mode = 'rename'
                    if (e.key === 'Delete') mode = 'delete'
                    if (e.altKey && e.key === 'Enter') mode = 'permissions'
                    if (mode) {
                      e.preventDefault()
                      change(mode, selectedSet.has(item.path) ? checked : [item])
                    }
                  }}
                >
                  <input
                    type="checkbox"
                    aria-label={t('Select ', 'Auswählen · ') + item.name}
                    checked={selectedSet.has(item.path)}
                    onChange={(e) =>
                      select(
                        e.target.checked ? [...selected, item.path] : selected.filter((p) => p !== item.path),
                      )
                    }
                  />
                  <button
                    className="filelink"
                    disabled={blocked || item.is_link}
                    {...drag.source(item, checked, true)}
                    title={
                      item.is_link
                        ? t('Symbolic link', 'Symbolischer Link')
                        : item.is_dir
                          ? t(`Open ${item.name}`, `${item.name} öffnen`)
                          : t(`Download ${item.name}`, `${item.name} herunterladen`)
                    }
                    onClick={(e) => {
                      if (!item.is_dir) return download([item])
                      if (!e.detail) navigation.keepFocus()
                      navigate(item.path)
                    }}
                  >
                    {item.is_link ? <Link2 /> : item.is_dir ? <Folder className="blue" /> : <File />}
                    <bdi className="truncate">{item.name}</bdi>
                  </button>
                  <small className="file-size">{!item.is_dir && fileSize(item.size)}</small>
                  <small className="file-owner">{item.uid ?? '–'}</small>
                  <small className="file-owner">{item.gid ?? '–'}</small>
                  <small className="file-time">
                    {item.modified != null ? stamp.format(item.modified * 1000) : '–'}
                  </small>
                  <small className="file-mode">{octal(item.permissions)}</small>
                  <span className="file-actions">
                    {item.is_dir ? (
                      <IconBtn
                        title={t('Download folder', 'Ordner herunterladen')}
                        disabled={blocked}
                        onClick={() => download([item])}
                      >
                        <FolderDown />
                      </IconBtn>
                    ) : (
                      <>
                        <IconBtn
                          title={t('Edit file', 'Datei bearbeiten')}
                          disabled={busy || item.is_link}
                          onClick={() => editFile(item.path)}
                        >
                          <FilePenLine />
                        </IconBtn>
                        <IconBtn
                          title={t('Download', 'Herunterladen')}
                          disabled={blocked || item.is_link}
                          onClick={() => download([item])}
                        >
                          <Download />
                        </IconBtn>
                      </>
                    )}
                    <IconBtn
                      title={t('Permissions', 'Berechtigungen')}
                      disabled={busy}
                      onClick={() => change('permissions', [item])}
                    >
                      <ShieldCheck />
                    </IconBtn>
                    <IconBtn
                      title={t('Rename', 'Umbenennen')}
                      disabled={busy}
                      onClick={() => change('rename', [item])}
                    >
                      <Pencil />
                    </IconBtn>
                    <IconBtn
                      title={t('Delete', 'Löschen')}
                      disabled={busy}
                      onClick={() => change('delete', [item])}
                    >
                      <Trash2 />
                    </IconBtn>
                  </span>
                </div>
              ))}
              {!!entries.length && !shown.length && (
                <p>{t('No matching files', 'Keine passenden Dateien')}</p>
              )}
              {!entries.length && path && !busy && <p>{t('Empty folder', 'Leerer Ordner')}</p>}
            </div>
            <div className="filecount file-summary">
              <span>
                {shown.length} / {entries.length} ·{' '}
                {t('Drop files to upload', 'Dateien zum Hochladen ablegen')}
              </span>
              <label title={transfers.verificationHint}>
                <input
                  type="checkbox"
                  aria-label={t('Verify transfers with SHA-256', 'Übertragungen mit SHA-256 prüfen')}
                  disabled={transfers.picking}
                  checked={transfers.verify}
                  onChange={(e) => transfers.setVerify(e.target.checked)}
                />
                SHA-256
              </label>
              {transfers.verify && <span className="verify-hint">{transfers.verificationHint}</span>}
            </div>
          </div>
        </section>
      </div>
      {transfers.panel}
      {edit && (
        <FileChanges
          change={edit}
          id={id}
          path={path}
          target={target}
          close={(changed) => {
            setEdit(undefined)
            if (changed) {
              select([])
              void go(path)
            }
          }}
        />
      )}
    </aside>
  )
}
