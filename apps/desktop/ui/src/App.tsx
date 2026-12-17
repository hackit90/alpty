import { useCallback, useEffect, useRef, useState } from 'react'
import {
  Activity,
  ArrowLeftRight,
  Clapperboard,
  Braces,
  RadioTower as BroadcastIcon,
  Check,
  Clock3,
  Columns2,
  FileUp,
  House,
  Keyboard,
  LockKeyhole,
  LockKeyholeOpen,
  PanelLeft,
  Plus,
  Rows2,
  Search,
  Server,
  Settings2,
  SquareTerminal,
  Star,
  Terminal,
  Trash2,
  X,
  Monitor,
  type LucideIcon,
} from 'lucide-react'
import * as api from './api'
import type { SessionProfile, Connection, Protocol } from './api'
import { IconBtn, Modal, mac, mod, native, protocols, useStored, ProtocolIcon } from './common'
import { address, profile, local } from './profiles'
import Library, { type LibraryPage, type Visit } from './Library'
import { Connect, ImportDialog, type Draft } from './Connect'
import { Broadcast, defaults, Palette, Settings, Shortcuts, Snippets } from './Utilities'
import TerminalPane, { type PaneHandle } from './TerminalPane'
import Tunnels from './Tunnels'
import Network from './Network'
import Vault from './Vault'
import Playback from './Playback'
import { ThemeSwitch } from './ThemePicker'
import { choices, resolveTheme, themes } from './themes'
import { getCurrentWindow } from '@tauri-apps/api/window'

type Page = LibraryPage | 'tunnels' | 'network' | 'snippets' | 'vault' | 'settings' | 'terminals' | 'playback'
const nav: [Page, string, LucideIcon][] = [
  ['home', 'Übersicht', House],
  ['profiles', 'Sitzungen', Server],
  ['favorites', 'Favoriten', Star],
  ['recent', 'Verlauf', Clock3],
  ['snippets', 'Snippets', Braces],
  ['tunnels', 'SSH-Tunnel', ArrowLeftRight],
  ['network', 'Netzwerk', Activity],
  ['vault', 'Tresor', LockKeyhole],
  ['playback', 'Aufnahmen', Clapperboard],
]
const defaultInfo: api.LocalInfo = { os: '', shell: '', username: '', home: '', arch: '', hostname: '' }
type Overlay = 'palette' | 'shortcuts' | 'import' | 'broadcast' | 'split' | 'snippets' | 'more'
const sessionId = () => crypto.randomUUID()
type Confirm = { title: string; msg: string; label: string; fn: () => void }
export default function App() {
  const [page, show] = useState<Page>('home'),
    [overlay, modal] = useState<Overlay>()
  const [draft, configure] = useState<Draft>(),
    [confirm, ask] = useState<Confirm>()
  const [prefs, setPrefs] = useStored('settings', defaults),
    [collapsed, collapse] = useStored('collapsed', false)
  const [systemLight, system] = useState(matchMedia('(prefers-color-scheme:light)').matches)
  const choice = choices.includes(prefs.theme) ? prefs.theme : 'neon'
  const resolved = resolveTheme(choice, systemLight)
  const { light, style } = themes[resolved]
  const [info, setInfo] = useState(defaultInfo),
    [version, setVersion] = useState('')
  const [stars, setStars] = useStored<string[]>('favorites', []),
    [recent, visits] = useStored<Visit[]>('history', [])
  const [profiles, setProfiles] = useState<SessionProfile[]>([]),
    [snippets, setSnippets] = useState<api.Snippet[]>([])
  const [unlocked, setUnlocked] = useState(false)
  const [tabs, setTabs] = useState<Connection[]>([]),
    [active, activate] = useState('')
  const [split, group] = useState<string[]>([]),
    [vertical, stack] = useState(false)
  const [picked, pick] = useState<string[]>([]),
    [stacked, orient] = useState(false)
  const [toast, message] = useState('')
  const [renaming, rename] = useState<Connection>()
  const openTabs = useRef(tabs)
  openTabs.current = tabs
  const toastTimer = useRef<number>(),
    handles = useRef(new Map<string, PaneHandle>())
  const notify = useCallback((s: string) => {
    message(s)
    clearTimeout(toastTimer.current)
    toastTimer.current = window.setTimeout(() => message(''), 4500)
  }, [])
  const report = useCallback((e: unknown) => notify(String(e)), [notify])
  const reload = useCallback(async () => setProfiles(await api.sessionList()), [])
  const refresh = useCallback(async () => setSnippets(await api.snippetList()), [])
  const lock = useCallback(async () => {
    await api.vaultLock()
    setUnlocked(false)
  }, [])
  const unlock = async (pw: string) => {
    await api.vaultUnlock(pw)
    setUnlocked(true)
  }
  const current = tabs.find((t) => t.id === active)
  const terminals = tabs.filter((t) => t.profile.session.type !== 'sftp' && t.state === 'connected')
  const count = tabs.filter((t) => t.state === 'connected').length
  const remember = (p: SessionProfile) => {
    if (!prefs.history) return
    const visit = { profile: p, time: Date.now() }
    visits((prev) =>
      [
        visit,
        ...prev.filter(
          (v) =>
            v.profile.id !== p.id &&
            (address(v.profile) !== address(p) || v.profile.session.type !== p.session.type),
        ),
      ].slice(0, 50),
    )
  }
  useEffect(() => {
    if (!native) return
    reload().catch(report)
    refresh().catch(report)
    api.vaultIsUnlocked().then(setUnlocked).catch(report)
    api.appVersion().then(setVersion).catch(report)
    api.invoke<api.LocalInfo>('local_info').then(setInfo).catch(report)
  }, [reload, refresh, report])
  useEffect(() => {
    const q = matchMedia('(prefers-color-scheme:light)'),
      change = () => system(q.matches)
    q.addEventListener('change', change)
    return () => q.removeEventListener('change', change)
  }, [])
  useEffect(() => {
    if (!unlocked) return
    let idle = Date.now()
    const check = () => {
      if (Date.now() - idle >= prefs.autoLock * 60000)
        lock()
          .then(() => notify('Tresor automatisch gesperrt.'))
          .catch(report)
    }
    const reset = () => {
      check()
      idle = Date.now()
    }
    const events = ['keydown', 'pointerdown', 'wheel']
    events.forEach((e) => window.addEventListener(e, reset, true))
    const interval = setInterval(check, 5000)
    window.addEventListener('focus', check)
    return () => {
      clearInterval(interval)
      window.removeEventListener('focus', check)
      events.forEach((e) => window.removeEventListener(e, reset, true))
    }
  }, [prefs.autoLock, unlocked, lock, notify, report])
  useEffect(() => {
    if (page === 'terminals')
      document.getElementById('tab-' + active)?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [active, page])
  const select = (id: string) => {
    show('terminals')
    activate(id)
    if (!split.includes(id)) group([])
    requestAnimationFrame(() => handles.current.get(id)?.focus())
  }
  const close = () => modal(undefined)
  const closeTab = (id: string) => {
    const remaining = openTabs.current.filter((t) => t.id !== id)
    setTabs((prev) => prev.filter((t) => t.id !== id))
    const next = split.filter((s) => s !== id)
    group(next.length > 1 ? next : [])
    if (active === id) {
      activate(
        next[0] || remaining[Math.max(openTabs.current.findIndex((t) => t.id === id) - 1, 0)]?.id || '',
      )
    }
    if (!remaining.length && page === 'terminals') show('home')
  }
  const requestClose = (id: string) => {
    const t = tabs.find((t) => t.id === id)
    if (t && (t.state === 'connected' || handles.current.get(id)?.hasRecording()))
      ask({
        title: 'Sitzung schließen?',
        msg:
          'Die Verbindung zu „' +
          (t.title || t.profile.name) +
          '“ wird beendet. Nicht gespeicherte Aufnahmen gehen verloren.',
        label: 'Schließen',
        fn: () => closeTab(id),
      })
    else closeTab(id)
  }
  const create = (t?: Protocol) => {
    if (!t) {
      modal('more')
      return
    }
    configure({ initial: profile(t), mode: 'create' })
  }
  const save = async (p: SessionProfile) => {
    await api.sessionSave(p)
    await reload()
    visits((old) => old.map((v) => (v.profile.id === p.id ? { ...v, profile: p } : v)))
    notify('Sitzung gespeichert.')
  }
  const start = async (p: SessionProfile, c?: api.Credentials, replace?: string, add = false) => {
    if (!native) throw Error('Verbindungen stehen in der Desktop-App zur Verfügung.')
    if (['rdp', 'vnc'].includes(p.session.type)) {
      await api.invoke('remote_desktop_open', { session: p.session })
      remember(p)
      notify('An den externen Client übergeben.')
      return
    }
    const id = sessionId()
    const duplicates = tabs.filter((t) => t.profile.name === p.name && t.id !== replace)
    let number = duplicates.length + 1
    while (tabs.some((t) => t.title === p.name + ' ' + number)) number++
    const title =
      tabs.find((t) => t.id === replace)?.title || (duplicates.length ? p.name + ' ' + number : undefined)
    const next: Connection = { id, profile: p, title, credentials: c, state: 'opening' }
    setTabs((prev) => [...prev.filter((t) => t.id !== replace), next])
    if (add && active) group([...(split.length ? split : [active]), id])
    else if (replace && split.includes(replace)) group(split.map((key) => (key === replace ? id : key)))
    else group([])
    activate(id)
    show('terminals')
  }
  const open = (p: SessionProfile, replace?: string) => {
    const s = p.session
    if (s.type === 'local_shell' || s.type === 'serial') start(p, undefined, replace).catch(report)
    else configure({ initial: p, mode: 'connect', replace })
  }
  const status = (tab: Connection, backendId?: string) => {
    if (tab.state === 'opening' && backendId && openTabs.current.some((t) => t.id === tab.id))
      remember(tab.profile)
    setTabs((prev) =>
      prev.map((t) =>
        t.id === tab.id
          ? { ...t, state: backendId ? 'connected' : 'closed', backendId, credentials: undefined }
          : t,
      ),
    )
  }
  const localShell = () => open(local)
  useEffect(() => {
    if (!native) return
    const w = getCurrentWindow()
    const release = w.onCloseRequested((event) => {
      if (!openTabs.current.some((t) => t.state !== 'closed' || handles.current.get(t.id)?.hasRecording()))
        return
      event.preventDefault()
      ask({
        title: 'Fenster schließen?',
        label: 'Alle beenden',
        msg: 'Alle laufenden Sitzungen werden beendet. Ungespeicherte Aufnahmen gehen verloren.',
        fn: () => w.destroy().catch(report),
      })
    })
    return () => {
      release.then((off) => off()).catch(report)
    }
  }, [report])
  const remove = (p: SessionProfile) =>
    ask({
      title: 'Sitzung löschen?',
      msg: '„' + p.name + '“ wird aus deinen gespeicherten Sitzungen und dem Verlauf entfernt.',
      label: 'Löschen',
      fn: () =>
        api
          .sessionDelete(p.id)
          .then(async () => {
            setStars((s) => s.filter((id) => id !== p.id))
            visits((v) => v.filter((t) => t.profile.id !== p.id))
            await reload()
          })
          .catch(report),
    })
  const upload = () => modal('import')
  const download = () =>
    api
      .invoke<boolean>('session_export')
      .then((ok) => {
        if (ok) notify('Profile ohne Zugangsdaten exportiert.')
      })
      .catch(report)
  const toggle = (p: SessionProfile) =>
    setStars((old) => (old.includes(p.id) ? old.filter((id) => id !== p.id) : [...old, p.id]))
  const splitLocal = () => {
    if (split.length >= 8) {
      notify('Maximal acht Bereiche.')
      return
    }
    start(local, undefined, undefined, page === 'terminals').catch(report)
  }
  const splitOptions = () => {
    pick(split.length ? split : [active])
    orient(vertical)
    modal('split')
  }
  const paste = (text: string) => {
    const insert = () => {
      show('terminals')
      close()
      requestAnimationFrame(() => handles.current.get(active)?.paste(text))
    }
    if (/[\x00-\x1f\x7f]/.test(text))
      ask({
        title: 'Mehrzeiliges Snippet einfügen?',
        msg:
          'Steuerzeichen und Zeilenumbrüche können Befehle unmittelbar ausführen. Ziel ist „' +
          (current?.title || current?.profile.name) +
          '“.',
        label: 'Einfügen',
        fn: insert,
      })
    else insert()
  }
  useEffect(() => {
    function keys(e: KeyboardEvent) {
      if ((!e.metaKey && (!e.ctrlKey || mac)) || e.altKey) return
      if (document.querySelector('dialog[open]')) return
      // In a terminal Ctrl+D, Ctrl+W, Ctrl+K and Ctrl+B belong to the shell.
      if (!mac && e.ctrlKey && !e.shiftKey && e.target instanceof Element && e.target.closest('.xterm'))
        return
      const key = e.key.toLowerCase()
      if (key === 'n') create()
      else if (key === 't') localShell()
      else if (key === 'k') modal('palette')
      else if (key === 'l') {
        show('home')
        requestAnimationFrame(() => document.querySelector<HTMLInputElement>('#quick')?.select())
      } else if (key === 'b') collapse(!collapsed)
      else if (key === ',') show('settings')
      else if (key === 'w' && active && page === 'terminals') requestClose(active)
      else if (key === 'd' && page === 'terminals') splitLocal()
      else if (key === 'f' && page === 'terminals') handles.current.get(active)?.find()
      else if (['+', '=', '-'].includes(key))
        setPrefs({ ...prefs, fontSize: Math.max(10, Math.min(26, prefs.fontSize + (key === '-' ? -1 : 1))) })
      else if (/^[1-9]$/.test(key) && tabs[+key - 1]) select(tabs[+key - 1].id)
      else return
      e.preventDefault()
      e.stopPropagation()
    }
    window.addEventListener('keydown', keys, true)
    return () => window.removeEventListener('keydown', keys, true)
  })
  const link = ([id, label, Icon]: [Page, string, LucideIcon]) => (
    <button
      key={id}
      title={collapsed ? label : undefined}
      aria-label={label}
      aria-current={page === id ? 'page' : undefined}
      className={'navlink ' + (page === id ? 'selected' : '')}
      onClick={() => show(id)}
    >
      <Icon />
      <span>{label}</span>
      {id === 'profiles' && !!profiles.length && <small>{profiles.length}</small>}
      {id === 'vault' && unlocked && <i className="dot connected" />}
    </button>
  )
  const pinned = [local, ...profiles].filter((p) => stars.includes(p.id)).slice(0, 5)
  const library = ['home', 'profiles', 'favorites', 'recent'].includes(page)
  const activateTab = page === 'terminals'
  const shown = activateTab ? (split.length ? split : [active]) : []
  const columns =
    shown.length < 2
      ? 1
      : shown.length === 2 && vertical
        ? 1
        : shown.length <= 4
          ? 2
          : shown.length <= 6
            ? 3
            : 4
  const snip = (
    <Snippets
      refresh={refresh}
      snippets={snippets}
      notify={notify}
      paste={terminals.some((t) => t.id === active) ? paste : undefined}
    />
  )
  return (
    <div
      data-theme={resolved}
      style={style}
      className={
        'app ' + (light ? 'light ' : '') + (collapsed ? 'collapsed ' : '') + (mac && native ? 'mac' : '')
      }
    >
      <header data-tauri-drag-region="">
        <button className="logo" title="Übersicht" onClick={() => show('home')}>
          <span className="logoicon">
            <Terminal size={21} strokeWidth={2.8} />
            <i />
          </span>
          Alpty
        </button>
        <IconBtn title="Seitenleiste umschalten" onClick={() => collapse(!collapsed)}>
          <PanelLeft />
        </IconBtn>
        <button className="global" onClick={() => modal('palette')}>
          <Search />
          <span>Sitzungen und Befehle</span>
          <kbd>{mod}K</kbd>
        </button>
        <div className="righttools">
          <ThemeSwitch value={choice} change={(theme) => setPrefs({ ...prefs, theme })} />
          <IconBtn title="Tastenkürzel" onClick={() => modal('shortcuts')}>
            <Keyboard />
          </IconBtn>
          <span className="divider" />
          <button className="vaultlink" onClick={() => (unlocked ? lock().catch(report) : show('vault'))}>
            {unlocked ? <LockKeyholeOpen className="mint" /> : <LockKeyhole />}Tresor{' '}
            {unlocked ? 'sperren' : 'gesperrt'}
          </button>
        </div>
      </header>
      <aside className="sidebar">
        <button className="newsession" onClick={() => create()} title="Neue Sitzung">
          <Plus size={18} />
          <span>Neue Sitzung</span>
          <kbd>{mod}N</kbd>
        </button>
        <nav>
          {nav.slice(0, 4).map(link)}
          <h4>Werkzeuge</h4>
          {nav.slice(4).map(link)}
          {!collapsed && pinned.length > 0 && (
            <>
              <h4>Schnellzugriff</h4>
              {pinned.map((p) => (
                <button className="navlink" key={p.id} title={address(p)} onClick={() => open(p)}>
                  <ProtocolIcon type={p.session.type} />
                  <span className="truncate">{p.name}</span>
                </button>
              ))}
            </>
          )}
        </nav>
        <div className="lower">
          <button className="navlink" title="Sitzungen importieren" onClick={upload}>
            <FileUp />
            <span>Importieren</span>
          </button>
          {link(['settings', 'Einstellungen', Settings2])}
        </div>
      </aside>
      <main>
        {tabs.length > 0 && (
          <div className="tabline">
            <div className="tabstrip">
              <IconBtn
                title="Übersicht"
                className={page === 'home' ? 'lit' : ''}
                onClick={() => show('home')}
              >
                <House />
              </IconBtn>
              {tabs.map((t) => (
                <div
                  className={
                    'tab ' +
                    (shown.includes(t.id) ? 'open ' : '') +
                    (activateTab && active === t.id ? 'active' : '')
                  }
                  key={t.id}
                  id={'tab-' + t.id}
                >
                  <button
                    className="tabname"
                    onDoubleClick={() => rename(t)}
                    onContextMenu={(e) => {
                      e.preventDefault()
                      rename(t)
                    }}
                    onClick={() => select(t.id)}
                    title={(t.title || t.profile.name) + ' · ' + address(t.profile)}
                  >
                    <ProtocolIcon type={t.profile.session.type} size={15} />
                    <span className="truncate">{t.title || t.profile.name}</span>
                    <i className={'dot ' + t.state} />
                  </button>
                  <IconBtn title={'Tab schließen · ' + t.profile.name} onClick={() => requestClose(t.id)}>
                    <X />
                  </IconBtn>
                </div>
              ))}
              <IconBtn title="Lokales Terminal öffnen" onClick={localShell}>
                <Plus />
              </IconBtn>
            </div>
            <div className="actions">
              <IconBtn title="Ansicht teilen" onClick={splitOptions}>
                <Columns2 />
              </IconBtn>
              <IconBtn
                title="An mehrere Terminals senden"
                disabled={!terminals.length}
                onClick={() => modal('broadcast')}
              >
                <BroadcastIcon />
              </IconBtn>
            </div>
          </div>
        )}
        <div className="workspace">
          {library && (
            <Library
              key={page}
              page={page as LibraryPage}
              profiles={profiles}
              info={info}
              stars={stars}
              recent={recent}
              show={show}
              open={(p) => open(p)}
              toggle={toggle}
              create={create}
              upload={upload}
              download={download}
              remove={remove}
              edit={(p) => configure({ initial: p, mode: 'edit' })}
              duplicate={(p) =>
                configure({ initial: { ...p, id: sessionId(), name: p.name + ' (Kopie)' }, mode: 'create' })
              }
              clear={() =>
                ask({
                  title: 'Verlauf leeren?',
                  msg: 'Deine gespeicherten Sitzungen bleiben erhalten.',
                  label: 'Leeren',
                  fn: () => visits([]),
                })
              }
            />
          )}
          {page === 'snippets' && snip}
          {page === 'playback' && <Playback prefs={prefs} light={light} />}
          {page === 'network' && <Network />}
          {page === 'tunnels' && <Tunnels tabs={tabs} connect={() => create('ssh')} />}
          {page === 'vault' && <Vault unlocked={unlocked} unlock={unlock} lock={lock} notify={notify} />}
          {page === 'settings' && (
            <Settings
              systemLight={systemLight}
              prefs={{ ...prefs, theme: choice }}
              set={(next) => {
                if (!next.history) visits([])
                setPrefs(next)
              }}
              shortcuts={() => modal('shortcuts')}
            />
          )}
          <div
            className={'panes ' + (shown.length > 1 ? 'multi' : '')}
            hidden={!activateTab}
            style={{ gridTemplateColumns: 'repeat(' + columns + ',minmax(0,1fr))' }}
          >
            {tabs.map((t) => (
              <TerminalPane
                key={t.id}
                tab={t}
                ref={(r) => {
                  if (r) handles.current.set(t.id, r)
                  else handles.current.delete(t.id)
                }}
                active={activateTab && t.id === active}
                visible={shown.includes(t.id)}
                activate={() => activate(t.id)}
                close={() => requestClose(t.id)}
                retry={() =>
                  handles.current.get(t.id)?.hasRecording()
                    ? ask({
                        title: 'Aufnahme verwerfen?',
                        msg: 'Speichere die Aufnahme vor dem erneuten Verbinden, wenn du sie behalten möchtest.',
                        label: 'Verwerfen',
                        fn: () => open(t.profile, t.id),
                      })
                    : open(t.profile, t.id)
                }
                snippets={() => modal('snippets')}
                notify={notify}
                update={(backendId) => status(t, backendId)}
                prefs={prefs}
                light={light}
              />
            ))}
          </div>
        </div>
      </main>
      <footer>
        <i className={'dot ' + (native ? 'connected' : 'opening')} />
        {native ? 'Bereit' : 'Webvorschau'}
        <span className="divider" />
        <Monitor size={13} />
        {count} {count === 1 ? 'aktive Sitzung' : 'aktive Sitzungen'}
        <div className="grow" />
        {info.os && (
          <>
            <Terminal size={14} />
            {info.shell}
            <span className="divider" />
            {info.os} · {info.arch === 'aarch64' ? 'ARM64' : info.arch}
            <span className="divider" />
          </>
        )}
        {version && 'v' + version}
      </footer>
      {draft && (
        <Connect
          {...draft}
          saved={profiles}
          info={info}
          save={save}
          start={(p, c) => start(p, c, draft.replace)}
          close={() => configure(undefined)}
          unlocked={unlocked}
          unlock={unlock}
        />
      )}
      {overlay === 'more' && (
        <Modal title="Neue Sitzung" icon={Plus} close={close} wide>
          <div className="picker">
            {(Object.keys(protocols) as Protocol[]).map((t) => (
              <button
                key={t}
                onClick={() => {
                  close()
                  if (t === 'local_shell') localShell()
                  else create(t)
                }}
              >
                <ProtocolIcon type={t} box size={19} />
                <div>
                  <strong>
                    {t === 'local_shell' ? 'Terminal' : t === 'serial' ? 'Seriell' : t.toUpperCase()}
                  </strong>
                  <small>{protocols[t][2]}</small>
                </div>
              </button>
            ))}
          </div>
        </Modal>
      )}
      {overlay === 'import' && (
        <ImportDialog
          close={close}
          done={async (n) => {
            await reload()
            show('profiles')
            notify(n + ' Sitzungen hinzugefügt.')
          }}
        />
      )}
      {overlay === 'shortcuts' && <Shortcuts close={close} />}
      {overlay === 'palette' && (
        <Palette
          close={close}
          choices={[
            { name: 'Lokales Terminal öffnen', hint: mod + 'T', icon: SquareTerminal, action: localShell },
            { name: 'Neue Sitzung', hint: mod + 'N', icon: Plus, action: () => create() },
            ...tabs.map((t) => ({
              name: t.title || t.profile.name,
              hint: 'Zum Tab wechseln',
              icon: protocols[t.profile.session.type][0],
              action: () => select(t.id),
            })),
            ...profiles.map((p) => ({
              name: p.name,
              hint: [address(p), p.folder, ...p.tags].join(' '),
              icon: protocols[p.session.type][0],
              action: () => open(p),
            })),
            ...nav.map(([id, name, icon]) => ({ name, icon, action: () => show(id) })),
            { name: 'Sitzungen importieren', icon: FileUp, action: upload },
            { name: 'Einstellungen', icon: Settings2, action: () => show('settings') },
          ]}
        />
      )}
      {overlay === 'snippets' && (
        <Modal title="Ins Terminal einfügen" icon={Braces} close={close} wide>
          {snip}
        </Modal>
      )}
      {overlay === 'broadcast' && (
        <Broadcast
          tabs={terminals}
          close={close}
          send={async (ids, data) => {
            for (const id of ids) {
              const handle = handles.current.get(id)
              if (!handle) throw Error('Sitzung beendet.')
              await handle.write(data)
            }
            notify('Eingabe gesendet.')
          }}
        />
      )}
      {overlay === 'split' && (
        <Modal title="Ansicht teilen" icon={Columns2} close={close}>
          <div className="stack">
            <div className="segments">
              <button className={!stacked ? 'active' : ''} onClick={() => orient(false)}>
                <Columns2 />
                Nebeneinander
              </button>
              <button className={stacked ? 'active' : ''} onClick={() => orient(true)}>
                <Rows2 />
                Untereinander
              </button>
            </div>
            <p>Bis zu acht Tabs auswählen. Ab drei Tabs wird ein Raster verwendet.</p>
            <div className="picklist">
              {tabs.map((t) => (
                <label key={t.id} className="check">
                  <input
                    type="checkbox"
                    checked={picked.includes(t.id)}
                    onChange={(e) =>
                      pick(e.target.checked ? [...picked, t.id] : picked.filter((id) => id !== t.id))
                    }
                  />
                  {t.title || t.profile.name}
                  <small>{t.id.slice(0, 6)}</small>
                </label>
              ))}
            </div>
            <div className="bottom">
              <button
                className="btn"
                disabled={!picked.length || picked.length >= 8}
                onClick={() => {
                  close()
                  stack(stacked)
                  const id = sessionId()
                  setTabs((ts) => [
                    ...ts,
                    { id, profile: local, title: local.name + ' ' + (ts.length + 1), state: 'opening' },
                  ])
                  group([...picked, id])
                  activate(id)
                  show('terminals')
                }}
              >
                <Plus />
                Terminal hinzufügen
              </button>
              <button
                className="btn primary"
                disabled={!picked.length || picked.length > 8}
                onClick={() => {
                  stack(stacked)
                  group(picked.length > 1 ? picked : [])
                  activate(picked[0])
                  show('terminals')
                  close()
                }}
              >
                <Check />
                Anwenden
              </button>
            </div>
          </div>
        </Modal>
      )}
      {renaming && (
        <Modal title="Tab umbenennen" close={() => rename(undefined)}>
          <form
            className="stack"
            onSubmit={(e) => {
              e.preventDefault()
              const title = String(new FormData(e.currentTarget).get('title') || '').trim()
              setTabs((prev) => prev.map((t) => (t.id === renaming.id ? { ...t, title } : t)))
              rename(undefined)
            }}
          >
            <label>
              Name
              <input
                name="title"
                autoFocus
                required
                maxLength={100}
                defaultValue={renaming.title || renaming.profile.name}
              />
            </label>
            <button className="btn primary">Umbenennen</button>
          </form>
        </Modal>
      )}
      {confirm && (
        <Modal
          title={confirm.title}
          icon={confirm.label === 'Löschen' ? Trash2 : undefined}
          close={() => ask(undefined)}
        >
          <div className="stack">
            <p>{confirm.msg}</p>
            <div className="bottom">
              <button className="btn" onClick={() => ask(undefined)}>
                Abbrechen
              </button>
              <button
                className="btn redbtn"
                onClick={() => {
                  ask(undefined)
                  confirm.fn()
                }}
              >
                {confirm.label}
              </button>
            </div>
          </div>
        </Modal>
      )}
      {toast && (
        <button className="toast" role="status" onClick={() => message('')}>
          {toast}
          <X size={15} />
        </button>
      )}
    </div>
  )
}
