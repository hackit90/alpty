import { useEffect, useLayoutEffect, useRef, useState, type DragEvent, type KeyboardEvent } from 'react'
import { ArrowUp, File, Folder, FolderOpen, Laptop, RefreshCw, Search, Upload, X } from 'lucide-react'
import { invoke } from './api'
import { Busy, IconBtn } from './common'
import { t } from './i18n'

export type Leaf = { name: string; is_dir: boolean; size?: number }
type View = { grant: string; label: string; parent: boolean; entries: Leaf[]; skipped: number }
type Action = { kind: 'pick' | 'refresh' | 'parent' } | { kind: 'enter'; name: string }
type Browse = ReturnType<typeof useLocalFolder>
type Drag = ReturnType<typeof usePaneDrag>

export function useLocalFolder(sshId: string) {
  const [view, setView] = useState<View>()
  const [error, setError] = useState<unknown>()
  const [busy, setBusy] = useState(false)
  const live = useRef<{ view?: View; busy?: boolean; refresh?: string }>({})
  function forget(grant: string) {
    void invoke('sftp_local_forget', { sshId, grant }).catch(() => {})
  }
  useEffect(
    () => () => {
      if (live.current.view) forget(live.current.view.grant)
      live.current = {}
    },
    [sshId],
  )
  async function browse(action: Action) {
    const op = live.current
    if (op.busy) return
    op.busy = true
    setBusy(true)
    setError(undefined)
    try {
      const next = await invoke<View | null>('sftp_local_browse', { sshId, grant: op.view?.grant, action })
      if (!next) return
      if (op !== live.current) {
        forget(next.grant)
        return
      }
      op.view = next
      setView(next)
    } catch (e) {
      if (op === live.current) setError(e)
    } finally {
      op.busy = false
      if (op === live.current) {
        setBusy(false)
        const label = op.refresh
        op.refresh = undefined
        if (label && label === op.view?.label) void browse({ kind: 'refresh' })
      }
    }
  }
  return {
    view,
    busy,
    browse,
    error,
    refresh(label: string) {
      if (live.current.busy) live.current.refresh = label
      else if (live.current.view?.label === label) void browse({ kind: 'refresh' })
    },
    close() {
      if (live.current.view) forget(live.current.view.grant)
      live.current = {}
      setBusy(false)
      setView(undefined)
      setError(undefined)
    },
  }
}

// The drag payload is an opaque nonce. Never expose local paths via the
// dragboard and never derive a transfer from data supplied by another tab.
const mime = 'application/x-alpine-ty-files'
export function usePaneDrag(
  view: View | undefined,
  path: string,
  disabled: boolean,
  copy: (items: Leaf[], download: boolean) => void,
) {
  const pending = useRef<{ nonce: string; download: boolean; grant: string; path: string; items: Leaf[] }>()
  const [over, setOver] = useState<'local' | 'remote'>()
  function end() {
    pending.current = undefined
    setOver(undefined)
  }
  return {
    source(item: Leaf, selected: Leaf[], download: boolean) {
      return {
        draggable: !!view && !disabled,
        onDragStart(e: DragEvent) {
          if (!view || disabled) {
            e.preventDefault()
            return
          }
          const nonce = crypto.randomUUID()
          pending.current = {
            nonce,
            download,
            grant: view.grant,
            path,
            items: selected.some((x) => x.name === item.name) ? selected : [item],
          }
          e.dataTransfer.effectAllowed = 'copy'
          e.dataTransfer.setData(mime, nonce)
        },
        onDragEnd: end,
      }
    },
    destination(download: boolean) {
      const side = download ? 'local' : 'remote'
      function allowed() {
        const job = pending.current
        return !disabled && job && job.download === download && job.grant === view?.grant && job.path === path
      }
      return {
        'data-drop': over === side || undefined,
        onDragOver(e: DragEvent) {
          if (!allowed() || !e.dataTransfer.types.includes(mime)) return
          e.preventDefault()
          e.stopPropagation()
          e.dataTransfer.dropEffect = 'copy'
          setOver(side)
        },
        onDragLeave(e: DragEvent) {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(undefined)
        },
        onDrop(e: DragEvent) {
          if (!e.dataTransfer.types.includes(mime)) return
          e.preventDefault()
          e.stopPropagation()
          const item = pending.current
          if (item && allowed() && e.dataTransfer.getData(mime) === item.nonce) copy(item.items, download)
          end()
        },
      }
    },
  }
}

export function fileSize(n?: number) {
  if (n == null) return ''
  const i = Math.min(4, Math.floor(Math.log2(Math.max(n, 1)) / 10))
  return (
    (n / 1024 ** i).toLocaleString(t('en-US', 'de-CH'), { maximumFractionDigits: 1 }) +
    ' ' +
    ['B', 'KiB', 'MiB', 'GiB', 'TiB'][i]
  )
}

// Move focus without changing the checked items. During a directory change
// keep focus on the list, never steal it back if the user has moved elsewhere.
export function useFileNavigation(busy: boolean, folder: string, parent?: () => void) {
  const list = useRef<HTMLDivElement>(null)
  const previous = useRef('')
  function keepFocus(name = '') {
    previous.current = name
    list.current?.focus({ preventScroll: true })
  }
  useLayoutEffect(() => {
    const root = list.current
    if (busy || !root || document.activeElement !== root) return
    const links = Array.from(root.querySelectorAll<HTMLButtonElement>('.filelink:enabled'))
    const next = links.find((link) => link.textContent === previous.current) ?? links[0]
    next?.focus()
  })
  function onKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || e.nativeEvent.isComposing) return
    const target = e.target
    if (!(target instanceof HTMLElement) || target.closest('.file-heading')) return
    if (e.key === 'Backspace') {
      e.preventDefault()
      if (parent && !busy && !e.repeat) {
        keepFocus(folder.slice(folder.lastIndexOf('/') + 1))
        parent()
      }
      return
    }
    if (e.key === 'Enter' && e.repeat) e.preventDefault()
    if (!['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(e.key)) return
    const checkbox = target.matches('input[type=checkbox]')
    if (!checkbox && !target.matches('.filelink')) return
    const selector = checkbox ? '.file:not(.file-heading) input[type=checkbox]:enabled' : '.filelink:enabled'
    const rows = Array.from(e.currentTarget.querySelectorAll<HTMLElement>(selector))
    const from = rows.indexOf(target)
    if (from < 0) return
    e.preventDefault()
    const index =
      e.key === 'Home' ? 0 : e.key === 'End' ? rows.length - 1 : from + (e.key === 'ArrowUp' ? -1 : 1)
    rows[index]?.focus()
  }
  return { keepFocus, listProps: { ref: list, tabIndex: -1, onKeyDownCapture: onKeyDown } }
}

export function LocalFiles({
  local,
  view,
  drag,
  disabled,
  upload,
}: {
  local: Browse
  view: View
  drag: Drag
  disabled: boolean
  upload: (items: Leaf[]) => void
}) {
  const [filter, setFilter] = useState('')
  const [selected, select] = useState<string[]>([])
  const shown = view.entries.filter((item) => item.name.toLowerCase().includes(filter.toLowerCase()))
  const selectedSet = new Set(selected)
  const items = shown.filter((item) => selectedSet.has(item.name))
  const full = items.length === shown.length && !!items.length
  const up = () => local.browse({ kind: 'parent' })
  const navigation = useFileNavigation(local.busy, view.label, view.parent ? up : undefined)
  useEffect(() => {
    setFilter('')
    select([])
  }, [view.label])
  useEffect(() => {
    const names = new Set(view.entries.map((item) => item.name))
    select((prev) => prev.filter((name) => names.has(name)))
  }, [view.grant])
  return (
    <section
      className="local-pane"
      aria-label={t('Local files', 'Lokale Dateien')}
      {...drag.destination(true)}
    >
      <div className="filebar">
        <Laptop size={15} />
        <b>{t('Local', 'Lokal')}</b>
        {local.busy && <Busy />}
        <div className="grow" />
        <IconBtn
          title={t('Choose another local folder', 'Anderen lokalen Ordner wählen')}
          disabled={local.busy}
          onClick={() => local.browse({ kind: 'pick' })}
        >
          <FolderOpen />
        </IconBtn>
        <IconBtn
          title={t('Refresh local folder', 'Lokalen Ordner aktualisieren')}
          disabled={local.busy}
          onClick={() => local.browse({ kind: 'refresh' })}
        >
          <RefreshCw />
        </IconBtn>
        <IconBtn title={t('Close local folder', 'Lokalen Ordner schließen')} onClick={local.close}>
          <X />
        </IconBtn>
      </div>
      <div className="filebar">
        <IconBtn
          title={t('Local parent folder', 'Lokal eine Ebene höher')}
          disabled={!view.parent || local.busy}
          onClick={up}
        >
          <ArrowUp />
        </IconBtn>
        <bdi className="truncate local-label" title={view.label}>
          {view.label}
        </bdi>
      </div>
      <div className="filebar filefilter">
        <Search size={15} />
        <input
          aria-label={t('Filter local files', 'Lokale Dateien filtern')}
          type="search"
          placeholder={t('Filter local files', 'Lokale Dateien filtern')}
          value={filter}
          onChange={(e) => {
            setFilter(e.target.value)
            select([])
          }}
        />
        {!!items.length && (
          <button
            className="btn primary"
            disabled={disabled}
            onClick={() => upload(items)}
            aria-label={t('Upload selected', 'Auswahl hochladen')}
            title={t('Upload selected', 'Auswahl hochladen')}
          >
            <Upload /> {items.length}
          </button>
        )}
      </div>
      <div
        className="local-list"
        {...navigation.listProps}
        onKeyDown={(e) => {
          if (e.key === 'Escape') select([])
          if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a') {
            e.preventDefault()
            select(shown.map((item) => item.name))
          }
        }}
      >
        <div className="file file-heading">
          <input
            aria-label={t('Select all local files', 'Alle lokalen Dateien auswählen')}
            type="checkbox"
            disabled={!shown.length}
            checked={full}
            onChange={() => select(full ? [] : shown.map((item) => item.name))}
          />
          <span className="grow">Name</span>
          <span>{t('Size', 'Größe')}</span>
        </div>
        {shown.map((item) => (
          <div className="file" key={item.name}>
            <input
              type="checkbox"
              aria-label={t('Select local · ', 'Lokal auswählen · ') + item.name}
              checked={selectedSet.has(item.name)}
              onChange={(e) =>
                select(e.target.checked ? [...selected, item.name] : selected.filter((x) => x !== item.name))
              }
            />
            <button
              className="filelink"
              disabled={item.is_dir ? local.busy : disabled}
              title={
                item.is_dir
                  ? t('Open local · ', 'Lokal öffnen · ') + item.name
                  : t('Upload ', 'Hochladen · ') + item.name
              }
              {...drag.source(item, items, false)}
              onClick={(e) => {
                if (!item.is_dir) return upload([item])
                if (!e.detail) navigation.keepFocus()
                void local.browse({ kind: 'enter', name: item.name })
              }}
            >
              {item.is_dir ? <Folder className="blue" /> : <File />}
              <bdi className="truncate">{item.name}</bdi>
            </button>
            <small>{!item.is_dir && fileSize(item.size)}</small>
          </div>
        ))}
        {!shown.length && (
          <p>
            {filter ? t('No matching files', 'Keine passenden Dateien') : t('Empty folder', 'Leerer Ordner')}
          </p>
        )}
      </div>
      <small className="filecount">
        {shown.length} / {view.entries.length} ·{' '}
        {view.skipped
          ? t(`${view.skipped} unsupported`, `${view.skipped} nicht unterstützt`)
          : t('Drop here to download', 'Zum Herunterladen hier ablegen')}
      </small>
    </section>
  )
}
