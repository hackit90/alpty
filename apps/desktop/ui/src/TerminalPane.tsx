import { forwardRef, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react'
import { Channel } from '@tauri-apps/api/core'
import { openUrl } from '@tauri-apps/plugin-opener'
import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import { WebLinksAddon } from '@xterm/addon-web-links'
import { SearchAddon } from '@xterm/addon-search'
import '@xterm/xterm/css/xterm.css'
import {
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
import { Busy, IconBtn, Modal, Notice } from './common'
import { address, names, remoteDirectory } from './profiles'
import { terminalTheme } from './themes'
import Files from './Files'

export type PaneHandle = {
  hasRecording: () => boolean
  paste: (s: string) => void
  find: () => void
  focus: () => void
  write: (data: string) => Promise<void>
}
type Props = {
  tab: api.Connection
  active: boolean
  visible: boolean
  prefs: api.Preferences
  light: boolean
  update: (backendId?: string) => void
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

const TerminalPane = forwardRef<PaneHandle, Props>((props, ref) => {
  const { tab, active, visible, prefs, light, close, retry, activate, snippets, notify } = props
  const theme = useMemo(() => terminalTheme(prefs.theme, light), [prefs.theme, light])
  const { session } = tab.profile,
    type = session.type,
    filesOnly = type === 'sftp'
  const view = useRef<HTMLDivElement>(null),
    term = useRef<Terminal>(),
    fit = useRef<FitAddon>(),
    search = useRef<SearchAddon>()
  const [directory, setDirectory] = useState<string>()
  const [files, setFiles] = useState(filesOnly || (type === 'ssh' && prefs.sftp))
  const [finding, setFinding] = useState(false),
    [query, setQuery] = useState(''),
    [miss, setMiss] = useState(false)
  const [failure, fail] = useState(''),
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
  const [recordingState, setRecordingState] = useState<'off' | 'record' | 'saving' | 'pending'>('off')
  const [recordPrompt, promptRecord] = useState(false)
  const current = useRef(props)
  current.current = props
  const write = useRef<(text: string) => Promise<void>>(async () => {
    throw Error('Sitzung geschlossen')
  })
  useImperativeHandle(ref, () => ({
    hasRecording: () => !!recording.current,
    paste: (text) => {
      term.current?.paste(text)
      term.current?.focus()
    },
    find: () => !filesOnly && setFinding(true),
    focus: () => term.current?.focus(),
    write: (text) => write.current(text),
  }))

  const startRecording = () => {
    const t = term.current!
    recording.current = {
      start: performance.now(),
      lines: [
        JSON.stringify({
          version: 2,
          width: t.cols,
          height: t.rows,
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
      notify('Aufnahmelimit erreicht. Bitte Aufnahme speichern.')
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
      notify('Keine Ausgabe aufgezeichnet.')
      return
    }
    rec.start = -1
    setRecordingState('saving')
    try {
      if (await api.invoke<boolean>('recording_save', { content: rec.lines.join('\n') + '\n' })) {
        recording.current = undefined
        setRecordingState('off')
        notify('Aufnahme gespeichert.')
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
    const t = (term.current = filesOnly
      ? undefined
      : new Terminal({
          fontFamily: font(prefs),
          fontSize: prefs.fontSize,
          lineHeight: 1.22,
          scrollback: prefs.scrollback,
          cursorStyle: prefs.cursor,
          cursorBlink: true,
          theme,
          allowProposedApi: false,
        }))
    const fitter = (fit.current = new FitAddon())
    const finder = (search.current = new SearchAddon())
    const ssh = type === 'ssh' || filesOnly
    const cleanup = (key: string) =>
      ssh ? api.sshDisconnect(key) : type === 'serial' ? api.serialClose(key) : api.ptyKill(key)
    function end(message: string) {
      if (disposed || ended) return
      ended = true
      ask(undefined)
      pending.current = undefined
      fail(message)
      current.current.update()
      if (recording.current?.start !== undefined && recording.current.start >= 0) {
        recording.current.start = -1
        setRecordingState('pending')
      }
      if (id) cleanup(id).catch(() => {})
    }
    function onEvent(event: api.PtyEvent) {
      if (disposed || ended) return
      if (event.event === 'data') {
        capture('o', event.data.data)
        t?.write(event.data.data)
      } else
        end(event.event === 'error' ? event.data.message : 'Sitzung beendet · Exit-Code ' + event.data.code)
    }
    let queue = Promise.resolve()
    write.current = (data) => {
      if (!id || disposed || ended) return Promise.reject(Error('Sitzung ist nicht aktiv.'))
      const task = queue.then(() =>
        api.invoke<void>(type === 'ssh' ? 'ssh_write' : type === 'serial' ? 'serial_write' : 'pty_write', {
          id,
          data,
        }),
      )
      queue = task.catch((e) => end(String(e)))
      return task
    }
    function resize({ cols, rows }: { cols: number; rows: number }) {
      if (id && !ended && type !== 'serial') {
        capture('r', cols + 'x' + rows)
        api.invoke(ssh ? 'ssh_resize' : 'pty_resize', { id, cols, rows }).catch((e) => end(String(e)))
      }
    }
    function adjust() {
      if (view.current?.clientWidth && view.current.clientHeight) fitter.fit()
    }
    const observer = new ResizeObserver(adjust)
    if (t && view.current) {
      t.loadAddon(fitter)
      t.loadAddon(finder)
      // Do not let remote terminal escapes replace the system clipboard.
      t.parser.registerOscHandler(52, () => true)
      t.parser.registerOscHandler(8, () => true)
      if (type === 'ssh')
        t.parser.registerOscHandler(7, (value) => {
          setDirectory(remoteDirectory(value))
          return true
        })
      t.loadAddon(
        new WebLinksAddon((event, url) => {
          if ((event.metaKey || event.ctrlKey) && /^https?:\/\//i.test(url))
            openUrl(url).catch((e) => notify(String(e)))
        }),
      )
      t.open(view.current)
      adjust()
      observer.observe(view.current)
      t.onData((s) => {
        if (id && !ended) write.current(s).catch(() => {})
      })
      t.onResize(resize)
      t.attachCustomKeyEventHandler((e) => {
        if (e.type === 'keydown' && (e.metaKey || (e.ctrlKey && e.shiftKey))) {
          const k = e.key.toLowerCase()
          if (k === 'c' && t.hasSelection()) {
            navigator.clipboard.writeText(t.getSelection()).catch(() => notify('Kopieren fehlgeschlagen.'))
            return false
          }
          if (['f', 'k', 't', 'w', 'n', 'd', 'b'].includes(k)) return false
        }
        return true
      })
    }
    const start = async () => {
      const cols = t?.cols || 80,
        rows = t?.rows || 24
      if (session.type === 'ssh' || session.type === 'sftp') {
        const { interactive, ...auth } = tab.credentials || {}
        const prompt = (q: Challenge) => {
          if (disposed || ended) {
            reply(q.requestId, null).catch(() => {})
            return
          }
          pending.current = q.requestId
          ask(q)
        }
        const login = (trustFingerprint?: string) =>
          api.invoke<api.SshConnectResult>('ssh_connect_cmd', {
            host: session.host,
            port: session.port,
            username: session.username,
            cols,
            rows,
            ...auth,
            onAuth: interactive ? new Channel<Challenge>(prompt) : null,
            trustFingerprint,
            onEvent: filesOnly ? null : new Channel<api.PtyEvent>(onEvent),
          })
        let response = await login()
        if (disposed) {
          if (response.id) await cleanup(response.id)
          return
        }
        if (response.host_key_status === 'Unknown') {
          setHostKey(response.fingerprint)
          const accept = await new Promise<boolean>((resolve) => (trust.current = resolve))
          if (disposed) return
          setHostKey('')
          if (!accept) {
            end('Hostschlüssel nicht bestätigt.')
            return
          }
          response = await login(response.fingerprint)
        }
        if (!response.id) throw Error('SSH-Verbindung nicht hergestellt.')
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
      current.current.update(id)
      if (t) {
        adjust()
        if (current.current.active) t.focus()
        resize(t)
      }
    }
    start()
      .catch((e) => end(String(e)))
      .finally(() => {
        // Do not retain secrets in callbacks that live for the entire terminal lifetime.
        if (tab.credentials) {
          delete tab.credentials.password
          delete tab.credentials.passphrase
        }
      })
    const poll = filesOnly
      ? setInterval(() => {
          if (id && !ended)
            api
              .sshList()
              .then((ids) => {
                if (!ids.includes(id)) end('Verbindung getrennt.')
              })
              .catch(() => {})
        }, 5000)
      : undefined
    return () => {
      disposed = true
      clearInterval(poll)
      if (pending.current) reply(pending.current, null).catch(() => {})
      trust.current?.(false)
      observer.disconnect()
      if (id && !ended) cleanup(id).catch(() => {})
      t?.dispose()
    }
  }, [])
  useEffect(() => {
    if (term.current) term.current.options.theme = theme
  }, [theme])
  useEffect(() => {
    const t = term.current
    if (!t) return
    t.options = {
      fontFamily: font(prefs),
      fontSize: prefs.fontSize,
      scrollback: prefs.scrollback,
      cursorStyle: prefs.cursor,
    }
    if (visible) fit.current?.fit()
  }, [prefs.font, prefs.fontSize, prefs.scrollback, prefs.cursor, visible])
  useEffect(() => {
    if (active && !finding) term.current?.focus()
  }, [active, finding, tab.state])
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
      className={'pane ' + (active ? 'focused' : '')}
      onMouseDown={activate}
      onFocus={activate}
      hidden={!visible}
    >
      <div className="panehead">
        <i className={'dot ' + tab.state} />
        <span className="truncate">{address(tab.profile)}</span>
        <small>{names[type]}</small>
        <div className="grow" />
        {!filesOnly && (
          <>
            {type === 'ssh' && (
              <IconBtn title="SFTP-Dateien" className={files ? 'lit' : ''} onClick={() => setFiles(!files)}>
                <FolderOpen />
              </IconBtn>
            )}
            <IconBtn title="Snippets einfügen" onClick={snippets}>
              <ClipboardList />
            </IconBtn>
            <IconBtn title="Durchsuchen" onClick={() => setFinding(!finding)}>
              <Search />
            </IconBtn>
            <IconBtn title="Terminal leeren" onClick={() => term.current?.clear()}>
              <Trash2 />
            </IconBtn>
            <IconBtn
              disabled={
                recordingState === 'saving' || (tab.state !== 'connected' && recordingState === 'off')
              }
              className={recordingState === 'off' ? '' : 'danger'}
              title={recordingState === 'off' ? 'Ausgabe aufzeichnen' : 'Aufnahme speichern'}
              onClick={() => (recordingState === 'off' ? promptRecord(true) : saveRecording())}
            >
              {recordingState === 'off' ? (
                <Circle />
              ) : (
                <>
                  <Square fill="currentColor" />
                  {recordingState === 'record' ? 'REC' : 'Speichern'}
                </>
              )}
            </IconBtn>
          </>
        )}
        <IconBtn title="Sitzung schließen" onClick={close}>
          <X />
        </IconBtn>
      </div>
      <div className="panebody">
        {!filesOnly && (
          <div className="termwrap">
            <div className="termview" ref={view} />
            {finding && (
              <div className="find">
                <input
                  aria-label="Terminal durchsuchen"
                  autoFocus
                  value={query}
                  placeholder="Suchen"
                  onChange={(e) => find(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') find(query, e.shiftKey)
                    if (e.key === 'Escape') setFinding(false)
                  }}
                />
                {miss && <small>0 Treffer</small>}
                <IconBtn title="Zurück" onClick={() => find(query, true)}>
                  <ArrowUp />
                </IconBtn>
                <IconBtn title="Weiter" onClick={() => find(query)}>
                  <ArrowDown />
                </IconBtn>
                <IconBtn title="Suche schließen" onClick={() => setFinding(false)}>
                  <X />
                </IconBtn>
              </div>
            )}
          </div>
        )}
        {files && tab.backendId && (
          <Files directory={directory} id={tab.backendId} standalone={filesOnly} notify={notify} />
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
              <h2>SSH-Anmeldung</h2>
              <strong>{address(tab.profile)}</strong>
              {challenge.name && <p>{challenge.name}</p>}
              {challenge.instructions && <p>{challenge.instructions}</p>}
              {challenge.prompts.map(({ prompt, echo }, i) => (
                <label key={i}>
                  {prompt || 'Antwort'}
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
                  Abbrechen
                </button>
                <button className="btn primary">Antwort senden</button>
              </div>
            </form>
          </div>
        )}
        {tab.state === 'opening' && !challenge && !hostKey && (
          <div className="connecting">
            <Busy />
            Verbindung wird aufgebaut …
          </div>
        )}
        {hostKey && (
          <div className="connecting">
            <div className="trust stack">
              <ShieldCheck size={26} />
              <h2>Unbekannter SSH-Host</h2>
              <p>
                Prüfe den Fingerabdruck von {address(tab.profile)} über einen unabhängigen Kanal, bevor du ihm
                vertraust.
              </p>
              <code>{hostKey}</code>
              <div className="actions">
                <button className="btn" onClick={() => trust.current?.(false)}>
                  Abbrechen
                </button>
                <button className="btn primary" onClick={() => trust.current?.(true)}>
                  <Check />
                  Vertrauen und verbinden
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
      {failure && (
        <div className="errline">
          <Notice>{failure}</Notice>
          <button className="btn" onClick={retry}>
            <RefreshCw />
            Erneut verbinden
          </button>
        </div>
      )}
      {recordPrompt && (
        <Modal title="Ausgabe aufzeichnen" close={() => promptRecord(false)}>
          <div className="stack">
            <p>
              Alle angezeigten Terminaldaten können sensible Informationen enthalten. Eingaben werden nur
              erfasst, wenn sie im Terminal erscheinen. Beende die Aufnahme zum Speichern als .cast-Datei.
              Beim Schließen des Tabs geht eine ungespeicherte Aufnahme verloren.
            </p>
            <button className="btn primary" onClick={startRecording}>
              Aufnahme starten
            </button>
          </div>
        </Modal>
      )}
    </section>
  )
})
export default TerminalPane
