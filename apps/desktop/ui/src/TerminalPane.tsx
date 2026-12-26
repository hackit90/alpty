import { needsReview, PastePreview } from './PasteReview'
import { installHighlights } from './Highlights'
import { forwardRef, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react'
import { Channel } from '@tauri-apps/api/core'
import { openUrl } from '@tauri-apps/plugin-opener'
import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import { WebLinksAddon } from '@xterm/addon-web-links'
import { SearchAddon } from '@xterm/addon-search'
import '@xterm/xterm/css/xterm.css'
import {
  Activity,
  ListTree,
  Zap,
  ArrowDown,
  ArrowUp,
  Check,
  Circle,
  ClipboardList,
  FolderOpen,
  RefreshCw,
  Search,
  ShieldCheck,
  Square,
  Trash2,
  X,
} from 'lucide-react'
import * as api from './api'
import { Busy, IconBtn, Modal, Notice, mac } from './common'
import { t } from './i18n'
import { address, names, remoteDirectory, tabTitle } from './profiles'
import { terminalTheme } from './themes'
import Files from './Files'
import { jumpHosts, jumpAddress, reusableJump, jumpRequest } from './jump'
import RemoteStatus from './RemoteStatus'
import { SshLog, logTitle, useSshLog, type SshEvent } from './SshLog'
import { waitForOutput } from './outputWait'
import XServer, { type XServerHandle, type XEvent } from './XServer'

export type PaneHandle = {
  hasTransfers: () => boolean
  hasRecording: () => boolean
  copyOutput: () => Promise<void>
  canRestart: () => boolean
  revealTerminal: () => void
  paste: (s: string) => void
  toggleFiles: () => void
  find: () => void
  focus: () => void
  hasBackend: (backend: string) => boolean
  write: (data: string, request: ReviewedInput) => Promise<void>
}
type ReviewedInput = {
  backend: string
  signal: AbortSignal
  waitFor?: string
  onSent?: () => void
}
type Props = {
  tab: api.Connection
  active: boolean
  visible: boolean
  split: boolean
  playing: boolean
  destination: number
  prefs: api.Preferences
  light: boolean
  activity: (value: boolean) => void
  update: (backendId?: string, state?: 'closed' | 'reconnecting') => void
  retry: () => void
  activate: () => void
  close: () => void
  snippets: () => void
  notify: (s: string) => void
}
const font = (p: api.Preferences) => '"' + p.font + '", Menlo, Consolas, monospace'
type Challenge = {
  requestId: string
  name: string
  instructions: string
  prompts: { prompt: string; echo: boolean }[]
}
const reply = (requestId: string, answers: string[] | null) =>
  api.invoke<void>('ssh_auth_reply', { requestId, answers })
type Recording = { start: number; lines: string[]; bytes: number }

// Read the displayed buffer without touching the selection, scroll position
// or the other screen (e.g. the shell underneath a full-screen application).
function outputText(terminal: Terminal) {
  const buffer = terminal.buffer.active
  const cell = buffer.getNullCell()
  const lines: string[] = []
  for (let row = 0; row < buffer.length; row++) {
    const line = buffer.getLine(row)
    if (!line) continue
    let text = ''
    let blanks = 0
    for (let x = 0; x < Math.min(line.length, terminal.cols); x++) {
      if (!line.getCell(x, cell) || !cell.getWidth()) continue
      const chars = cell.getChars()
      if (!chars) {
        blanks++
        continue
      }
      if (blanks) text += ' '.repeat(blanks)
      blanks = 0
      text += cell.isInvisible() ? '•' : chars
    }
    if (line.isWrapped && lines.length) lines[lines.length - 1] += text
    else lines.push(text)
  }
  while (lines.length && !lines[lines.length - 1].trim()) lines.pop()
  return lines.join('\n')
}

const TerminalPane = forwardRef<PaneHandle, Props>((props, ref) => {
  const { tab, active, visible, prefs, light, close, retry, activate, snippets, notify } = props
  const theme = useMemo(
    () => terminalTheme(prefs.theme, light, prefs.terminalColors),
    [prefs.theme, light, prefs.terminalColors],
  )
  const { session } = tab.profile,
    type = session.type,
    filesOnly = type === 'sftp'
  const ssh = type === 'ssh' || type === 'x11' || filesOnly
  const { events, log } = useSshLog(ssh)
  const [logTrigger, setLogTrigger] = useState<HTMLButtonElement>()
  const abortLogin = useRef<() => void>()
  const x11 = useRef<XServerHandle>(null)
  const [attempt, restart] = useState(0)
  const retries = useRef(0)
  const lastSsh = useRef<string>()
  const [countdown, tick] = useState<number>()
  const [checkingHop, checkHop] = useState<number>()
  const gateways = jumpHosts(tab.profile.gateway)
  const via = gateways.map(jumpAddress).join(' → ')
  const verifying = checkingHop !== undefined ? jumpAddress(gateways[checkingHop]) : address(tab.profile)
  useEffect(() => {
    if (countdown === undefined) return
    if (countdown === 0) {
      tick(undefined)
      fail(undefined)
      setDirectory(undefined)
      restart((n) => n + 1)
      return
    }
    const timer = setTimeout(() => tick((n) => (n === countdown ? n - 1 : n)), 1000)
    return () => clearTimeout(timer)
  }, [countdown])
  const view = useRef<HTMLDivElement>(null),
    term = useRef<Terminal>(),
    fit = useRef<FitAddon>(),
    search = useRef<SearchAddon>()
  const [directory, setDirectory] = useState<string>()
  const [monitor, setMonitor] = useState(false)
  const [keepFiles, keepBrowser] = useState(false)
  const [files, setFiles] = useState(filesOnly || (type === 'ssh' && prefs.sftp))
  const [finding, setFinding] = useState(false),
    [query, setQuery] = useState(''),
    [miss, setMiss] = useState(false)
  const [failure, fail] = useState<() => string>(),
    [hostKey, setHostKey] = useState('')
  const [challenge, ask] = useState<Challenge>()
  const pending = useRef<string>()
  const answer = (answers: string[] | null) => {
    const requestId = pending.current
    if (!requestId) return
    pending.current = undefined
    ask(undefined)
    reply(requestId, answers).catch((e) => notify(String(e)))
  }
  const trust = useRef<(yes: boolean) => void>()
  const recording = useRef<Recording>()
  const liveBackend = useRef<string>()
  const [recordingState, setRecordingState] = useState<'off' | 'record' | 'saving' | 'pending'>('off')
  const [breakId, confirmBreak] = useState<string>()
  const [recordPrompt, promptRecord] = useState(false)
  const current = useRef(props)
  current.current = props
  const write = useRef<(data: string, request?: ReviewedInput) => Promise<void>>(async () => {
    throw Error(t('Session closed', 'Sitzung geschlossen'))
  })
  const [review, setReview] = useState<{ text: string; id: string }>()
  const unseen = useRef(false)
  useEffect(() => {
    if (visible && unseen.current) {
      unseen.current = false
      current.current.activity(false)
    }
  }, [visible])
  function insert(text: string, id: string) {
    if (!current.current.active || current.current.tab.backendId !== id) return
    term.current?.paste(text)
    term.current?.focus()
  }
  function paste(text: string) {
    const id = current.current.tab.backendId
    if (!id || !current.current.active) return
    if (!view.current?.offsetWidth && files) toggleFiles()
    if (needsReview(text)) setReview({ text, id })
    else insert(text, id)
  }
  const root = useRef<HTMLElement>(null)
  const searchField = useRef<HTMLInputElement>(null)
  function focusPane() {
    if (!current.current.active || current.current.playing || document.querySelector('dialog[open]')) return
    const panel = root.current?.querySelector<HTMLElement>('.connecting')
    if (panel) {
      panel.querySelector<HTMLElement>('input,button')?.focus()
      return
    }
    if (filesOnly || !view.current?.offsetWidth)
      root.current?.querySelector<HTMLElement>('.filebar input')?.focus()
    else if (searchField.current) searchField.current.focus()
    else term.current?.focus()
  }
  const hasTransfers = () => !!root.current?.querySelector('[data-transferring="true"]')
  const toggleFiles = () => {
    keepBrowser(files && hasTransfers())
    if (!files) setFinding(false)
    setFiles((open) => !open)
  }
  // Only a paired duplicate or playback asks to reveal the shell. Adding
  // unrelated panes must preserve the user's file browser and keyboard focus.
  const revealTerminal = () => {
    // A new SSH pane has no file list until after login. Check its width
    // against the same breakpoint as .panebody before that list mounts.
    if (!filesOnly && files && root.current && root.current.clientWidth <= 580) {
      keepBrowser(!!tab.backendId)
      setFiles(false)
    }
  }
  useEffect(() => {
    if (props.playing) revealTerminal()
  }, [props.playing])
  useImperativeHandle(ref, () => ({
    copyOutput: async () => {
      try {
        const text = term.current && outputText(term.current)
        if (!text) return notify(t('No output to copy.', 'Keine Ausgabe zum Kopieren.'))
        await navigator.clipboard.writeText(text)
        notify(t('Terminal output copied.', 'Terminalausgabe kopiert.'))
      } catch {
        notify(t('Could not copy the output.', 'Ausgabe konnte nicht kopiert werden.'))
      }
    },
    hasTransfers,
    revealTerminal,
    hasRecording: () => !!recording.current,
    canRestart: () => !!failure && countdown === undefined,
    paste,
    toggleFiles,
    find: () => {
      if (filesOnly || pending.current || hostKey) return
      if (files && !view.current?.offsetWidth) toggleFiles()
      setFinding(true)
      requestAnimationFrame(() => {
        focusPane()
        searchField.current?.select()
      })
    },
    focus: focusPane,
    hasBackend: (backend) => liveBackend.current === backend,
    write: (text, request) => write.current(text, request),
  }))

  const startRecording = () => {
    const xterm = term.current!
    recording.current = {
      start: performance.now(),
      lines: [
        JSON.stringify({
          version: 2,
          width: xterm.cols,
          height: xterm.rows,
          timestamp: Math.floor(Date.now() / 1000),
        }),
      ],
      bytes: 0,
    }
    promptRecord(false)
    setRecordingState('record')
  }
  function capture(event: 'o' | 'r', text: string) {
    const rec = recording.current
    if (!rec || rec.start < 0) return
    const line = JSON.stringify([Math.round(performance.now() - rec.start) / 1000, event, text])
    rec.bytes += new TextEncoder().encode(line).length + 1
    if (rec.bytes > 63 * 1024 * 1024 || rec.lines.length > 500000) {
      rec.start = -1
      setRecordingState('pending')
      notify(
        t(
          'Recording limit reached. Save the recording.',
          'Aufnahmelimit erreicht. Bitte Aufnahme speichern.',
        ),
      )
      return
    }
    rec.lines.push(line)
  }
  async function saveRecording() {
    const rec = recording.current
    if (!rec) return
    if (rec.lines.length === 1) {
      recording.current = undefined
      setRecordingState('off')
      notify(t('No output recorded.', 'Keine Ausgabe aufgezeichnet.'))
      return
    }
    rec.start = -1
    setRecordingState('saving')
    try {
      if (await api.invoke<boolean>('recording_save', { content: rec.lines.join('\n') + '\n' })) {
        recording.current = undefined
        setRecordingState('off')
        notify(t('Recording saved.', 'Aufnahme gespeichert.'))
        return
      }
    } catch (e) {
      notify(String(e))
    }
    setRecordingState('pending')
  }
  useEffect(() => {
    let disposed = false,
      ended = false,
      id = ''
    const xterm = (term.current = filesOnly
      ? undefined
      : new Terminal({
          fontFamily: font(prefs),
          fontSize: prefs.fontSize,
          lineHeight: prefs.lineHeight ?? 1.22,
          scrollback: prefs.scrollback,
          cursorStyle: prefs.cursor,
          cursorBlink: true,
          theme,
          allowProposedApi: true,
        }))
    const fitter = (fit.current = new FitAddon())
    const finder = (search.current = new SearchAddon())
    const reusable =
      ssh &&
      tab.profile.reconnect &&
      'auth_kind' in session &&
      (session.auth_kind === 'agent' || (session.auth_kind === 'vault' && session.vault_id)) &&
      gateways.every(reusableJump)
    let ioTimeout: ReturnType<typeof setTimeout> | undefined
    // A failed resize or write may race the authoritative SSH exit event.
    // Never infer transport loss or a safe retry from a failed write alone.
    function ioFailure(e: unknown) {
      if (ended || disposed || ioTimeout) return
      if (ssh) ioTimeout = setTimeout(() => end(() => String(e)), 2000)
      else end(() => String(e))
    }
    let stable: ReturnType<typeof setTimeout> | undefined
    const cleanup = (key: string) =>
      ssh ? api.sshDisconnect(key) : type === 'serial' ? api.serialClose(key) : api.ptyKill(key)
    function end(message: string | (() => string), transport = false, reason?: SshEvent, code?: number) {
      if (disposed || ended) return
      ended = true
      liveBackend.current = undefined
      log(reason ?? (transport ? 'lost' : id ? 'io' : 'failed'), code)
      abortLogin.current = undefined
      setReview(undefined)
      keepBrowser(false)
      setDirectory(undefined)
      clearTimeout(stable)
      clearTimeout(ioTimeout)
      let state: 'closed' | 'reconnecting' = 'closed'
      if (transport && reusable && (id || attempt)) {
        if (retries.current < 3) {
          state = 'reconnecting'
          const wait = (tab.profile.retry_secs ?? 2) * 2 ** retries.current++
          log('scheduled', wait)
          tick(wait)
        } else log('exhausted')
      }
      ask(undefined)
      pending.current = undefined
      fail(() => (typeof message === 'function' ? message : () => message))
      current.current.update(undefined, state)
      if (recording.current?.start !== undefined && recording.current.start >= 0) {
        recording.current.start = -1
        setRecordingState('pending')
      }
      if (id) cleanup(id).catch(() => {})
    }
    function onEvent(event: api.PtyEvent) {
      if (disposed || ended) return
      if (event.event === 'data') {
        if (!current.current.visible && !unseen.current && event.data.data) {
          unseen.current = true
          current.current.activity(true)
        }
        outputWait?.push(event.data.data)
        capture('o', event.data.data)
        xterm?.write(event.data.data)
      } else
        end(
          () =>
            event.event === 'error'
              ? event.data.message
              : t('Session ended · Exit code ', 'Sitzung beendet · Exit-Code ') + event.data.code,
          event.event === 'error' && event.data.message.startsWith('SSH transport:'),
          event.event === 'exit' ? 'exit' : undefined,
          event.event === 'exit' ? event.data.code : undefined,
        )
    }
    let queue = Promise.resolve()
    let outputWait: ReturnType<typeof waitForOutput> | undefined
    write.current = (data, request) => {
      const { signal, waitFor } = request ?? {}
      if (!id || disposed || ended || ioTimeout)
        return Promise.reject(Error(t('The session is inactive.', 'Sitzung ist nicht aktiv.')))
      const task = queue.then(() => {
        if (signal?.aborted) throw new DOMException('Stopped', 'AbortError')
        if (disposed || ended || ioTimeout)
          throw Error(t('The session is inactive.', 'Sitzung ist nicht aktiv.'))
        if (request && signal) {
          // A reconnect can replace the writer while a previous input is queued.
          if (request.backend !== id || current.current.tab.backendId !== id || document.hidden)
            throw Error(t('Session changed.', 'Sitzung hat sich geändert.'))
          const ticket = crypto.randomUUID()
          const cancel = () =>
            void api
              .invoke('macro_cancel', { ticket })
              .catch(() =>
                notify(
                  t(
                    'Could not confirm cancellation. Check the terminal.',
                    'Abbruch nicht bestätigt. Prüfe das Terminal.',
                  ),
                ),
              )
          signal.addEventListener('abort', cancel, { once: true })
          const match = waitFor ? waitForOutput(waitFor, signal) : undefined
          outputWait = match
          const sent = api
            .invoke<void>('macro_write', {
              id,
              data,
              kind: ssh ? 'ssh' : type === 'serial' ? 'serial' : 'pty',
              ticket,
            })
            .then(() => {
              if (!signal.aborted) request.onSent?.()
            })
            .finally(() => signal.removeEventListener('abort', cancel))
          if (!match) return sent
          return Promise.all([sent, match.done])
            .then(() => {})
            .finally(() => {
              match.cancel()
              outputWait = undefined
            })
        }
        return api.invoke<void>(ssh ? 'ssh_write' : type === 'serial' ? 'serial_write' : 'pty_write', {
          id,
          data,
        })
      })
      queue = task.catch((error) => {
        if (!signal && !(error instanceof DOMException && error.name === 'AbortError')) ioFailure(error)
      })
      return task
    }
    function resize({ cols, rows }: { cols: number; rows: number }) {
      if (id && !ended && type !== 'serial') {
        capture('r', cols + 'x' + rows)
        api.invoke(ssh ? 'ssh_resize' : 'pty_resize', { id, cols, rows }).catch(ioFailure)
      }
    }
    function adjust() {
      if (view.current?.clientWidth && view.current.clientHeight) fitter.fit()
    }
    const observer = new ResizeObserver(adjust)
    if (xterm && view.current) {
      xterm.loadAddon(fitter)
      xterm.loadAddon(finder)
      // Do not let remote terminal escapes replace the system clipboard.
      xterm.parser.registerOscHandler(52, () => true)
      xterm.parser.registerOscHandler(8, () => true)
      if (ssh)
        xterm.parser.registerOscHandler(7, (value) => {
          setDirectory(remoteDirectory(value))
          return true
        })
      xterm.loadAddon(
        new WebLinksAddon((event, url) => {
          if ((event.metaKey || event.ctrlKey) && /^https?:\/\//i.test(url))
            openUrl(url).catch((e) => notify(String(e)))
        }),
      )
      xterm.open(view.current)
      adjust()
      observer.observe(view.current)
      xterm.onData((s) => {
        if (id && !ended && !current.current.playing) write.current(s).catch(() => {})
      })
      xterm.onResize(resize)
      xterm.attachCustomKeyEventHandler((e) => {
        if (
          e.type === 'keydown' &&
          !e.altKey &&
          !e.isComposing &&
          (mac ? e.metaKey : e.ctrlKey && e.shiftKey)
        ) {
          const k = e.key.toLowerCase()
          if (k === 'c' && xterm.hasSelection()) {
            navigator.clipboard
              .writeText(xterm.getSelection())
              .catch(() => notify(t('Could not copy the selection.', 'Kopieren fehlgeschlagen.')))
            return false
          }
        }
        return true
      })
    }
    let loginTicket: string | undefined
    const cancelLogin = (ticket: string) =>
      api
        .invoke<void>('ssh_cancel_login', { ticket })
        .catch(() =>
          notify(
            t('Could not confirm cancellation of SSH login.', 'Abbruch der SSH-Anmeldung nicht bestätigt.'),
          ),
        )
    const start = async () => {
      const cols = xterm?.cols || 80,
        rows = xterm?.rows || 24
      if (session.type === 'ssh' || session.type === 'sftp' || session.type === 'x11') {
        log(attempt ? 'retry' : 'opening', retries.current)
        abortLogin.current = () => {
          if (id || disposed || ended) return
          // An in-flight reservation or a late success is cleaned up by the
          // existing ended checks in login() and start(), before tunnel restore.
          end(() => t('Connection attempt cancelled.', 'Verbindungsaufbau abgebrochen.'), false, 'cancelled')
          if (loginTicket) void cancelLogin(loginTicket)
          loginTicket = undefined
        }
        const { interactive, jumpPasswords, password, passphrase, keyPath, useAgent, vaultId } =
          tab.credentials || {}
        const auth = attempt
          ? session.auth_kind === 'agent'
            ? { useAgent: true }
            : { vaultId: session.vault_id }
          : { password, passphrase, keyPath, useAgent, vaultId }
        let trustFingerprint: string | undefined
        const jumpFingerprints: (string | undefined)[] = []
        let reviewedThrough = -1
        const prompt = (q: Challenge) => {
          if (disposed || ended) {
            reply(q.requestId, null).catch(() => {})
            return
          }
          pending.current = q.requestId
          log('challenge')
          ask(q)
        }
        const login = async () => {
          const ticket = await api.invoke<string>('ssh_reserve')
          if (disposed || ended) {
            void cancelLogin(ticket)
            throw Error(t('Session closed', 'Sitzung geschlossen'))
          }
          loginTicket = ticket
          try {
            return await api.invoke<api.SshConnectResult>('ssh_connect_cmd', {
              ticket,
              profileId: tab.profile.id,
              keepaliveSecs: tab.profile.keepalive_secs ?? 15,
              host: session.host,
              port: session.port,
              username: session.username,
              cols,
              rows,
              ...auth,
              jump: jumpRequest(gateways, attempt ? undefined : jumpPasswords, jumpFingerprints),
              onX11:
                type === 'x11'
                  ? new Channel<XEvent>((event) => {
                      if (!disposed && !ended) x11.current?.receive(event)
                    })
                  : null,
              onAuth: interactive ? new Channel<Challenge>(prompt) : null,
              trustFingerprint,
              onEvent: filesOnly ? null : new Channel<api.PtyEvent>(onEvent),
              onDisconnect: filesOnly ? new Channel<api.PtyEvent>(onEvent) : null,
            })
          } finally {
            loginTicket = undefined
          }
        }
        let response = await login()
        while (!disposed && !ended && response.host_key_status === 'Unknown') {
          // A trust response can only advance along this immutable route. A
          // known key may skip a prompt, but never repeat or move backwards.
          const gateway = response.trust_target === 'gateway'
          const hop = gateway ? (response.trust_hop ?? (gateways.length === 1 ? 0 : -1)) : gateways.length
          if (
            attempt ||
            !response.fingerprint ||
            !Number.isInteger(hop) ||
            hop <= reviewedThrough ||
            (gateway ? !gateways[hop] : gateways.length > 0 && response.trust_target !== 'destination')
          ) {
            end(
              () =>
                t(
                  'Verify the host key before reconnecting.',
                  'Prüfe den Hostschlüssel vor der erneuten Verbindung.',
                ),
              false,
              'blocked',
            )
            return
          }
          log(gateway ? 'gateway' : 'key', hop + 1)
          checkHop(gateway ? hop : undefined)
          setHostKey(response.fingerprint)
          const accept = await new Promise<boolean>((resolve) => (trust.current = resolve))
          if (disposed || ended) return
          setHostKey('')
          if (!accept) {
            end(() => t('Host key not confirmed.', 'Hostschlüssel nicht bestätigt.'), false, 'rejected')
            return
          }
          log('accepted')
          reviewedThrough = hop
          if (gateway) jumpFingerprints[hop] = response.fingerprint
          else trustFingerprint = response.fingerprint
          response = await login()
        }
        if (!response.id)
          throw Error(t('Could not establish the SSH connection.', 'SSH-Verbindung nicht hergestellt.'))
        id = response.id
      } else if (session.type === 'serial') id = await api.serialOpen(session, onEvent)
      else if (session.type === 'local_shell') id = await api.ptySpawn(cols, rows, null, onEvent)
      else
        id = await api.invoke<string>('remote_pty_spawn', {
          session,
          cols,
          rows,
          onEvent: new Channel<api.PtyEvent>(onEvent),
        })
      if (disposed || ended) {
        await cleanup(id)
        return
      }
      if (reusable)
        stable = setTimeout(() => {
          retries.current = 0
        }, 60000)
      liveBackend.current = id
      current.current.update(id)
      if (ssh) {
        abortLogin.current = undefined
        log(attempt ? 'restored' : 'connected')
        const previousId = lastSsh.current
        lastSsh.current = id
        if (attempt && previousId && previousId !== id)
          void api.invoke('tunnel_restore', { sshId: id, previousId }).catch((e) => {
            if (!disposed && !ended) {
              log('tunnelError')
              notify(t('Check SSH tunnels. ', 'SSH-Tunnel prüfen. ') + String(e))
            }
          })
      }
      if (xterm) {
        adjust()
        if (current.current.active) focusPane()
        resize(xterm)
      }
    }
    start()
      .catch((e) => end(() => String(e), e instanceof Error && e.message.startsWith('SSH transport:')))
      .finally(() => {
        // Do not retain secrets in callbacks that live for the entire terminal lifetime.
        if (tab.credentials) {
          delete tab.credentials.password
          delete tab.credentials.passphrase
          tab.credentials.jumpPasswords?.fill('')
          delete tab.credentials.jumpPasswords
        }
      })
    return () => {
      disposed = true
      liveBackend.current = undefined
      abortLogin.current = undefined
      if (loginTicket) void cancelLogin(loginTicket)
      clearTimeout(stable)
      clearTimeout(ioTimeout)
      if (pending.current) reply(pending.current, null).catch(() => {})
      trust.current?.(false)
      observer.disconnect()
      if (id && !ended) cleanup(id).catch(() => {})
      xterm?.dispose()
    }
  }, [attempt])
  const inputLabel = t('Terminal input', 'Terminaleingabe')
  useEffect(() => {
    term.current?.textarea?.setAttribute('aria-label', inputLabel)
  }, [inputLabel, attempt])
  useEffect(() => {
    if (term.current) term.current.options.theme = theme
  }, [theme])
  useEffect(() => {
    if (visible && term.current) return installHighlights(term.current, prefs.highlights, theme)
  }, [visible, attempt, prefs.highlights, theme])
  useEffect(() => {
    const xterm = term.current
    if (!xterm) return
    xterm.options = {
      fontFamily: font(prefs),
      fontSize: prefs.fontSize,
      lineHeight: prefs.lineHeight ?? 1.22,
      scrollback: prefs.scrollback,
      cursorStyle: prefs.cursor,
    }
    if (visible) fit.current?.fit()
  }, [prefs.font, prefs.fontSize, prefs.lineHeight, prefs.scrollback, prefs.cursor, visible])
  useEffect(() => {
    if (!active || !visible) return
    focusPane()
    if (tab.state !== 'connected') return
    // Closing the login dialog or hiding files in a narrow split can drop
    // focus during layout. Never take it back from a control the user chose.
    const frame = requestAnimationFrame(() => {
      if (current.current.visible && document.activeElement === document.body) focusPane()
    })
    return () => cancelAnimationFrame(frame)
  }, [active, visible, finding, tab.state, attempt, hostKey, challenge, files])
  const find = (text: string, back = false) => {
    setQuery(text)
    if (!text) {
      term.current?.clearSelection()
      setMiss(false)
      return
    }
    setMiss(!(back ? search.current?.findPrevious(text) : search.current?.findNext(text)))
  }
  return (
    <section
      ref={root}
      className={'pane ' + (active ? 'focused' : '')}
      onMouseDown={activate}
      onFocus={activate}
      hidden={!visible}
    >
      <div className="panehead">
        <i className={'dot ' + tab.state} />
        {props.destination > 0 && <b className="macro-number">#{props.destination}</b>}
        <span className="truncate" title={tabTitle(tab) + ' · ' + address(tab.profile)}>
          {props.split ? tabTitle(tab) : address(tab.profile)}
        </span>
        <small>{names[type]}</small>
        {via && (
          <span className="truncate" title={via}>
            via {via}
          </span>
        )}
        <div className="grow" />
        {ssh && (
          <IconBtn title={logTitle()} aria-haspopup="dialog" onClick={(e) => setLogTrigger(e.currentTarget)}>
            <ListTree />
          </IconBtn>
        )}
        {!filesOnly && (
          <>
            {(type === 'ssh' || type === 'x11') && (
              <>
                <IconBtn
                  title={t('Linux status', 'Linux-Status')}
                  onClick={() => setMonitor((value) => !value)}
                  aria-pressed={monitor}
                  className={monitor ? 'lit' : ''}
                >
                  <Activity />
                </IconBtn>
                <IconBtn
                  aria-pressed={files}
                  title={t('SFTP files', 'SFTP-Dateien')}
                  className={'toggle-files ' + (files ? 'lit' : '')}
                  onClick={toggleFiles}
                >
                  <FolderOpen />
                </IconBtn>
              </>
            )}
            {type === 'serial' && tab.backendId && (
              <IconBtn title={t('Send break', 'Break senden')} onClick={() => confirmBreak(tab.backendId)}>
                <Zap />
              </IconBtn>
            )}
            <IconBtn title={t('Insert snippet', 'Snippets einfügen')} onClick={snippets}>
              <ClipboardList />
            </IconBtn>
            <IconBtn title={t('Find in terminal', 'Durchsuchen')} onClick={() => setFinding(!finding)}>
              <Search />
            </IconBtn>
            <IconBtn title={t('Clear terminal', 'Terminal leeren')} onClick={() => term.current?.clear()}>
              <Trash2 />
            </IconBtn>
            <IconBtn
              disabled={
                recordingState === 'saving' || (tab.state !== 'connected' && recordingState === 'off')
              }
              className={recordingState === 'off' ? '' : 'danger'}
              title={
                recordingState === 'off'
                  ? t('Record output', 'Ausgabe aufzeichnen')
                  : t('Save recording', 'Aufnahme speichern')
              }
              onClick={() => (recordingState === 'off' ? promptRecord(true) : saveRecording())}
            >
              {recordingState === 'off' ? (
                <Circle />
              ) : (
                <>
                  <Square fill="currentColor" />
                  {recordingState === 'record' ? 'REC' : t('Save', 'Speichern')}
                </>
              )}
            </IconBtn>
          </>
        )}
        <IconBtn title={t('Close session', 'Sitzung schließen')} onClick={close}>
          <X />
        </IconBtn>
      </div>
      {logTrigger && (
        <SshLog
          events={events}
          keepalive={tab.profile.keepalive_secs ?? 15}
          close={() => {
            setLogTrigger(undefined)
            // Wait for the modal to unmount without stealing focus from another pane.
            requestAnimationFrame(() => {
              if (
                current.current.active &&
                current.current.visible &&
                document.activeElement === document.body
              )
                logTrigger.focus()
            })
          }}
        />
      )}
      {breakId && (
        <Modal title={t('Send break?', 'Break senden?')} close={() => confirmBreak(undefined)}>
          <div className="stack">
            <p>
              {address(tab.profile)} ·{' '}
              {t(
                'A 250 ms break can interrupt the device.',
                'Ein Break-Signal von 250 ms kann das Gerät unterbrechen.',
              )}
            </p>
            <div className="bottom">
              <button className="btn" onClick={() => confirmBreak(undefined)}>
                {t('Cancel', 'Abbrechen')}
              </button>
              <button
                className="btn redbtn"
                disabled={tab.backendId !== breakId}
                onClick={() => {
                  confirmBreak(undefined)
                  void api.invoke('serial_break', { id: breakId }).then(
                    () => notify(t('Break sent.', 'Break gesendet.')),
                    (e) => notify(String(e)),
                  )
                }}
              >
                {t('Send break', 'Break senden')}
              </button>
            </div>
          </div>
        </Modal>
      )}
      <div className="panebody">
        {!filesOnly && (
          <div className="termwrap" style={{ backgroundColor: theme.background }}>
            <div
              className="termview"
              ref={view}
              onPasteCapture={(e) => {
                const text = e.clipboardData.getData('text/plain')
                if (!needsReview(text)) return
                e.preventDefault()
                e.stopPropagation()
                paste(text)
              }}
            />
            {finding && (
              <div className="find">
                <input
                  ref={searchField}
                  aria-label={t('Find in terminal', 'Terminal durchsuchen')}
                  autoFocus
                  value={query}
                  placeholder={t('Find', 'Suchen')}
                  onChange={(e) => find(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.nativeEvent.isComposing || e.keyCode === 229) return
                    if (e.key === 'Enter') find(query, e.shiftKey)
                    if (e.key === 'Escape') setFinding(false)
                  }}
                />
                {miss && <small>{t('No matches', '0 Treffer')}</small>}
                <IconBtn title={t('Previous match', 'Zurück')} onClick={() => find(query, true)}>
                  <ArrowUp />
                </IconBtn>
                <IconBtn title={t('Next match', 'Weiter')} onClick={() => find(query)}>
                  <ArrowDown />
                </IconBtn>
                <IconBtn title={t('Close search', 'Suche schließen')} onClick={() => setFinding(false)}>
                  <X />
                </IconBtn>
              </div>
            )}
          </div>
        )}
        {type === 'x11' && !failure && <XServer key={attempt} ref={x11} />}
        {(files || keepFiles) && (type === 'ssh' || type === 'x11' || filesOnly) && (
          <Files
            hidden={!files}
            target={address(tab.profile)}
            directory={directory}
            id={tab.backendId}
            standalone={filesOnly}
          />
        )}
        {challenge && (
          <div className="connecting">
            <form
              key={challenge.requestId}
              className="trust stack"
              autoComplete="off"
              onSubmit={(e) => {
                e.preventDefault()
                const data = new FormData(e.currentTarget)
                answer(challenge.prompts.map((_, i) => String(data.get('a' + i) ?? '')))
              }}
            >
              <h2>{t('SSH authentication', 'SSH-Anmeldung')}</h2>
              <strong>{address(tab.profile)}</strong>
              {challenge.name && <p>{challenge.name}</p>}
              {challenge.instructions && <p>{challenge.instructions}</p>}
              {challenge.prompts.map(({ prompt, echo }, i) => (
                <label key={i}>
                  {prompt || t('Response', 'Antwort')}
                  <input
                    autoFocus={i === 0 && active}
                    name={'a' + i}
                    type={echo ? 'text' : 'password'}
                    autoComplete="off"
                  />
                </label>
              ))}
              <div className="bottom">
                <button type="button" className="btn" onClick={() => answer(null)}>
                  {t('Cancel', 'Abbrechen')}
                </button>
                <button className="btn primary">{t('Send response', 'Antwort senden')}</button>
              </div>
            </form>
          </div>
        )}
        {!tab.backendId && !failure && !challenge && !hostKey && (
          <div className={ssh ? 'connecting ssh-opening' : 'connecting'}>
            <Busy />
            {attempt
              ? t('Reconnecting…', 'Verbindung wird wiederhergestellt …') + ' ' + retries.current + '/3'
              : t('Connecting…', 'Verbindung wird aufgebaut …')}
            {ssh && (
              <button className="btn" onClick={() => abortLogin.current?.()}>
                {t('Cancel connection', 'Aufbau abbrechen')}
              </button>
            )}
          </div>
        )}
        {hostKey && (
          <div className="connecting">
            <div className="trust stack">
              <ShieldCheck size={26} />
              <h2>
                {checkingHop !== undefined
                  ? t('Unknown jump host', 'Unbekannter Jump Host') +
                    ' · ' +
                    (checkingHop + 1) +
                    '/' +
                    gateways.length
                  : t('Unknown SSH host', 'Unbekannter SSH-Host')}
              </h2>
              <p>
                {t(
                  `Verify the fingerprint for ${verifying} through a separate, trusted channel before connecting.`,
                  `Prüfe den Fingerabdruck von ${verifying} über einen unabhängigen Kanal, bevor du ihm vertraust.`,
                )}
              </p>
              <code>{hostKey}</code>
              <div className="actions">
                <button className="btn" onClick={() => trust.current?.(false)}>
                  {t('Cancel', 'Abbrechen')}
                </button>
                <button className="btn primary" onClick={() => trust.current?.(true)}>
                  <Check />
                  {t('Trust and connect', 'Vertrauen und verbinden')}
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
      {monitor && <RemoteStatus id={tab.backendId} visible={visible} />}
      {countdown !== undefined ? (
        <div className="errline ssh-retry">
          <span role="status">
            {t('Connection lost. Reconnecting in ', 'Verbindung verloren. Neuer Versuch in ')}
            {countdown} s · {retries.current}/3
          </span>
          <button
            className="btn"
            onClick={() => {
              tick(undefined)
              log('cancelledRetry')
              current.current.update()
            }}
          >
            {t('Cancel', 'Abbrechen')}
          </button>
          <button className="btn" onClick={() => tick(0)}>
            {t('Reconnect now', 'Jetzt neu verbinden')}
          </button>
        </div>
      ) : (
        failure && (
          <div className="errline">
            <Notice>{failure()}</Notice>
            <button className="btn" onClick={retry}>
              <RefreshCw />
              {t('Reconnect', 'Erneut verbinden')}
            </button>
          </div>
        )
      )}
      {review && (
        <Modal title={t('Review paste', 'Einfügen prüfen')} close={() => setReview(undefined)}>
          <div className="stack">
            <strong>
              {tabTitle(tab)} · {address(tab.profile)}
            </strong>
            <PastePreview text={review.text} />
            <div className="bottom">
              <button className="btn" type="button" onClick={() => setReview(undefined)}>
                {t('Cancel', 'Abbrechen')}
              </button>
              <button
                className="btn primary"
                disabled={tab.backendId !== review.id}
                onClick={() => {
                  setReview(undefined)
                  insert(review.text, review.id)
                }}
              >
                {t('Paste', 'Einfügen')}
              </button>
            </div>
          </div>
        </Modal>
      )}
      {recordPrompt && (
        <Modal title={t('Record output', 'Ausgabe aufzeichnen')} close={() => promptRecord(false)}>
          <div className="stack">
            <p>
              {t(
                'Terminal output can contain sensitive data. Input is recorded only when it appears on screen. Stop the recording to save a .cast file. Closing the tab discards unsaved recordings.',
                'Alle angezeigten Terminaldaten können sensible Informationen enthalten. Eingaben werden nur erfasst, wenn sie im Terminal erscheinen. Beende die Aufnahme zum Speichern als .cast-Datei. Beim Schließen des Tabs geht eine ungespeicherte Aufnahme verloren.',
              )}
            </p>
            <button className="btn primary" onClick={startRecording}>
              {t('Start recording', 'Aufnahme starten')}
            </button>
          </div>
        </Modal>
      )}
    </section>
  )
})
export default TerminalPane
