import { useEffect, useState } from 'react'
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
    [error, setError] = useState('')
  const types: Protocol[] = ['ssh', 'sftp', 'rdp', 'vnc', 'telnet', 'x11']
  return (
    <section className="quick" aria-labelledby="quick-title">
      <div className="quick-head">
        <h1 id="quick-title">Schnellverbindung</h1>
        <button className="local-start" onClick={() => open(local)}>
          <SquareTerminal size={16} /> Lokales Terminal <kbd>{mod}T</kbd>
        </button>
      </div>
      <form
        className="quickform"
        onSubmit={(e) => {
          e.preventDefault()
          try {
            if (!host.trim()) {
              create(type)
              return
            }
            open(quickProfile(type, host))
            setError('')
          } catch (err) {
            setError((err as Error).message)
          }
        }}
      >
        <div className="quicktype">
          <select
            aria-label="Protokoll"
            value={type}
            onChange={(e) => {
              setType(e.target.value as Protocol)
              setError('')
            }}
          >
            {types.map((t) => (
              <option value={t} key={t}>
                {names[t]}
              </option>
            ))}
          </select>
          <ChevronDown size={15} />
        </div>
        <input
          id="quick"
          aria-label="Verbindungsziel"
          autoComplete="off"
          autoCorrect="off"
          spellCheck={false}
          placeholder={type === 'telnet' || type === 'vnc' ? 'host:port' : 'benutzer@host:port'}
          value={host}
          onChange={(e) => {
            setHost(e.target.value)
            setError('')
          }}
        />
        {!host && <kbd>{mod}L</kbd>}
        <button className="btn primary" type="submit" aria-label="Verbinden">
          Verbinden <CornerDownLeft size={16} />
        </button>
      </form>
      {error && <Notice>{error}</Notice>}
      <div className="protocols" role="group" aria-label="Sitzung anlegen">
        {(['ssh', 'sftp', 'rdp', 'vnc', 'serial'] as const).map((t) => (
          <button
            key={t}
            onClick={() => create(t)}
            title={t === 'serial' ? 'Neue serielle Sitzung' : 'Neue ' + names[t] + '-Sitzung'}
          >
            <ProtocolIcon type={t} size={16} /> {names[t]}
          </button>
        ))}
        <button onClick={() => create()} title="Weitere Protokolle">
          <Ellipsis size={16} />
          Mehr
        </button>
      </div>
    </section>
  )
}
const titles = { home: 'Meine Sitzungen', profiles: 'Sitzungen', favorites: 'Favoriten', recent: 'Verlauf' }
export default function Library(props: Props) {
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
              ? new Date(time).toLocaleString('de-CH', {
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
              title={favorite ? 'Aus Favoriten entfernen' : 'Zu Favoriten hinzufügen'}
              onClick={() => toggle(p)}
            >
              <Star fill={favorite ? 'currentColor' : 'none'} />
            </IconBtn>
          )}
          <IconBtn title="Sitzungsmenü" onClick={popup}>
            <Ellipsis />
          </IconBtn>
          <IconBtn title={type === 'local_shell' ? 'Terminal öffnen' : 'Verbinden'} onClick={() => open(p)}>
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
            (sort?.descending ? -1 : 1) * sortLabel(a).localeCompare(sortLabel(b), 'de', { numeric: true }),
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
                Alle anzeigen <ArrowRight />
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
                  Exportieren
                </button>
                <button className="btn" onClick={upload}>
                  <FileUp />
                  Importieren
                </button>
                <button className="btn primary" onClick={() => create()}>
                  <Plus />
                  Neue Sitzung
                </button>
              </>
            ) : page === 'recent' ? (
              <button disabled={!recent.length} className="btn" onClick={clear}>
                <Trash2 />
                Verlauf leeren
              </button>
            ) : null}
          </PageHead>
          <div className="filterbar">
            <div className="searchfield">
              <Search />
              <input
                type="search"
                aria-label="Sitzungen suchen"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Name, Host, Ordner oder Tag suchen"
              />
            </div>
            <div className="segments">
              <IconBtn title="Liste" className={!grid ? 'active' : ''} onClick={() => useGrid(false)}>
                <List />
              </IconBtn>
              <IconBtn title="Raster" className={grid ? 'active' : ''} onClick={() => useGrid(true)}>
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
                  ['protocol', 'Protokoll'],
                  ['folder', 'Ordner'],
                ] as const
              ).map(([id, label]) => (
                <button
                  key={id}
                  disabled={!profiles.length}
                  aria-pressed={order === id}
                  title={
                    order !== id
                      ? 'Aufsteigend sortieren'
                      : sort?.descending
                        ? 'Sortierung zurücksetzen'
                        : 'Absteigend sortieren'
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
            query ? 'Keine Treffer' : page === 'favorites' ? 'Noch keine Favoriten' : 'Noch keine Sitzungen'
          }
        >
          <p>
            {query
              ? 'Versuche einen anderen Suchbegriff.'
              : page === 'favorites'
                ? 'Markiere eine Sitzung mit dem Stern.'
                : 'Hier erscheinen deine zuletzt verwendeten Verbindungen.'}
          </p>
        </Empty>
      )}
      {!profiles.length && (home || page === 'profiles') && (
        <button className="importpanel" onClick={upload}>
          <FileUp size={17} />
          <div>
            <strong>Sitzungen importieren</strong>
            <small>Aus MobaXterm, PuTTY, OpenSSH oder Alpty</small>
          </div>
          <ChevronRight size={18} />
        </button>
      )}
      {menu && (
        <div className="popup" style={{ left: menu.x, top: menu.y }}>
          <button onClick={() => open(menu.p)}>
            <FolderOpen />
            Öffnen
          </button>
          {profiles.some((p) => p.id === menu.p.id) && (
            <button onClick={() => edit(menu.p)}>
              <Pencil />
              Bearbeiten
            </button>
          )}
          <button onClick={() => duplicate(menu.p)}>
            <Copy />
            {all.some((p) => p.id === menu.p.id) ? 'Duplizieren' : 'Als Profil speichern'}
          </button>
          {all.some((p) => p.id === menu.p.id) && (
            <button onClick={() => toggle(menu.p)}>
              <Star />
              {stars.includes(menu.p.id) ? 'Stern entfernen' : 'Favorit markieren'}
            </button>
          )}
          {profiles.some((p) => p.id === menu.p.id) && (
            <button className="danger" onClick={() => remove(menu.p)}>
              <Trash2 />
              Löschen
            </button>
          )}
        </div>
      )}
    </div>
  )
}
