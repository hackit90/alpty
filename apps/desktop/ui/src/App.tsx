import { useWorkspace, Restored, TabActions, copyOutputLabel, type Layout } from './Workspace'
import { Parameters } from './ParameterDialog'
import { parameterNames } from './parameters'
import Macros, { type Operation } from './Macros'
import { isTerminal, labelFor, targetOf, targetsReady, type Target } from './targets'
import MacroDock, { PlaybackSummary, type RunResult } from './MacroDock'
import { logoSrc } from './Marks'
import { useSyncExternalStore, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import {
  Activity,
  ListVideo,
  GitBranch,
  Video,
  ArrowLeftRight,
  Clapperboard,
  Braces,
  RadioTower as BroadcastIcon,
  Check,
  Clock3,
  Columns2,
  LayoutGrid,
  Copy,
  CopyPlus,
  FileUp,
  House,
  Keyboard,
  LockKeyhole,
  LockKeyholeOpen,
  PanelLeft,
  Plus,
  RefreshCw,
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
import { IconBtn, Modal, mac, native, protocols, useStored, ProtocolIcon } from './common'
import { commands, keyLabel, listen, shortcuts, type Command } from './shortcuts'
import { address, profile, local, tabTitle } from './profiles'
import Library, { type LibraryPage, type Visit } from './Library'
import { Connect, ImportDialog, type Draft } from './Connect'
import { Broadcast, defaults, Palette, Settings, Shortcuts, Snippets } from './Utilities'
import DesktopPane from './DesktopPane'
import TerminalPane, { type PaneHandle } from './TerminalPane'
import Tunnels from './Tunnels'
import Network from './Network'
import GitView from './GitView'
import Vault, { useVaultTimeout } from './Vault'
import Playback from './Playback'
import { language, subscribeLanguage, t as tr } from './i18n'
import { LanguagePicker, ThemeSwitch } from './ThemePicker'
import { choices, resolveTheme, themes } from './themes'
import { getCurrentWindow } from '@tauri-apps/api/window'

type Page =
  | LibraryPage
  | 'macros'
  | 'tunnels'
  | 'network'
  | 'git'
  | 'snippets'
  | 'vault'
  | 'settings'
  | 'terminals'
  | 'playback'
const defaultInfo: api.LocalInfo = { os: '', shell: '', username: '', home: '', arch: '', hostname: '' }
type Overlay = 'palette' | 'shortcuts' | 'import' | 'broadcast' | 'split' | 'snippets' | 'more'
const sessionId = () => crypto.randomUUID()
type Confirm = { title: string; msg: string; label: string; fn: () => void }
type Placement = { replace?: string; beside?: Target; addLocal?: boolean }
const canDuplicate = (tab: Connection) => tab.profile.session.type !== 'serial'
const canSplit = (tab: Connection) => canDuplicate(tab) && isTerminal(tab)
const canRestart = (tab: Connection) => tab.state === 'closed' && !tab.dormant
const canCopyOutput = (tab: Connection) =>
  !tab.dormant &&
  (tab.state === 'connected' || tab.state === 'closed') &&
  !['sftp', 'rdp', 'vnc'].includes(tab.profile.session.type)

const lightMode = matchMedia('(prefers-color-scheme:light)')
function subscribeAppearance(changed: () => void) {
  lightMode.addEventListener('change', changed)
  return () => lightMode.removeEventListener('change', changed)
}

export default function App() {
  const locale = useSyncExternalStore(subscribeLanguage, language)
  const nav: [Page, string, LucideIcon][] = [
    ['home', tr('Overview', 'Übersicht'), House],
    ['profiles', tr('Sessions', 'Sitzungen'), Server],
    ['favorites', tr('Favorites', 'Favoriten'), Star],
    ['recent', tr('History', 'Verlauf'), Clock3],
    ['snippets', 'Snippets', Braces],
    ['macros', tr('Macros', 'Makros'), ListVideo],
    ['tunnels', tr('SSH tunnels', 'SSH-Tunnel'), ArrowLeftRight],
    ['network', tr('Network', 'Netzwerk'), Activity],
    ['git', 'Git', GitBranch],
    ['vault', tr('Vault', 'Tresor'), LockKeyhole],
    ['playback', tr('Recordings', 'Aufnahmen'), Clapperboard],
  ]

  const [operation, operate] = useState<Operation>()
  const [summary, setSummary] = useState<RunResult>()
  const heldAction = useRef(new Set<string>())
  const [page, show] = useState<Page>('home'),
    [overlay, modal] = useState<Overlay>()
  const [draft, configure] = useState<Draft & Placement>(),
    [confirm, ask] = useState<Confirm>()
  const [prefs, setPrefs] = useStored('settings', defaults),
    [collapsed, collapse] = useStored('collapsed', false)
  const systemLight = useSyncExternalStore(subscribeAppearance, () => lightMode.matches)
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
    [layout, stack] = useState<Layout>('auto')
  const [picked, pick] = useState<string[]>([]),
    [preset, orient] = useState<Layout>('auto')
  const [loaded, setLoaded] = useState(false)
  const [options, tabMenu] = useState<string>()
  const optionTab = tabs.find((tab) => tab.id === options)
  useWorkspace(!!prefs.restore, profiles, loaded, { tabs, active, layout, split }, (v) => {
    setTabs(v.tabs)
    activate(v.active)
    group(v.split)
    stack(v.layout)
  })
  const [toast, message] = useState('')
  const [renaming, rename] = useState<Connection>()
  const openTabs = useRef(tabs)
  openTabs.current = tabs
  const toastTimer = useRef<number>(),
    handles = useRef(new Map<string, PaneHandle>())
  const revealPair = useRef<string[]>([])
  useEffect(() => {
    for (const id of revealPair.current) {
      if (split.includes(id)) handles.current.get(id)?.revealTerminal()
    }
    revealPair.current = []
  }, [split])
  const notify = useCallback((s: string) => {
    message(s)
    clearTimeout(toastTimer.current)
    toastTimer.current = window.setTimeout(() => message(''), 4500)
  }, [])
  const report = useCallback((e: unknown) => notify(String(e)), [notify])
  useEffect(() => {
    document.documentElement.lang = locale
    if (native) api.invoke('set_ui_language', { language: locale }).catch(report)
  }, [locale, report])
  const reload = useCallback(async () => {
    const updated = await api.sessionList()
    setProfiles(updated)
    setLoaded(true)
    // Refresh idle tabs by profile ID. Never change a live connection in place.
    const saved = new Map([local, ...updated].map((p) => [p.id, p]))
    const obsolete = new Set(
      openTabs.current.filter((t) => t.dormant && !saved.has(t.profile.id)).map((t) => t.id),
    )
    const kept = openTabs.current.filter((t) => !obsolete.has(t.id))
    if (obsolete.size) {
      group((ids) => {
        const valid = ids.filter((id) => !obsolete.has(id))
        return valid.length >= 2 ? valid : []
      })
      activate((id) => (obsolete.has(id) ? kept[0]?.id || '' : id))
      if (!kept.length) show((prev) => (prev === 'terminals' ? 'home' : prev))
    }
    setTabs((prev) =>
      prev
        .filter((t) => !obsolete.has(t.id))
        .map((t) => (t.dormant ? { ...t, profile: saved.get(t.profile.id) ?? t.profile } : t)),
    )
  }, [])
  const refresh = useCallback(async () => setSnippets(await api.snippetList()), [])
  const vaultRevision = useRef(0)
  const [unlocking, setUnlocking] = useState(false)
  const lock = useCallback(async () => {
    ++vaultRevision.current
    setUnlocking(false)
    setUnlocked(false)
    await api.vaultLock()
  }, [])
  const unlock = async (pw: string, create = false) => {
    const revision = ++vaultRevision.current
    setUnlocking(true)
    try {
      await api.vaultUnlock(pw, prefs.autoLock ?? 15, create)
      if (revision === vaultRevision.current) setUnlocked(true)
    } finally {
      if (revision === vaultRevision.current) setUnlocking(false)
    }
  }
  const current = tabs.find((t) => t.id === active)
  const terminals = tabs.filter(isTerminal)
  const visibleIds = split.length ? split : [active]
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
    const revision = vaultRevision.current
    api
      .vaultIsUnlocked()
      .then((open) => {
        if (revision === vaultRevision.current) setUnlocked(open)
      })
      .catch(report)
    api.appVersion().then(setVersion).catch(report)
    api.invoke<api.LocalInfo>('local_info').then(setInfo).catch(report)
  }, [reload, refresh, report])
  useVaultTimeout(
    unlocked,
    prefs.autoLock,
    () => {
      setUnlocked(false)
      notify(tr('Vault locked automatically.', 'Tresor automatisch gesperrt.'))
    },
    report,
  )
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
    if (handles.current.get(id)?.hasTransfers())
      return notify(
        tr(
          'Wait for transfers to finish or cancel them first.',
          'Warte auf die Übertragungen oder brich sie zuerst ab.',
        ),
      )
    const t = tabs.find((t) => t.id === id)
    if (
      t &&
      (t.state === 'connected' || t.state === 'reconnecting' || handles.current.get(id)?.hasRecording())
    )
      ask({
        title: tr('Close session?', 'Sitzung schließen?'),
        msg: tr(
          `This closes “${tabTitle(t)}”. Unsaved recordings will be lost.`,
          `Die Verbindung zu „${tabTitle(t)}“ wird beendet. Nicht gespeicherte Aufnahmen gehen verloren.`,
        ),
        label: tr('Close', 'Schließen'),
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
    notify(tr('Session saved.', 'Sitzung gespeichert.'))
  }
  const paneLimit = tr('You can open up to eight panes.', 'Maximal acht Bereiche.')
  const prepareSplit = (items: SessionProfile[]) => {
    if (items.length < 2 || items.length > 8 || items.some((item) => !profiles.includes(item))) {
      notify(tr('Select the sessions again.', 'Wähle die Sitzungen erneut aus.'))
      return
    }
    // Reuse offline tabs. Only their individual Connect action may start a session.
    const titles = new Set(tabs.map(tabTitle))
    const added = items.map((profile): Connection => {
      let ordinal = 1
      while (titles.has(ordinal === 1 ? profile.name : profile.name + ' ' + ordinal)) ordinal++
      const tab: Connection = {
        id: sessionId(),
        profile,
        dormant: true,
        state: 'closed',
        ordinal: ordinal === 1 ? undefined : ordinal,
      }
      titles.add(tabTitle(tab))
      return tab
    })
    setTabs((current) => [...current, ...added])
    group(added.map((tab) => tab.id))
    stack('auto')
    activate(added[0].id)
    show('terminals')
    requestAnimationFrame(() => document.querySelector<HTMLButtonElement>('.restored.active button')?.focus())
  }
  const start = async (
    p: SessionProfile,
    c?: api.Credentials,
    { replace, beside, addLocal }: Placement = {},
  ) => {
    if (!native)
      throw Error(
        tr('Connections require the desktop app.', 'Verbindungen stehen in der Desktop-App zur Verfügung.'),
      )
    const old = openTabs.current.find((t) => t.id === replace)
    if ((replace && old?.state !== 'closed') || (beside && !targetsReady([beside], openTabs.current)))
      throw Error(tr('Session changed.', 'Sitzung hat sich geändert.'))
    const panes = beside && !split.includes(beside.tab) ? [beside.tab] : visibleIds
    if ((beside || addLocal) && panes.length >= 8) throw Error(paneLimit)
    const device = p.session.type === 'serial' ? p.session.port : undefined
    if (
      device &&
      openTabs.current.some(
        (t) =>
          t.state !== 'closed' && t.profile.session.type === 'serial' && t.profile.session.port === device,
      )
    )
      throw Error(tr('This serial port is already open.', 'Dieser serielle Anschluss ist bereits geöffnet.'))
    if (c?.external && ['rdp', 'vnc'].includes(p.session.type)) {
      await api.invoke('remote_desktop_open', { session: p.session })
      remember(p)
      notify(tr('Opened in the external client.', 'An den externen Client übergeben.'))
      return
    }
    const id = sessionId()
    const duplicates = tabs.filter((t) => t.profile.name === p.name && t.id !== replace)
    let number = duplicates.length + 1
    while (tabs.some((t) => tabTitle(t) === p.name + ' ' + number)) number++
    const ordinal = old ? old.ordinal : duplicates.length ? number : undefined
    const next: Connection = {
      id,
      profile: p,
      title: old?.title,
      label: old?.label,
      ordinal,
      credentials: c,
      state: 'opening',
    }
    setTabs((prev) => {
      if (old) return prev.map((t) => (t.id === replace ? next : t))
      if (beside) return prev.flatMap((t) => (t.id === beside.tab ? [t, next] : [t]))
      return [...prev, next]
    })
    if (beside || addLocal) {
      if (beside) {
        revealPair.current = [beside.tab, id]
        if (panes.length === 1) stack('auto')
      }
      group([...panes, id])
    } else if (replace && split.includes(replace)) group(split.map((key) => (key === replace ? id : key)))
    else group([])
    activate(id)
    show('terminals')
  }
  const open = (p: SessionProfile, placement: Placement = {}) => {
    const s = p.session
    if (s.type === 'local_shell' || s.type === 'serial') start(p, undefined, placement).catch(report)
    else configure({ initial: p, mode: 'connect', ...placement })
  }
  const duplicateSplit = (tab: Connection) => {
    if (split.includes(tab.id) && split.length >= 8) return notify(paneLimit)
    open(tab.profile, { beside: targetOf(tab) })
  }
  const copyOutput = (tab: Connection) => {
    const source = tabTitle(tab) + ' · ' + address(tab.profile)
    ask({
      title: tr('Copy all output?', 'Gesamte Ausgabe kopieren?'),
      msg: tr(
        `The output and scrollback of “${source}” may contain sensitive data. Copy them to the clipboard?`,
        `Ausgabe und Verlauf von „${source}“ können vertrauliche Daten enthalten. In die Zwischenablage kopieren?`,
      ),
      label: tr('Copy', 'Kopieren'),
      fn: () => {
        const live = openTabs.current.find((item) => item.id === tab.id)
        const pane = handles.current.get(tab.id)
        if (!pane || !live || live.backendId !== tab.backendId || live.state !== tab.state)
          return notify(tr('Session changed.', 'Sitzung hat sich geändert.'))
        void pane.copyOutput()
      },
    })
  }
  const alreadyReconnecting = () =>
    notify(tr('Already reconnecting.', 'Verbindung wird bereits wiederhergestellt.'))
  const restart = (tab: Connection) => {
    if (!canRestart(tab)) return
    const pane = handles.current.get(tab.id)
    if (pane && !pane.canRestart()) return alreadyReconnecting()
    const reconnect = () => open(tab.profile, { replace: tab.id })
    if (!pane?.hasRecording()) return reconnect()
    ask({
      title: tr('Discard recording?', 'Aufnahme verwerfen?'),
      msg: tr(
        'Save your recording before reconnecting if you want to keep it.',
        'Speichere die Aufnahme vor dem erneuten Verbinden, wenn du sie behalten möchtest.',
      ),
      label: tr('Discard', 'Verwerfen'),
      fn: reconnect,
    })
  }
  const status = (tab: Connection, backendId?: string, state: 'closed' | 'reconnecting' = 'closed') => {
    if (tab.state === 'opening' && backendId && openTabs.current.some((t) => t.id === tab.id))
      remember(tab.profile)
    setTabs((prev) =>
      prev.map((t) =>
        t.id === tab.id
          ? { ...t, state: backendId ? 'connected' : state, backendId, credentials: undefined }
          : t,
      ),
    )
  }
  const localShell = () => open(local)
  useEffect(() => {
    if (!native) return
    const w = getCurrentWindow()
    const release = w.onCloseRequested((event) => {
      if (document.querySelector('[data-macro-draft]')) {
        event.preventDefault()
        notify(tr('Finish or discard your macro first.', 'Speichere oder verwirf zuerst dein Makro.'))
        return
      }
      if (document.querySelector('dialog.remote-editor[data-dirty]')) {
        event.preventDefault()
        return
      }
      if (document.querySelector('[data-transferring="true"]')) {
        event.preventDefault()
        notify(
          tr(
            'Wait for transfers to finish or cancel them first.',
            'Warte auf die Übertragungen oder brich sie zuerst ab.',
          ),
        )
        return
      }
      if (!openTabs.current.some((t) => t.state !== 'closed' || handles.current.get(t.id)?.hasRecording()))
        return
      event.preventDefault()
      ask({
        title: tr('Close window?', 'Fenster schließen?'),
        label: tr('Close all', 'Alle beenden'),
        msg: tr(
          'All live sessions will close. Unsaved recordings will be lost.',
          'Alle laufenden Sitzungen werden beendet. Ungespeicherte Aufnahmen gehen verloren.',
        ),
        fn: () => w.destroy().catch(report),
      })
    })
    return () => {
      release.then((off) => off()).catch(report)
    }
  }, [notify, report])
  const remove = (p: SessionProfile) =>
    ask({
      title: tr('Delete session?', 'Sitzung löschen?'),
      msg: tr(
        `Remove “${p.name}” from saved sessions and history?`,
        `„${p.name}“ wird aus deinen gespeicherten Sitzungen und dem Verlauf entfernt.`,
      ),
      label: tr('Delete', 'Löschen'),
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
        if (ok) notify(tr('Profiles exported without credentials.', 'Profile ohne Zugangsdaten exportiert.'))
      })
      .catch(report)
  const toggle = (p: SessionProfile) =>
    setStars((old) => (old.includes(p.id) ? old.filter((id) => id !== p.id) : [...old, p.id]))
  const splitLocal = () => start(local, undefined, { addLocal: true }).catch(report)
  const splitOptions = () => {
    pick(split.length ? split : [active])
    orient(layout)
    modal('split')
  }
  const [template, fill] = useState<{ text: string; id: string; backend: string; label: string }>()
  const paste = (text: string, reviewed = false) => {
    const original = current?.backendId
    if (!original) return
    if (!reviewed && parameterNames([text]).length) {
      close()
      fill({ text, id: active, backend: original, label: labelFor(current) })
      return
    }
    show('terminals')
    close()
    requestAnimationFrame(() => {
      if (openTabs.current.some((t) => t.id === active && t.backendId === original))
        handles.current.get(active)?.paste(text)
    })
  }
  const numberedTargets = operation?.play?.targets ?? summary?.targets ?? []
  const inTab = page === 'terminals' && !!current
  const activeTerminal = inTab && terminals.some((tab) => tab.id === active)
  const destinationsLive = (targets: Target[]) =>
    targetsReady(targets, openTabs.current) &&
    targets.every(({ tab, backend }) => handles.current.get(tab)?.hasBackend(backend))
  async function sendReviewed(
    target: Target,
    data: string,
    signal: AbortSignal,
    waitFor?: string,
    onSent?: () => void,
  ) {
    const handle = handles.current.get(target.tab)
    if (signal.aborted || !handle || !targetsReady([target], openTabs.current))
      throw Error(tr('Session changed.', 'Sitzung hat sich geändert.'))
    await handle.write(data, { backend: target.backend, signal, waitFor, onSent })
  }
  function startMacro(op: Operation) {
    const targets = op.play?.targets ?? [op.target]
    if (operation || targets.length > 8 || !targetsReady(targets, openTabs.current)) {
      notify(tr('Select connected terminals again.', 'Wähle die verbundenen Terminals erneut aus.'))
      return
    }
    const ids = targets.map((t) => t.tab)
    if (!ids.every((id) => visibleIds.includes(id))) group(ids.length > 1 ? ids : [])
    setSummary(undefined)
    activate(op.target.tab)
    show('terminals')
    operate(op)
  }
  function recordMacro() {
    if (current && isTerminal(current)) startMacro({ target: targetOf(current) })
  }
  const activeFiles = activeTerminal && ['ssh', 'x11'].includes(current.profile.session.type)
  const cycleTab = (step: number) => {
    const index = tabs.findIndex((tab) => tab.id === active)
    select(tabs[(index + step + tabs.length) % tabs.length].id)
  }
  const zoom = (by: number) =>
    setPrefs({ ...prefs, fontSize: by ? Math.min(26, Math.max(10, prefs.fontSize + by)) : defaults.fontSize })
  const actions: Parameters<typeof listen>[0] = {
    create: () => create(),
    ssh: () => create('ssh'),
    local: localShell,
    quick: () => {
      show('home')
      requestAnimationFrame(() => {
        const field = document.querySelector<HTMLInputElement>('#quick')
        field?.focus()
        field?.select()
      })
    },
    palette: () => modal('palette'),
    help: () => modal('shortcuts'),
    sidebar: () => collapse(!collapsed),
    settings: () => show('settings'),
    lock:
      unlocked || unlocking
        ? () =>
            lock()
              .then(() => notify(tr('Vault locked', 'Tresor gesperrt')))
              .catch(report)
        : undefined,
    tab: tabs.length
      ? (n) => {
          if (n && tabs[n - 1]) select(tabs[n - 1].id)
        }
      : undefined,
    next: tabs.length > 1 ? () => cycleTab(1) : undefined,
    previous: tabs.length > 1 ? () => cycleTab(-1) : undefined,
    close: inTab ? () => requestClose(active) : undefined,
    rename: inTab ? () => rename(current) : undefined,
    duplicate: inTab && canDuplicate(current) ? () => open(current.profile) : undefined,
    duplicateSplit: inTab && canSplit(current) ? () => duplicateSplit(current) : undefined,
    restart: inTab && canRestart(current) ? () => restart(current) : undefined,
    split: inTab ? splitLocal : undefined,
    arrange: inTab ? splitOptions : undefined,
    find: activeTerminal ? () => handles.current.get(active)?.find() : undefined,
    files: activeFiles ? () => handles.current.get(active)?.toggleFiles() : undefined,
    macros: () => show('macros'),
    recordMacro: activeTerminal && !operation ? recordMacro : undefined,
    snippets: activeTerminal ? () => modal('snippets') : undefined,
    broadcast: terminals.length && !operation ? () => modal('broadcast') : undefined,
    larger: () => zoom(1),
    smaller: () => zoom(-1),
    reset: () => zoom(0),
  }
  const commandIcons: Partial<Record<Command, LucideIcon>> = {
    local: SquareTerminal,
    ssh: Terminal,
    create: Plus,
    quick: Search,
    sidebar: PanelLeft,
    help: Keyboard,
    settings: Settings2,
    broadcast: BroadcastIcon,
    duplicate: CopyPlus,
    duplicateSplit: Columns2,
    restart: RefreshCw,
    split: Columns2,
    arrange: Rows2,
    files: Server,
    find: Search,
    snippets: Braces,
    recordMacro: Video,
    macros: ListVideo,
    lock: LockKeyhole,
    close: X,
  }
  // The first shortcut after paint must see the currently displayed tabs.
  useLayoutEffect(() =>
    listen(
      inTab && current.state === 'reconnecting' ? { ...actions, restart: alreadyReconnecting } : actions,
    ),
  )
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
  const tabStatus = {
    connected: tr('Connected', 'Verbunden'),
    opening: tr('Connecting', 'Verbindungsaufbau'),
    reconnecting: tr('Reconnecting', 'Verbindung wird wiederhergestellt'),
    closed: tr('Disconnected', 'Getrennt'),
  }
  const shown = activateTab ? (split.length ? split : [active]) : []
  const paneOrder = shown.length > 1 ? tabs.filter((tab) => shown.includes(tab.id)) : []
  const columns =
    shown.length < 2
      ? 1
      : layout === 'stack'
        ? Math.ceil(shown.length / 3)
        : layout === 'columns'
          ? Math.min(4, shown.length)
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
      onKeyDownCapture={(event) => {
        // The default action can move focus to Stop or back into xterm before
        // the key is released. Never turn that same press into another action.
        if (event.key !== 'Enter' && event.key !== ' ') return
        const held = heldAction.current
        if (!event.repeat) {
          const origin = event.target as Element
          if (
            origin.closest('.macro-dock button, dialog button') ||
            (event.key === 'Enter' && origin.closest('.macro-dock, .broadcast'))
          )
            held.add(event.key)
          else held.delete(event.key)
        } else if (held.has(event.key)) {
          event.preventDefault()
          event.stopPropagation()
        }
      }}
      onKeyUpCapture={(event) => heldAction.current.delete(event.key)}
      style={style}
      className={
        'app ' + (light ? 'light ' : '') + (collapsed ? 'collapsed ' : '') + (mac && native ? 'mac' : '')
      }
    >
      <header data-tauri-drag-region="">
        <button className="logo" title={tr('Overview', 'Übersicht')} onClick={() => show('home')}>
          <img src={logoSrc(prefs.mark)} className="logoicon" alt="" />
          <span>
            Alpine <b>Ty</b>
          </span>
        </button>
        <IconBtn title={tr('Toggle sidebar', 'Seitenleiste umschalten')} onClick={() => collapse(!collapsed)}>
          <PanelLeft />
        </IconBtn>
        <button className="global" onClick={() => modal('palette')}>
          <Search />
          <span>{tr('Sessions and commands', 'Sitzungen und Befehle')}</span>
          <kbd>{keyLabel('palette', activeTerminal)}</kbd>
        </button>
        <div className="righttools">
          <LanguagePicker compact />
          <ThemeSwitch value={choice} change={(theme) => setPrefs({ ...prefs, theme })} />
          <IconBtn title={tr('Keyboard shortcuts', 'Tastenkürzel')} onClick={() => modal('shortcuts')}>
            <Keyboard />
          </IconBtn>
          <span className="divider" />
          <button
            className="vaultlink"
            onClick={() => (unlocked || unlocking ? lock().catch(report) : show('vault'))}
          >
            {unlocked ? <LockKeyholeOpen className="mint" /> : <LockKeyhole />}
            {unlocking
              ? tr('Cancel unlock', 'Entsperren abbrechen')
              : unlocked
                ? tr('Lock vault', 'Tresor sperren')
                : tr('Vault locked', 'Tresor gesperrt')}
          </button>
        </div>
      </header>
      <aside className="sidebar">
        <button className="newsession" onClick={() => create()} title={tr('New session', 'Neue Sitzung')}>
          <Plus size={18} />
          <span>{tr('New session', 'Neue Sitzung')}</span>
          <kbd title={keyLabel('create', activeTerminal)}>
            {keyLabel('create', activeTerminal).replace('Ctrl+Shift+', 'Ctrl+⇧')}
          </kbd>
        </button>
        <nav>
          {nav.slice(0, 4).map(link)}
          <h4>{tr('Tools', 'Werkzeuge')}</h4>
          {nav.slice(4).map(link)}
          {!collapsed && pinned.length > 0 && (
            <>
              <h4>{tr('Quick access', 'Schnellzugriff')}</h4>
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
          <button className="navlink" title={tr('Import sessions', 'Sitzungen importieren')} onClick={upload}>
            <FileUp />
            <span>{tr('Import', 'Importieren')}</span>
          </button>
          {link(['settings', tr('Settings', 'Einstellungen'), Settings2])}
        </div>
      </aside>
      <main>
        {tabs.length > 0 && (
          <div className="tabline">
            <div className="tabstrip">
              <IconBtn
                title={tr('Overview', 'Übersicht')}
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
                    aria-current={activateTab && active === t.id ? 'page' : undefined}
                    aria-description={tabStatus[t.state]}
                    onDoubleClick={() => rename(t)}
                    onContextMenu={(e) => {
                      e.preventDefault()
                      tabMenu(t.id)
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) {
                        e.preventDefault()
                        tabMenu(t.id)
                      }
                    }}
                    onClick={() => select(t.id)}
                    title={
                      tabTitle(t) +
                      ' · ' +
                      address(t.profile) +
                      (t.state === 'reconnecting' ? ' · ' + tabStatus.reconnecting : '')
                    }
                  >
                    {t.label && <i className="tab-label" style={{ background: 'var(--' + t.label + ')' }} />}
                    <ProtocolIcon type={t.profile.session.type} size={15} />
                    <span className="truncate">{tabTitle(t)}</span>
                    {t.activity && (
                      <i
                        className="new-output"
                        role="img"
                        aria-label={tr('New output', 'Neue Ausgabe')}
                        title={tr('New output', 'Neue Ausgabe')}
                      />
                    )}
                    <i className={'dot ' + t.state} />
                  </button>
                  <IconBtn
                    title={tr('Close tab · ', 'Tab schließen · ') + tabTitle(t)}
                    onClick={() => requestClose(t.id)}
                  >
                    <X />
                  </IconBtn>
                </div>
              ))}
              <IconBtn title={tr('Open local terminal', 'Lokales Terminal öffnen')} onClick={localShell}>
                <Plus />
              </IconBtn>
            </div>
            <div className="actions">
              {activeTerminal && !operation && (
                <IconBtn
                  title={shortcuts.recordMacro.label() + ' · ' + keyLabel('recordMacro', true)}
                  onClick={recordMacro}
                >
                  <Video />
                </IconBtn>
              )}
              {inTab && canDuplicate(current) && (
                <IconBtn
                  title={shortcuts.duplicate.label() + ' · ' + keyLabel('duplicate', activeTerminal)}
                  onClick={() => open(current.profile)}
                >
                  <CopyPlus />
                </IconBtn>
              )}
              <IconBtn title={tr('Split view', 'Ansicht teilen')} onClick={splitOptions}>
                <Columns2 />
              </IconBtn>
              <IconBtn
                title={tr('Send to multiple terminals', 'An mehrere Terminals senden')}
                disabled={!terminals.length || !!operation}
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
              shortcuts={() => modal('shortcuts')}
              profiles={profiles}
              info={info}
              stars={stars}
              recent={recent.map((visit) =>
                visit.profile.id === 'local' && visit.profile.session.type === 'local_shell'
                  ? { ...visit, profile: local }
                  : visit,
              )}
              show={show}
              prepareSplit={prepareSplit}
              open={(p) => open(p)}
              toggle={toggle}
              create={create}
              upload={upload}
              download={download}
              remove={remove}
              edit={(p) => configure({ initial: p, mode: 'edit' })}
              duplicate={(p) =>
                configure({
                  initial: { ...p, id: sessionId(), name: p.name + tr(' (copy)', ' (Kopie)') },
                  mode: 'create',
                })
              }
              clear={() =>
                ask({
                  title: tr('Clear history?', 'Verlauf leeren?'),
                  msg: tr('Saved sessions will be kept.', 'Deine gespeicherten Sitzungen bleiben erhalten.'),
                  label: tr('Clear', 'Leeren'),
                  fn: () => visits([]),
                })
              }
            />
          )}
          {page === 'macros' && (
            <Macros
              visible={visibleIds}
              snippets={snippets}
              tabs={terminals}
              active={active}
              notify={notify}
              start={startMacro}
            />
          )}
          {page === 'snippets' && snip}
          {page === 'playback' && <Playback prefs={prefs} light={light} />}
          {page === 'network' && <Network />}
          {page === 'git' && <GitView />}
          {page === 'tunnels' && (
            <Tunnels tabs={tabs} profiles={profiles} connect={(p) => (p ? open(p) : create('ssh'))} />
          )}
          {page === 'vault' && (
            <Vault profiles={profiles} unlocked={unlocked} unlock={unlock} lock={lock} notify={notify} />
          )}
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
            {tabs.map((t) =>
              t.dormant ? (
                shown.includes(t.id) && (
                  <Restored
                    key={t.id}
                    tab={t}
                    active={t.id === active}
                    select={() => activate(t.id)}
                    connect={() => open(t.profile, { replace: t.id })}
                  />
                )
              ) : ['rdp', 'vnc'].includes(t.profile.session.type) ? (
                <DesktopPane
                  key={t.id}
                  tab={t}
                  active={activateTab && t.id === active}
                  visible={shown.includes(t.id)}
                  activate={() => activate(t.id)}
                  close={() => requestClose(t.id)}
                  retry={() => restart(t)}
                  update={(backendId) => status(t, backendId)}
                />
              ) : (
                <TerminalPane
                  split={paneOrder.includes(t)}
                  key={t.id}
                  playing={!!operation?.play?.targets.some((target) => target.tab === t.id)}
                  destination={
                    numberedTargets.length > 1
                      ? numberedTargets.findIndex(
                          (target) => target.tab === t.id && target.backend === t.backendId,
                        ) + 1
                      : paneOrder.indexOf(t) + 1
                  }
                  tab={t}
                  ref={(r) => {
                    if (r) handles.current.set(t.id, r)
                    else handles.current.delete(t.id)
                  }}
                  active={activateTab && t.id === active}
                  visible={shown.includes(t.id)}
                  activate={() => activate(t.id)}
                  close={() => requestClose(t.id)}
                  retry={() => restart(t)}
                  activity={(value) =>
                    setTabs((prev) =>
                      prev.map((tab) => (tab.id === t.id ? { ...tab, activity: value } : tab)),
                    )
                  }
                  snippets={() => modal('snippets')}
                  notify={notify}
                  update={(backendId, state) => status(t, backendId, state)}
                  prefs={prefs}
                  light={light}
                />
              ),
            )}
          </div>
        </div>
        {operation && (
          <MacroDock
            op={operation}
            valid={
              !!(
                activeTerminal &&
                current?.backendId === operation.target.backend &&
                active === operation.target.tab &&
                (!operation.play || targetsReady(operation.play.targets, terminals)) &&
                !overlay &&
                !confirm &&
                !draft &&
                !renaming
              )
            }
            focus={() => handles.current.get(operation.target.tab)?.focus()}
            write={sendReviewed}
            close={(message, result) => {
              operate(undefined)
              setSummary(result)
              if (message) notify(message)
              if (!result) requestAnimationFrame(() => handles.current.get(operation.target.tab)?.focus())
            }}
          />
        )}
        {inTab && summary && !operation && (
          <PlaybackSummary
            result={summary}
            tabs={terminals}
            select={select}
            close={() => {
              setSummary(undefined)
              requestAnimationFrame(() => handles.current.get(active)?.focus())
            }}
          />
        )}
      </main>
      <footer>
        <i className={'dot ' + (native ? 'connected' : 'opening')} />
        {native ? tr('Ready', 'Bereit') : tr('Web preview', 'Webvorschau')}
        <span className="divider" />
        <Monitor size={13} />
        {count}{' '}
        {count === 1 ? tr('active session', 'aktive Sitzung') : tr('active sessions', 'aktive Sitzungen')}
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
          start={(p, c) => start(p, c, draft)}
          close={() => configure(undefined)}
          unlocked={unlocked}
          unlock={unlock}
          cancelUnlock={() => void lock().catch(report)}
        />
      )}
      {overlay === 'more' && (
        <Modal title={tr('New session', 'Neue Sitzung')} icon={Plus} close={close} wide>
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
                    {t === 'local_shell'
                      ? 'Terminal'
                      : t === 'serial'
                        ? tr('Serial', 'Seriell')
                        : t.toUpperCase()}
                  </strong>
                  <small>{protocols[t][2]()}</small>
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
            notify(
              tr(
                n === 1 ? 'One session added.' : n + ' sessions added.',
                n === 1 ? 'Eine Sitzung hinzugefügt.' : n + ' Sitzungen hinzugefügt.',
              ),
            )
          }}
        />
      )}
      {overlay === 'shortcuts' && <Shortcuts close={close} inShell={activeTerminal} />}
      {overlay === 'palette' && (
        <Palette
          close={close}
          choices={[
            ...commands.flatMap((id) => {
              const action = actions[id]
              if (!action || id === 'tab' || id === 'palette') return []
              return [
                {
                  name: shortcuts[id].label(),
                  hint: keyLabel(id, activeTerminal),
                  icon: commandIcons[id] || Keyboard,
                  action,
                },
              ]
            }),
            ...(inTab && canCopyOutput(current)
              ? [{ name: copyOutputLabel(), icon: Copy, action: () => copyOutput(current) }]
              : []),
            ...tabs.map((t, i) => ({
              name: tabTitle(t),
              hint:
                i < 9
                  ? keyLabel('tab', activeTerminal).replace('1–9', String(i + 1))
                  : tr('Switch to tab', 'Zum Tab wechseln'),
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
            { name: tr('Import sessions', 'Sitzungen importieren'), icon: FileUp, action: upload },
          ]}
        />
      )}
      {template && (
        <Parameters
          lines={[template.text]}
          target={template.label}
          ready={active === template.id && current?.backendId === template.backend}
          close={() => fill(undefined)}
          apply={([text]) => {
            fill(undefined)
            paste(text, true)
          }}
        />
      )}
      {overlay === 'snippets' && (
        <Modal title={tr('Paste into terminal', 'Ins Terminal einfügen')} icon={Braces} close={close} wide>
          {snip}
        </Modal>
      )}
      {overlay === 'broadcast' && (
        <Broadcast
          tabs={terminals}
          close={close}
          done={() => notify(tr('Input sent.', 'Eingabe gesendet.'))}
          visible={visibleIds}
          snippets={snippets}
          destinationsLive={destinationsLive}
          send={sendReviewed}
        />
      )}
      {overlay === 'split' && (
        <Modal title={tr('Split view', 'Ansicht teilen')} icon={Columns2} close={close}>
          <div className="stack">
            <div className="segments">
              <button className={preset === 'auto' ? 'active' : ''} onClick={() => orient('auto')}>
                <LayoutGrid />
                {tr('Grid', 'Raster')}
              </button>
              <button className={preset === 'columns' ? 'active' : ''} onClick={() => orient('columns')}>
                <Columns2 />
                {tr('Side by side', 'Nebeneinander')}
              </button>
              <button className={preset === 'stack' ? 'active' : ''} onClick={() => orient('stack')}>
                <Rows2 />
                {tr('Stacked', 'Untereinander')}
              </button>
            </div>
            <p>
              {tr(
                'Select up to eight tabs. Use up to four columns or three rows.',
                'Bis zu acht Tabs auswählen. Maximal vier Spalten oder drei Zeilen.',
              )}
            </p>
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
                  {tabTitle(t)}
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
                  stack(preset)
                  const id = sessionId()
                  setTabs((ts) => [...ts, { id, profile: local, ordinal: ts.length + 1, state: 'opening' }])
                  group([...picked, id])
                  activate(id)
                  show('terminals')
                }}
              >
                <Plus />
                {tr('Add terminal', 'Terminal hinzufügen')}
              </button>
              <button
                className="btn primary"
                disabled={!picked.length || picked.length > 8}
                onClick={() => {
                  stack(preset)
                  group(picked.length > 1 ? picked : [])
                  activate(picked[0])
                  show('terminals')
                  close()
                }}
              >
                <Check />
                {tr('Apply', 'Anwenden')}
              </button>
            </div>
          </div>
        </Modal>
      )}
      {optionTab && (
        <TabActions
          tab={optionTab}
          total={tabs.length}
          index={tabs.indexOf(optionTab)}
          close={() => tabMenu(undefined)}
          rename={() => rename(optionTab)}
          duplicate={canDuplicate(optionTab) ? () => open(optionTab.profile) : undefined}
          duplicateSplit={canSplit(optionTab) ? () => duplicateSplit(optionTab) : undefined}
          copyOutput={canCopyOutput(optionTab) ? () => copyOutput(optionTab) : undefined}
          restart={canRestart(optionTab) ? () => restart(optionTab) : undefined}
          remove={() => requestClose(optionTab.id)}
          move={(delta) =>
            setTabs((prev) => {
              const index = prev.findIndex((t) => t.id === optionTab.id)
              if (index < 0 || !prev[index + delta]) return prev
              const next = [...prev]
              next.splice(index + delta, 0, ...next.splice(index, 1))
              return next
            })
          }
          color={(label) => setTabs((prev) => prev.map((t) => (t.id === optionTab.id ? { ...t, label } : t)))}
        />
      )}
      {renaming && (
        <Modal title={tr('Rename tab', 'Tab umbenennen')} close={() => rename(undefined)}>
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
              <input name="title" autoFocus required maxLength={100} defaultValue={tabTitle(renaming)} />
            </label>
            <button className="btn primary">{tr('Rename', 'Umbenennen')}</button>
          </form>
        </Modal>
      )}
      {confirm && (
        <Modal
          title={confirm.title}
          icon={confirm.label === tr('Delete', 'Löschen') ? Trash2 : undefined}
          close={() => ask(undefined)}
        >
          <div className="stack">
            <p>{confirm.msg}</p>
            <div className="bottom">
              <button className="btn" onClick={() => ask(undefined)}>
                {tr('Cancel', 'Abbrechen')}
              </button>
              <button
                className="btn redbtn"
                onClick={(e) => {
                  // A second click on the preceding action can land here.
                  if (e.detail > 1) return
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
