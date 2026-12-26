import { useLayoutEffect, useRef, useState } from 'react'
import { t } from './i18n'
import {
  ArrowRight,
  ArrowUpDown,
  ArrowUpRight,
  ChevronDown,
  ChevronRight,
  Clock3,
  Columns2,
  Copy,
  Ellipsis,
  FileDown,
  FileUp,
  Folder,
  FolderOpen,
  LayoutGrid,
  List,
  CornerDownLeft,
  Pencil,
  Plus,
  Keyboard,
  Search,
  Server,
  SquareTerminal,
  Star,
  Trash2,
} from 'lucide-react'
import { Empty, IconBtn, Modal, Notice, PageHead, ProtocolIcon, useStored } from './common'
import type { SessionProfile, Protocol, LocalInfo } from './api'
import { keyLabel } from './shortcuts'
import { address, folderTree, local, matches, names, quickProfile } from './profiles'
import { jumpAddress, jumpHosts } from './jump'
import './Library.css'
export type LibraryPage = 'home' | 'profiles' | 'favorites' | 'recent'
export type Visit = { profile: SessionProfile; time: number }
type SessionMenu = {
  p: SessionProfile
  trigger: HTMLElement
  anchor: DOMRect
  last?: boolean
}
type Props = {
  page: LibraryPage
  info: LocalInfo
  profiles: SessionProfile[]
  recent: Visit[]
  stars: string[]
  toggle: (p: SessionProfile) => void
  open: (p: SessionProfile) => void
  prepareSplit: (profiles: SessionProfile[]) => void
  edit: (p: SessionProfile) => void
  create: (t?: Protocol) => void
  remove: (p: SessionProfile) => void
  duplicate: (p: SessionProfile) => void
  show: (p: LibraryPage) => void
  upload: () => void
  download: () => void
  clear: () => void
  shortcuts: () => void
}

function folderContents(tree: ReturnType<typeof folderTree>): SessionProfile[] {
  return [...tree.items, ...[...tree.folders.values()].flatMap(folderContents)]
}

type ProfileFolder = { path: string; items: SessionProfile[] }
const splitLabel = () => t('Open in split view', 'In geteilter Ansicht öffnen')

function FolderPicker({
  folder,
  prepareSplit,
  close,
}: {
  folder: ProfileFolder
  prepareSplit: Props['prepareSplit']
  close: () => void
}) {
  const { path, items } = folder
  const [selected, select] = useState(items.length <= 8 ? items : [])
  return (
    <Modal wide title={splitLabel()} close={close}>
      <div className="stack folder-picker">
        <div>
          <strong>
            <bdi>{path}</bdi>
          </strong>
          <p>
            {t(
              'Choose 2–8 sessions. Each opens offline until you connect it.',
              'Wähle 2–8 Sitzungen. Jede bleibt offline, bis du sie einzeln verbindest.',
            )}
          </p>
        </div>
        <div className="picklist">
          {items.map((p, i) => {
            const checked = selected.includes(p)
            const via = jumpHosts(p.gateway).map(jumpAddress)
            return (
              <label key={p.id} className="check">
                <input
                  type="checkbox"
                  data-focus={i === 0 ? '' : undefined}
                  checked={checked}
                  disabled={!checked && selected.length >= 8}
                  onChange={() => select(checked ? selected.filter((item) => item !== p) : [...selected, p])}
                />
                <span>
                  <bdi>{p.name}</bdi>
                  <small>
                    {names[p.session.type]} · <bdi>{address(p)}</bdi>
                    {!!via.length && <bdi>{' via ' + via.join(' → ')}</bdi>}
                    {p.folder && p.folder !== path && (
                      <>
                        {' '}
                        · <bdi>{p.folder}</bdi>
                      </>
                    )}
                  </small>
                </span>
              </label>
            )
          })}
        </div>
        <div className="bottom">
          <button className="btn" onClick={close}>
            {t('Cancel', 'Abbrechen')}
          </button>
          <small role="status">
            {selected.length} {t('selected', 'ausgewählt')}
          </small>
          <button
            className="btn primary"
            disabled={selected.length < 2 || selected.length > 8}
            onClick={(e) => {
              if (e.detail <= 1) prepareSplit(items.filter((p) => selected.includes(p)))
            }}
          >
            {t('Open offline', 'Offline öffnen')}
          </button>
        </div>
      </div>
    </Modal>
  )
}
function QuickConnect({ open, create }: Props) {
  const [type, setType] = useState<Protocol>('ssh'),
    [host, setHost] = useState(''),
    [invalid, setInvalid] = useState(false)
  const types: Protocol[] = ['ssh', 'sftp', 'rdp', 'vnc', 'telnet', 'x11']
  // Recompute a submitted validation error in the current language.
  let error = ''
  if (invalid) {
    try {
      quickProfile(type, host)
    } catch (err) {
      error = (err as Error).message
    }
  }
  return (
    <section className="quick" aria-labelledby="quick-title">
      <div className="quick-head">
        <h1 id="quick-title">{t('Quick connect', 'Schnellverbindung')}</h1>
        <button className="local-start" onClick={() => open(local)}>
          <SquareTerminal size={16} /> {t('Local terminal', 'Lokales Terminal')}{' '}
          <kbd>{keyLabel('local')}</kbd>
        </button>
      </div>
      <form
        className="quickform"
        onSubmit={(e) => {
          e.preventDefault()
          if (!host.trim()) {
            create(type)
            return
          }
          let target
          try {
            target = quickProfile(type, host)
          } catch {
            setInvalid(true)
            return
          }
          open(target)
        }}
      >
        <div className="quicktype">
          <select
            aria-label={t('Protocol', 'Protokoll')}
            value={type}
            onChange={(e) => {
              setType(e.target.value as Protocol)
              setInvalid(false)
            }}
          >
            {types.map((protocol) => (
              <option value={protocol} key={protocol}>
                {names[protocol]}
              </option>
            ))}
          </select>
          <ChevronDown size={15} />
        </div>
        <input
          id="quick"
          aria-label={t('Connection target', 'Verbindungsziel')}
          aria-invalid={invalid}
          autoComplete="off"
          autoCorrect="off"
          spellCheck={false}
          placeholder={
            type === 'telnet' || type === 'vnc' ? 'host:port' : t('user@host:port', 'benutzer@host:port')
          }
          value={host}
          onChange={(e) => {
            setHost(e.target.value)
            setInvalid(false)
          }}
        />
        {!host && <kbd>{keyLabel('quick')}</kbd>}
        <button className="btn primary" type="submit" aria-label={t('Connect', 'Verbinden')}>
          {t('Connect', 'Verbinden')} <CornerDownLeft size={16} />
        </button>
      </form>
      {error && <Notice>{error}</Notice>}
      <div className="protocols" role="group" aria-label={t('Create session', 'Sitzung anlegen')}>
        <span className="protocol-label">{t('New session', 'Neue Sitzung')}</span>
        {(['ssh', 'sftp', 'rdp', 'vnc', 'x11', 'serial'] as const).map((protocol) => (
          <button
            key={protocol}
            onClick={() => create(protocol)}
            title={
              protocol === 'serial'
                ? t('New serial session', 'Neue serielle Sitzung')
                : t('New ' + names[protocol] + ' session', 'Neue ' + names[protocol] + '-Sitzung')
            }
          >
            <ProtocolIcon type={protocol} size={16} /> {names[protocol]}
          </button>
        ))}
        <button onClick={() => create()} title={t('More protocols', 'Weitere Protokolle')}>
          <Ellipsis size={16} />
          {t('More', 'Mehr')}
        </button>
      </div>
    </section>
  )
}
export default function Library(props: Props) {
  const titles = {
    home: t('My sessions', 'Meine Sitzungen'),
    profiles: t('Sessions', 'Sitzungen'),
    favorites: t('Favorites', 'Favoriten'),
    recent: t('History', 'Verlauf'),
  }
  const {
    profiles,
    page,
    info,
    stars,
    recent,
    toggle,
    open,
    edit,
    create,
    remove,
    duplicate,
    show,
    upload,
    download,
    clear,
  } = props
  const popup = useRef<HTMLDivElement>(null)
  const [folder, chooseFolder] = useState<ProfileFolder>()
  const [exporting, confirmExport] = useState(false)
  const [menu, showMenu] = useState<SessionMenu>(),
    [query, setQuery] = useState('')
  const [grid, useGrid] = useStored('grid', false)
  const home = page === 'home'
  const all = [local, ...profiles]
  const list =
    page === 'recent'
      ? recent.map((v) => v.profile)
      : page === 'favorites'
        ? all.filter((p) => stars.includes(p.id))
        : all
  const filtered = list.filter((p) => matches(p, query))
  useLayoutEffect(() => {
    const panel = popup.current
    if (!menu || !panel) return
    const { anchor, trigger } = menu
    const origin = trigger.getBoundingClientRect()
    const inset = 8
    const { width, height } = panel.getBoundingClientRect()
    const top = anchor.bottom + height + inset <= innerHeight ? anchor.bottom : anchor.top - height
    panel.style.left = Math.max(inset, Math.min(anchor.left, innerWidth - width - inset)) + 'px'
    panel.style.top = Math.max(inset, Math.min(top, innerHeight - height - inset)) + 'px'
    const items = panel.querySelectorAll('button')
    items[menu.last ? items.length - 1 : 0].focus()

    const outside = (e: Event) => {
      if (e.target instanceof Node && (panel.contains(e.target) || trigger.contains(e.target))) return
      // Focusing the trigger may have queued a scroll event before opening.
      if (e.type === 'scroll') {
        const bounds = trigger.getBoundingClientRect()
        if (bounds.top === origin.top && bounds.left === origin.left) return
      }
      showMenu(undefined)
    }
    window.addEventListener('pointerdown', outside, true)
    window.addEventListener('focusin', outside)
    window.addEventListener('scroll', outside, true)
    window.addEventListener('resize', outside)
    return () => {
      window.removeEventListener('pointerdown', outside, true)
      window.removeEventListener('focusin', outside)
      window.removeEventListener('scroll', outside, true)
      window.removeEventListener('resize', outside)
    }
  }, [menu])
  function dismissMenu() {
    showMenu(undefined)
    menu?.trigger.focus({ preventScroll: true })
  }
  function menuKeys(e: React.KeyboardEvent<HTMLDivElement>) {
    if (e.key === 'Tab' || e.key === 'Escape') {
      // Tab should continue from the trigger in the page's normal tab order.
      if (e.key === 'Escape') e.preventDefault()
      dismissMenu()
      return
    }
    const items = Array.from(e.currentTarget.querySelectorAll('button'))
    const index = items.findIndex((item) => item === document.activeElement)
    let next
    if (e.key === 'Home') next = 0
    else if (e.key === 'End') next = items.length - 1
    else if (e.key === 'ArrowDown') next = (index + 1) % items.length
    else if (e.key === 'ArrowUp') next = (index + items.length - 1) % items.length
    else return
    e.preventDefault()
    items[next].focus()
  }
  type Column = 'name' | 'protocol' | 'folder'
  const [sort, sortBy] = useState<{ column: Column; descending: boolean }>()
  const order = sort?.column
  function cycle(column: Column) {
    if (column !== order) sortBy({ column, descending: false })
    else sortBy(sort?.descending ? undefined : { column, descending: true })
  }
  const sortLabel = (p: SessionProfile) =>
    order === 'protocol' ? names[p.session.type] : order === 'folder' ? p.folder || '' : p.name
  const render = (p: SessionProfile) => {
    const favorite = stars.includes(p.id)
    const isSaved = all.some((a) => a.id === p.id)
    const time = recent.find((a) => a.profile.id === p.id)?.time
    const expanded = menu?.p.id === p.id
    const contextMenu = (e: React.MouseEvent<HTMLDivElement> | React.KeyboardEvent<HTMLDivElement>) => {
      if ('key' in e && e.key !== 'ContextMenu' && !(e.shiftKey && e.key === 'F10')) return
      e.preventDefault()
      const row = e.currentTarget
      const trigger = (e.target as Element).closest('button') ?? row.querySelector('button')!
      const anchor =
        'clientX' in e && (e.clientX || e.clientY)
          ? new DOMRect(e.clientX, e.clientY)
          : row.getBoundingClientRect()
      showMenu({ p, trigger, anchor })
    }
    const type = p.session.type
    return (
      <div key={p.id} className="sessionrow" onContextMenu={contextMenu} onKeyDown={contextMenu}>
        <button className="sessionmain" title={address(p)} onClick={() => open(p)}>
          <ProtocolIcon type={type} box={!home} size={18} />
          <div className="identity">
            <strong className="truncate">{p.name}</strong>
            <small className="truncate">
              {type === 'local_shell'
                ? (info.shell || 'Shell') + ' · ' + (info.hostname || 'localhost')
                : address(p)}
            </small>
          </div>
          <span className="protocol-tag">{names[type]}</span>
          <span className="truncate session-extra">
            {page === 'recent' && time
              ? new Date(time).toLocaleString(t('en-GB', 'de-CH'), {
                  day: '2-digit',
                  month: '2-digit',
                  hour: '2-digit',
                  minute: '2-digit',
                })
              : p.folder || (home ? '–' : p.tags.join(', ') || '–')}
          </span>
        </button>
        <div className="rowactions" role="group" aria-label={t('Actions for ', 'Aktionen für ') + p.name}>
          {isSaved && (
            <IconBtn
              className={favorite ? 'favorite' : ''}
              title={
                favorite
                  ? t('Remove from favorites', 'Aus Favoriten entfernen')
                  : t('Add to favorites', 'Zu Favoriten hinzufügen')
              }
              onClick={() => toggle(p)}
            >
              <Star fill={favorite ? 'currentColor' : 'none'} />
            </IconBtn>
          )}
          <IconBtn
            title={t('Session menu', 'Sitzungsmenü')}
            aria-haspopup="menu"
            aria-expanded={expanded}
            aria-controls={expanded ? 'session-menu' : undefined}
            onClick={({ currentTarget: trigger }) => {
              if (expanded) dismissMenu()
              else showMenu({ p, trigger, anchor: trigger.getBoundingClientRect() })
            }}
            onKeyDown={(e) => {
              if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
              e.preventDefault()
              const trigger = e.currentTarget
              showMenu({ p, trigger, anchor: trigger.getBoundingClientRect(), last: e.key === 'ArrowUp' })
            }}
          >
            <Ellipsis />
          </IconBtn>
          <IconBtn
            title={type === 'local_shell' ? t('Open terminal', 'Terminal öffnen') : t('Connect', 'Verbinden')}
            onClick={() => open(p)}
          >
            <ArrowUpRight />
          </IconBtn>
        </div>
      </div>
    )
  }
  const folders = (tree: ReturnType<typeof folderTree>, parent = ''): React.ReactNode => (
    <>
      {tree.items.map(render)}
      {[...tree.folders].map(([name, sub]) => {
        const path = parent ? parent + '/' + name : name
        const items = folderContents(sub)
        return (
          <div className="session-folder" key={name}>
            {items.length > 1 && (
              <button
                className="textbutton"
                aria-label={splitLabel() + ' · ' + path}
                aria-haspopup="dialog"
                onClick={() => chooseFolder({ path, items })}
              >
                <Columns2 />
                {splitLabel()}
              </button>
            )}
            <details className="tree" open={!parent || !!query}>
              <summary>
                <ChevronRight />
                <Folder />
                <span className="truncate">{name}</span>
              </summary>
              {folders(sub, path)}
            </details>
          </div>
        )
      })}
    </>
  )
  const sorted =
    home && order
      ? [...filtered].sort(
          (a, b) =>
            (sort?.descending ? -1 : 1) *
            sortLabel(a).localeCompare(sortLabel(b), t('en', 'de'), { numeric: true }),
        )
      : filtered
  const visible = home ? sorted.slice(0, 8) : sorted
  return (
    <div className={'page library ' + (home ? 'homepage' : '')}>
      {home ? (
        <>
          <QuickConnect {...props} />
          <div className="sectiontitle">
            <h2>{titles[page]}</h2>
            {!!profiles.length && (
              <span className="session-count">
                {profiles.length} {t('saved', 'gespeichert')}
              </span>
            )}
            <div className="grow" />
            {profiles.length > 0 && (
              <button type="button" className="textbutton" onClick={() => show('profiles')}>
                {t('Show all', 'Alle anzeigen')} <ArrowRight />
              </button>
            )}
          </div>
        </>
      ) : (
        <>
          <PageHead title={titles[page]}>
            {page === 'profiles' ? (
              <>
                <button className="btn" disabled={!profiles.length} onClick={() => confirmExport(true)}>
                  <FileDown />
                  {t('Export', 'Exportieren')}
                </button>
                <button className="btn" onClick={upload}>
                  <FileUp />
                  {t('Import', 'Importieren')}
                </button>
                <button className="btn primary" onClick={() => create()}>
                  <Plus />
                  {t('New session', 'Neue Sitzung')}
                </button>
              </>
            ) : page === 'recent' ? (
              <button disabled={!recent.length} className="btn" onClick={clear}>
                <Trash2 />
                {t('Clear history', 'Verlauf leeren')}
              </button>
            ) : null}
          </PageHead>
          <div className="filterbar">
            <div className="searchfield">
              <Search />
              <input
                type="search"
                aria-label={t('Search sessions', 'Sitzungen suchen')}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={t('Search by name, host, folder or tag', 'Name, Host, Ordner oder Tag suchen')}
              />
            </div>
            <div className="segments">
              <IconBtn
                title={t('List', 'Liste')}
                className={!grid ? 'active' : ''}
                onClick={() => useGrid(false)}
              >
                <List />
              </IconBtn>
              <IconBtn
                title={t('Grid', 'Raster')}
                className={grid ? 'active' : ''}
                onClick={() => useGrid(true)}
              >
                <LayoutGrid />
              </IconBtn>
            </div>
          </div>
        </>
      )}
      {!!visible.length ? (
        <div className={!home && grid ? 'sessiongrid' : 'list'}>
          {home && (
            <div className="session-head">
              {(
                [
                  ['name', 'Name'],
                  ['protocol', t('Protocol', 'Protokoll')],
                  ['folder', t('Folder', 'Ordner')],
                ] as const
              ).map(([id, label]) => (
                <button
                  key={id}
                  disabled={!profiles.length}
                  aria-pressed={order === id}
                  title={
                    order !== id
                      ? t('Sort ascending', 'Aufsteigend sortieren')
                      : sort?.descending
                        ? t('Reset sorting', 'Sortierung zurücksetzen')
                        : t('Sort descending', 'Absteigend sortieren')
                  }
                  onClick={() => cycle(id)}
                >
                  {label}
                  {id !== order && <ArrowUpDown size={12} className="sort-idle" />}
                  {id === order && (
                    <ChevronDown
                      size={13}
                      style={{ transform: sort?.descending ? 'none' : 'rotate(180deg)' }}
                    />
                  )}
                </button>
              ))}
            </div>
          )}
          {!grid && page === 'profiles' ? folders(folderTree(visible)) : visible.map(render)}
        </div>
      ) : (
        <Empty
          icon={query ? Search : page === 'favorites' ? Star : page === 'recent' ? Clock3 : Server}
          title={
            query
              ? t('No matches', 'Keine Treffer')
              : page === 'favorites'
                ? t('No favorites yet', 'Noch keine Favoriten')
                : t('No sessions yet', 'Noch keine Sitzungen')
          }
        >
          <p>
            {query
              ? t('Try another search term.', 'Versuche einen anderen Suchbegriff.')
              : page === 'favorites'
                ? t(
                    'Click the star next to a session to add it to favorites.',
                    'Markiere eine Sitzung mit dem Stern.',
                  )
                : t(
                    'Your recent connections will appear here.',
                    'Hier erscheinen deine zuletzt verwendeten Verbindungen.',
                  )}
          </p>
        </Empty>
      )}
      {!profiles.length && (home || page === 'profiles') && (
        <button className="importpanel" onClick={upload}>
          <FileUp size={17} />
          <div>
            <strong>{t('Import sessions', 'Sitzungen importieren')}</strong>
            <small>
              {t(
                'From MobaXterm, PuTTY, OpenSSH or Alpine Ty',
                'Aus MobaXterm, PuTTY, OpenSSH oder Alpine Ty',
              )}
            </small>
          </div>
          <ChevronRight size={18} />
        </button>
      )}
      {home && !profiles.length && (
        <button className="discover-keys" onClick={props.shortcuts}>
          <Keyboard size={16} />
          {t('Keyboard shortcuts', 'Tastenkürzel')} <kbd>{keyLabel('help')}</kbd>
        </button>
      )}
      {exporting && (
        <Modal
          title={t('Export sessions', 'Sitzungen exportieren')}
          icon={FileDown}
          close={() => confirmExport(false)}
        >
          <div className="stack">
            <p>
              {t(
                'The JSON file contains all saved sessions, including hostnames, usernames and jump hosts, in plain text.',
                'Die JSON-Datei enthält alle gespeicherten Sitzungen mit Hostnamen, Benutzernamen und Jump Hosts im Klartext.',
              )}
            </p>
            <p>
              {t(
                'Passwords and keys stay on this device. Choose a new file name in a private folder.',
                'Passwörter und Schlüssel bleiben auf diesem Gerät. Wähle einen neuen Dateinamen in einem privaten Ordner.',
              )}
            </p>
            <div className="bottom">
              <button className="btn" onClick={() => confirmExport(false)}>
                {t('Cancel', 'Abbrechen')}
              </button>
              <button
                className="btn primary"
                onClick={() => {
                  confirmExport(false)
                  download()
                }}
              >
                <FileDown />
                {t('Choose location', 'Speicherort wählen')}
              </button>
            </div>
          </div>
        </Modal>
      )}
      {folder && (
        <FolderPicker
          folder={folder}
          prepareSplit={props.prepareSplit}
          close={() => chooseFolder(undefined)}
        />
      )}
      {menu && (
        <div
          ref={popup}
          id="session-menu"
          className="popup"
          role="menu"
          aria-label={t('Session menu', 'Sitzungsmenü')}
          onKeyDown={menuKeys}
          onClick={(e) => {
            if ((e.target as Element).closest('button')) dismissMenu()
          }}
        >
          <button role="menuitem" tabIndex={-1} onClick={() => open(menu.p)}>
            <FolderOpen />
            {t('Open', 'Öffnen')}
          </button>
          {profiles.some((p) => p.id === menu.p.id) && (
            <button role="menuitem" tabIndex={-1} onClick={() => edit(menu.p)}>
              <Pencil />
              {t('Edit', 'Bearbeiten')}
            </button>
          )}
          <button role="menuitem" tabIndex={-1} onClick={() => duplicate(menu.p)}>
            <Copy />
            {all.some((p) => p.id === menu.p.id)
              ? t('Duplicate', 'Duplizieren')
              : t('Save as profile', 'Als Profil speichern')}
          </button>
          {all.some((p) => p.id === menu.p.id) && (
            <button role="menuitem" tabIndex={-1} onClick={() => toggle(menu.p)}>
              <Star />
              {stars.includes(menu.p.id)
                ? t('Remove from favorites', 'Stern entfernen')
                : t('Add to favorites', 'Favorit markieren')}
            </button>
          )}
          {profiles.some((p) => p.id === menu.p.id) && (
            <button role="menuitem" tabIndex={-1} className="danger" onClick={() => remove(menu.p)}>
              <Trash2 />
              {t('Delete', 'Löschen')}
            </button>
          )}
        </div>
      )}
    </div>
  )
}
