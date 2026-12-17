import { useEffect, useState } from 'react'
import { t } from './i18n'
import {
  ArrowRight,
  ArrowUpRight,
  ChevronDown,
  ChevronRight,
  Clock3,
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
  Search,
  Server,
  SquareTerminal,
  Star,
  Trash2,
} from 'lucide-react'
import { Empty, IconBtn, Notice, PageHead, ProtocolIcon, mod, useStored } from './common'
import type { SessionProfile, Protocol, LocalInfo } from './api'
import { address, folderTree, local, matches, names, quickProfile } from './profiles'
export type LibraryPage = 'home' | 'profiles' | 'favorites' | 'recent'
export type Visit = { profile: SessionProfile; time: number }
type Props = {
  page: LibraryPage
  info: LocalInfo
  profiles: SessionProfile[]
  recent: Visit[]
  stars: string[]
  toggle: (p: SessionProfile) => void
  open: (p: SessionProfile) => void
  edit: (p: SessionProfile) => void
  create: (t?: Protocol) => void
  remove: (p: SessionProfile) => void
  duplicate: (p: SessionProfile) => void
  show: (p: LibraryPage) => void
  upload: () => void
  download: () => void
  clear: () => void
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
          <SquareTerminal size={16} /> {t('Local terminal', 'Lokales Terminal')} <kbd>{mod}T</kbd>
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
        {!host && <kbd>{mod}L</kbd>}
        <button className="btn primary" type="submit" aria-label={t('Connect', 'Verbinden')}>
          {t('Connect', 'Verbinden')} <CornerDownLeft size={16} />
        </button>
      </form>
      {error && <Notice>{error}</Notice>}
      <div className="protocols" role="group" aria-label={t('Create session', 'Sitzung anlegen')}>
        {(['ssh', 'sftp', 'rdp', 'vnc', 'serial'] as const).map((protocol) => (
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
  const [menu, showMenu] = useState<{ p: SessionProfile; x: number; y: number }>(),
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
  useEffect(() => {
    if (!menu) return
    const esc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') showMenu(undefined)
    }
    const off = () => showMenu(undefined)
    window.addEventListener('click', off)
    window.addEventListener('scroll', off, true)
    window.addEventListener('keydown', esc)
    return () => {
      window.removeEventListener('click', off)
      window.removeEventListener('scroll', off, true)
      window.removeEventListener('keydown', esc)
    }
  }, [menu])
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
    const popup = (e: React.MouseEvent) => {
      e.preventDefault()
      e.stopPropagation()
      showMenu({ p, x: Math.min(innerWidth - 202, e.clientX), y: Math.min(innerHeight - 222, e.clientY) })
    }
    const type = p.session.type
    return (
      <div key={p.id} className="sessionrow" onContextMenu={popup}>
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
        <div className="rowactions">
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
          <IconBtn title={t('Session menu', 'Sitzungsmenü')} onClick={popup}>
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
  const folders = (tree: ReturnType<typeof folderTree>, depth = 0): React.ReactNode => (
    <>
      {tree.items.map(render)}
      {[...tree.folders].map(([name, sub]) => (
        <details className="tree" key={name} open={depth < 1 || !!query}>
          <summary>
            <ChevronRight />
            <Folder />
            {name}
          </summary>
          {folders(sub, depth + 1)}
        </details>
      ))}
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
                <button className="btn" disabled={!profiles.length} onClick={download}>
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
              {t('From MobaXterm, PuTTY, OpenSSH or Alpty', 'Aus MobaXterm, PuTTY, OpenSSH oder Alpty')}
            </small>
          </div>
          <ChevronRight size={18} />
        </button>
      )}
      {menu && (
        <div className="popup" style={{ left: menu.x, top: menu.y }}>
          <button onClick={() => open(menu.p)}>
            <FolderOpen />
            {t('Open', 'Öffnen')}
          </button>
          {profiles.some((p) => p.id === menu.p.id) && (
            <button onClick={() => edit(menu.p)}>
              <Pencil />
              {t('Edit', 'Bearbeiten')}
            </button>
          )}
          <button onClick={() => duplicate(menu.p)}>
            <Copy />
            {all.some((p) => p.id === menu.p.id)
              ? t('Duplicate', 'Duplizieren')
              : t('Save as profile', 'Als Profil speichern')}
          </button>
          {all.some((p) => p.id === menu.p.id) && (
            <button onClick={() => toggle(menu.p)}>
              <Star />
              {stars.includes(menu.p.id)
                ? t('Remove from favorites', 'Stern entfernen')
                : t('Add to favorites', 'Favorit markieren')}
            </button>
          )}
          {profiles.some((p) => p.id === menu.p.id) && (
            <button className="danger" onClick={() => remove(menu.p)}>
              <Trash2 />
              {t('Delete', 'Löschen')}
            </button>
          )}
        </div>
      )}
    </div>
  )
}
