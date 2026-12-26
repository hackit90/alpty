import {
  forwardRef,
  useLayoutEffect,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react'
import { AlertTriangle, Clipboard, Command, Copy, MonitorCog, RefreshCw, Send } from 'lucide-react'
import { invoke } from './api'
import { IconBtn, Modal, Notice, mod } from './common'
import { t } from './i18n'
import type { RdpShortcut } from './rdp'
import './RdpTools.css'

type Capabilities = {
  type: 'tools'
  epoch: string
  clipboard: boolean
  text: boolean
  offered: boolean
  reading: boolean
  resize: boolean
}
const feedback = {
  rejected: () => t('The server rejected clipboard sharing.', 'Der Server hat die Zwischenablage abgelehnt.'),
  supplied: () => t('Text transferred to the remote desktop.', 'Text an den Remote-Desktop übertragen.'),
  expired: () => t('The text offer expired.', 'Die Textfreigabe ist abgelaufen.'),
  failed: () =>
    t('Could not read Unicode text up to 64 KiB.', 'Unicode-Text bis 64 KiB konnte nicht gelesen werden.'),
  received: () => t('Text received. Review before copying.', 'Text empfangen. Vor dem Kopieren prüfen.'),
  unavailable: () =>
    t(
      'Clipboard unavailable. Try copying text on the remote desktop again.',
      'Zwischenablage nicht verfügbar. Kopiere den Text auf dem Remote-Desktop erneut.',
    ),
  timeout: () =>
    t(
      'The server did not reply. Waiting for the outstanding response.',
      'Keine Serverantwort. Die Anfrage steht noch aus.',
    ),
  copied: () => t('Copied.', 'Kopiert.'),
  select: () => t('Press ' + mod + 'C to copy.', 'Zum Kopieren ' + mod + 'C drücken.'),
  resizefailed: () =>
    t('The server could not apply this resolution.', 'Der Server konnte diese Auflösung nicht übernehmen.'),
  queued: () =>
    t('Resolution requested. Waiting for the server.', 'Auflösung angefordert. Warte auf den Server.'),
  deferred: () =>
    t('The server has not confirmed the change.', 'Der Server hat die Änderung noch nicht bestätigt.'),
  busy: () => t('Could not send the request. Try again.', 'Anfrage fehlgeschlagen. Bitte erneut versuchen.'),
}
type Feedback = keyof typeof feedback
type Reply = { type: 'clipboard'; epoch: string; status: Feedback; request?: number; text?: string }
export type ToolEvent = Capabilities | Reply
export type ToolsHandle = { receive: (event: ToolEvent) => void; reset: () => void; resized: () => void }
type Action =
  | { kind: 'offer'; text: string }
  | { kind: 'read'; request: number }
  | { kind: 'resize'; width: number; height: number; scale?: number }
type Props = {
  id?: string
  host: string
  active: boolean
  viewOnly: boolean
  size: string
  paneSize: () => [number, number]
  shortcut: (combo: RdpShortcut) => void
  focus: () => void
}
const resolutions = [
  [1280, 720],
  [1366, 768],
  [1600, 900],
  [1920, 1080],
  [2560, 1440],
  [3840, 2160],
]
const combos: RdpShortcut[] = [
  'Ctrl+Alt+Delete',
  'Ctrl+Shift+Esc',
  'Alt+Tab',
  'Alt+F4',
  'Win+E',
  'Win+D',
  'Win+Tab',
  'Win+R',
]
function onVisibilityChange(listener: () => void) {
  document.addEventListener('visibilitychange', listener)
  return () => document.removeEventListener('visibilitychange', listener)
}
const limit = 64 * 1024
const byteCount = (s: string) => new TextEncoder().encode(s).length

// Neither opening the dialog nor connecting reads the local or remote clipboard.
// Remote text lives only for the lifetime of the matching open dialog.
export const RdpTools = forwardRef<ToolsHandle, Props>(function RdpTools(
  { id, host, active, viewOnly, size, paneSize, shortcut, focus },
  ref,
) {
  const [caps, setCaps] = useState<Capabilities>()
  const [dialog, open] = useState<'keys' | 'clip' | 'resolution'>()
  const [draft, setDraft] = useState('')
  const [received, setReceived] = useState('')
  const [status, setStatus] = useState<Feedback>()
  const [display, setDisplay] = useState<Feedback>()
  const [dpi, setDpi] = useState(0)
  const [resolution, setResolution] = useState('pane')
  const serial = useRef(0)
  const pending = useRef<number>()
  const desktopEpoch = useRef<string>()
  const dialogVersion = useRef(0)
  const incoming = useRef<HTMLTextAreaElement>(null)
  const foreground = useSyncExternalStore(onVisibilityChange, () => !document.hidden)
  const enabled = !!id && active && !viewOnly && foreground
  const [revocation, markRevoke] = useState<'pending' | 'failed'>()
  const revoking = useRef<string>()
  // A request may have reached the input queue before its first status event.
  // Keep its epoch until an acknowledged revoke or a new connection epoch.
  const requested = useRef<string>()
  const revokeError = t(
    'Text sharing may still be active. Retry revocation.',
    'Text ist eventuell noch freigegeben. Widerruf erneut versuchen.',
  )
  const retryLabel = t('Retry revocation', 'Widerruf wiederholen')
  useEffect(
    () => () => {
      revoking.current = undefined
    },
    [],
  )

  async function revoke() {
    if (!id || !caps || revoking.current) return
    const epoch = caps.epoch
    revoking.current = epoch
    markRevoke('pending')
    const event = { type: 'tool', epoch, action: { kind: 'clear' } }
    for (const delay of [0, 200, 800]) {
      if (delay) await new Promise((resolve) => setTimeout(resolve, delay))
      if (revoking.current !== epoch) return
      try {
        // Resolves only after the native desktop task invalidates this grant.
        await invoke('rdp_input', { id, events: [event] })
        if (revoking.current !== epoch) return
        if (requested.current === epoch) requested.current = undefined
        setCaps((old) => (old?.epoch === epoch ? { ...old, offered: false, reading: false } : old))
        revoking.current = undefined
        markRevoke(undefined)
        return
      } catch {
        if (revoking.current !== epoch) return
      }
    }
    revoking.current = undefined
    markRevoke('failed')
  }

  function clearDialog() {
    dialogVersion.current++
    open(undefined)
    pending.current = undefined
    setReceived('')
    setDraft('')
    setStatus(undefined)
  }
  function close() {
    clearDialog()
    requestAnimationFrame(focus)
  }
  function send(action: Action) {
    if (!id || !caps || !enabled || (action.kind !== 'resize' && revocation)) return
    const { epoch } = caps
    const version = dialogVersion.current
    const current = () =>
      desktopEpoch.current === epoch && (action.kind === 'resize' || dialogVersion.current === version)
    if (action.kind !== 'resize') requested.current = epoch
    const event = { type: 'tool', epoch, action }
    void invoke('rdp_input', { id, events: [event] })
      .then(() => {
        if (action.kind === 'offer' && current()) setDraft((text) => (text === action.text ? '' : text))
      })
      .catch(() => {
        if (!current()) return
        if (action.kind === 'resize') setDisplay('busy')
        else setStatus('busy')
      })
  }
  useImperativeHandle(ref, () => ({
    reset() {
      desktopEpoch.current = undefined
      requested.current = undefined
      revoking.current = undefined
      markRevoke(undefined)
      setCaps(undefined)
      clearDialog()
      setDisplay(undefined)
      setDpi(0)
      setResolution('pane')
    },
    resized() {
      setDisplay(undefined)
    },
    receive(event) {
      if (event.type === 'tools') {
        desktopEpoch.current = event.epoch
        if (requested.current !== event.epoch) requested.current = undefined
        if (
          !event.offered &&
          !event.reading &&
          revoking.current !== event.epoch &&
          requested.current !== event.epoch
        ) {
          revoking.current = undefined
          markRevoke(undefined)
        }
        setCaps(event)
        return
      }
      if (!enabled || event.epoch !== caps?.epoch) return
      if (event.status === 'resizefailed') {
        setDisplay(event.status)
        return
      }
      if (dialog !== 'clip') return
      if (event.request !== undefined && pending.current !== event.request) return
      if (event.status === 'received') {
        if (!event.request || event.text === undefined || byteCount(event.text) > limit) return
        setReceived(event.text)
      }
      if (event.request !== undefined) pending.current = undefined
      setStatus(event.status)
    },
  }))
  useLayoutEffect(() => {
    if (enabled) return
    clearDialog()
    if (caps?.clipboard && (caps.offered || caps.reading || requested.current === caps.epoch)) void revoke()
  }, [enabled, caps?.clipboard, caps?.offered, caps?.reading, caps?.epoch])
  useEffect(() => {
    if (display !== 'queued') return
    const timer = setTimeout(() => setDisplay('deferred'), 12000)
    return () => clearTimeout(timer)
  }, [display])

  async function copy() {
    if (!received || !enabled) return
    const version = dialogVersion.current
    try {
      await navigator.clipboard.writeText(received)
      if (version === dialogVersion.current) setStatus('copied')
    } catch {
      if (version !== dialogVersion.current) return
      incoming.current?.select()
      setStatus('select')
    }
  }
  const nbytes = byteCount(draft)
  const invalid = nbytes > limit || draft.includes('\0')
  const keysLabel = t('Send keyboard shortcut', 'Tastenkürzel senden')
  const clipboardLabel = t('RDP clipboard', 'RDP-Zwischenablage')
  const displayLabel = t('Remote resolution', 'Remote-Auflösung')
  function resize() {
    const [width, height] = resolution === 'pane' ? paneSize() : resolution.split('x').map(Number)
    const w = Math.max(800, Math.min(4096, Math.floor(width / 2) * 2))
    const h = Math.max(600, Math.min(2160, height))
    if (!dpi && size === w + ' × ' + h) {
      close()
      return
    }
    setDisplay('queued')
    send({ kind: 'resize', width: w, height: h, scale: dpi || undefined })
  }
  if (!id) return null
  return (
    <>
      {revocation === 'failed' && dialog !== 'clip' && (
        <button className="rdp-clear-failed" title={revokeError} onClick={() => void revoke()}>
          <AlertTriangle size={15} />
          <span role="alert">{retryLabel}</span>
        </button>
      )}
      <IconBtn title={displayLabel} disabled={viewOnly} onClick={() => open('resolution')}>
        <MonitorCog />
      </IconBtn>
      <IconBtn
        title={clipboardLabel}
        disabled={viewOnly}
        className={caps?.offered ? 'lit' : ''}
        onClick={() => open('clip')}
      >
        <Clipboard />
      </IconBtn>
      <IconBtn title={keysLabel} disabled={viewOnly} onClick={() => open('keys')}>
        <Command />
      </IconBtn>
      {enabled && dialog === 'keys' && (
        <Modal title={keysLabel} icon={Command} close={close}>
          <div className="stack">
            <strong>{host}</strong>
            <div className="rdp-combos">
              {combos.map((combo) => (
                <button
                  key={combo}
                  className="btn"
                  onClick={() => {
                    shortcut(combo)
                    close()
                  }}
                >
                  {combo}
                </button>
              ))}
            </div>
          </div>
        </Modal>
      )}
      {enabled && dialog === 'resolution' && (
        <Modal title={displayLabel} icon={MonitorCog} close={close}>
          <div className="stack">
            <strong>
              {host} · {size}
            </strong>
            {!caps?.resize ? (
              <p>
                {t(
                  'This session has no Display Control channel. Use Fit to pane to scale the local view.',
                  'In dieser Sitzung fehlt der Display-Control-Kanal. Mit „An Fenster anpassen“ skalierst du die lokale Ansicht.',
                )}
              </p>
            ) : (
              <>
                <label>
                  {t('Desktop resolution', 'Desktop-Auflösung')}
                  <select value={resolution} onChange={(e) => setResolution(e.currentTarget.value)}>
                    <option value="pane">{t('Match current pane', 'Aktuelle Fenstergröße')}</option>
                    {resolutions.map(([w, h]) => (
                      <option value={w + 'x' + h} key={w}>
                        {w} × {h}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  {t('Desktop scaling', 'Desktop-Skalierung')}
                  <select value={dpi} onChange={(e) => setDpi(Number(e.currentTarget.value))}>
                    <option value={0}>{t('Server default', 'Servervorgabe')}</option>
                    {[100, 125, 150, 175, 200, 250, 300].map((n) => (
                      <option key={n} value={n}>
                        {n}%
                      </option>
                    ))}
                  </select>
                </label>
                <small className="rdp-detail">
                  {t(
                    'Changes the desktop on the server. The server may limit the size.',
                    'Ändert die Desktopgröße auf dem Server. Der Server kann die Größe begrenzen.',
                  )}
                </small>
                {display && <p role="status">{feedback[display]()}</p>}
                <div className="bottom">
                  <button className="btn" onClick={close}>
                    {t('Close', 'Schließen')}
                  </button>
                  <button className="btn primary" onClick={resize} disabled={display === 'queued'}>
                    {t('Apply resolution', 'Auflösung übernehmen')}
                  </button>
                </div>
              </>
            )}
          </div>
        </Modal>
      )}
      {enabled && dialog === 'clip' && (
        <Modal title={clipboardLabel} icon={Clipboard} close={close}>
          <div className="stack rdp-clip">
            <strong>{host}</strong>
            {!caps?.clipboard ? (
              <p>
                {t(
                  'Clipboard redirection is unavailable in this session.',
                  'Die Zwischenablage ist in dieser Sitzung nicht verfügbar.',
                )}
              </p>
            ) : (
              <>
                <label>
                  {t('From remote desktop', 'Vom Remote-Desktop')}
                  <textarea
                    rows={3}
                    readOnly
                    ref={incoming}
                    value={received}
                    spellCheck={false}
                    placeholder={
                      caps.text
                        ? t('Select Read text to preview.', 'Wähle „Text abrufen“ für eine Vorschau.')
                        : t(
                            'Copy text on the remote desktop first.',
                            'Kopiere zuerst Text auf dem Remote-Desktop.',
                          )
                    }
                  />
                </label>
                <div className="actions">
                  <button
                    className="btn"
                    disabled={!caps.text || caps.reading || !!revocation}
                    onClick={() => {
                      const request = ++serial.current
                      pending.current = request
                      setReceived('')
                      setStatus(undefined)
                      send({ kind: 'read', request })
                    }}
                  >
                    <RefreshCw />
                    {caps.reading ? t('Reading…', 'Wird gelesen …') : t('Read text', 'Text abrufen')}
                  </button>
                  <button className="btn" disabled={!received} onClick={copy}>
                    <Copy />
                    {t('Copy text', 'Text kopieren')}
                  </button>
                </div>
                <label>
                  {t('To remote desktop', 'Zum Remote-Desktop')}
                  <textarea
                    rows={3}
                    maxLength={limit + 1}
                    value={draft}
                    onChange={(e) => setDraft(e.target.value)}
                    autoComplete="off"
                    autoCorrect="off"
                    spellCheck={false}
                    autoCapitalize="off"
                  />
                </label>
                <small className="rdp-detail">
                  {t(
                    'Manual Unicode text only, up to 64 KiB. The server can request your text once within 60 seconds.',
                    'Manueller Unicode-Text bis 64 KiB. Der Server kann den Text innerhalb von 60 Sekunden einmal abrufen.',
                  )}
                </small>
                <Notice>
                  {invalid
                    ? t(
                        'Use at most 64 KiB without null characters.',
                        'Maximal 64 KiB ohne Nullzeichen eingeben.',
                      )
                    : ''}
                </Notice>
                {revocation === 'failed' && <Notice>{revokeError}</Notice>}
                {revocation === 'pending' && <p role="status">{t('Revoking…', 'Widerruf läuft …')}</p>}
                {caps.offered && !revocation && (
                  <p role="status">
                    {t(
                      'Text available. Paste it on the remote desktop.',
                      'Text freigegeben. Füge ihn auf dem Remote-Desktop ein.',
                    )}
                  </p>
                )}
                {status && <p role="status">{feedback[status]()}</p>}
                <div className="bottom">
                  <button className="btn" onClick={close}>
                    {t('Close', 'Schließen')}
                  </button>
                  {(caps.offered || revocation) && (
                    <button className="btn" disabled={revocation === 'pending'} onClick={() => void revoke()}>
                      {revocation === 'failed' ? retryLabel : t('Revoke', 'Widerrufen')}
                    </button>
                  )}
                  <button
                    className="btn primary"
                    disabled={invalid || !draft || caps.reading || caps.offered || !!revocation}
                    onClick={() => {
                      send({ kind: 'offer', text: draft })
                      setStatus(undefined)
                    }}
                  >
                    <Send />
                    {t('Share text', 'Text freigeben')}
                  </button>
                </div>
              </>
            )}
          </div>
        </Modal>
      )}
    </>
  )
})
