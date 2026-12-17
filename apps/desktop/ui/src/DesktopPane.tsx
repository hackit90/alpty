import { useEffect, useRef, useState } from 'react'
import { Channel } from '@tauri-apps/api/core'
import { Clipboard, Eye, Keyboard, Maximize, Minimize, RefreshCw, ShieldCheck, X } from 'lucide-react'
import type RFB from '@novnc/novnc'
import { invoke, binary, type BinaryResponse, type Connection } from './api'
import { Busy, IconBtn, Notice } from './common'
import { address, names } from './profiles'
import { bindInput, draw, type RdpEvent } from './rdp'
import { VncChannel, releaseOnBlur } from './vnc'
import { RdpTools, type ToolsHandle } from './RdpTools'
import { VncClipboard, receiveText, type ReceivedText } from './VncClipboard'
import { t } from './i18n'
import './desktop.css'

type Props = {
  tab: Connection
  active: boolean
  visible: boolean
  activate: () => void
  close: () => void
  retry: () => void
  update: (id?: string) => void
}
type Verification = { fingerprint: string; reason: string }
type Field = 'username' | 'password' | 'target'

export default function DesktopPane(props: Props) {
  const { tab, active, visible, activate, close, retry } = props
  const session = tab.profile.session
  const screen = useRef<HTMLDivElement>(null)
  const canvas = useRef<HTMLCanvasElement>(null)
  const [certificate, verify] = useState<Verification>()
  const [credentials, ask] = useState<Field[]>()
  const [retrying, reconnect] = useState<{ attempt: number; seconds: number }>()
  const [error, setError] = useState('')
  const [fit, scale] = useState(true)
  const [viewOnly, protect] = useState(false)
  const [size, setSize] = useState('')
  const tools = useRef<ToolsHandle>(null)
  const rfb = useRef<RFB>()
  const vnc = useRef<VncChannel>()
  const directVnc = useRef(!tab.credentials?.tunnelId).current
  const latest = useRef<ReceivedText>({})
  const [clipboard, showClipboard] = useState<ReceivedText>()
  const vncSecrets = useRef<Record<string, string>>({})
  function clearCredentials() {
    // noVNC retains this exact object for the lifetime of an RFB client.
    for (const field of Object.keys(vncSecrets.current)) delete vncSecrets.current[field]
  }
  const input = useRef<ReturnType<typeof bindInput>>()
  const accept = useRef<() => void>()
  const cancel = useRef<(reason?: string) => void>()
  const current = useRef(props)
  current.current = props
  const connected = tab.state === 'connected' && !retrying
  const focus = () => {
    if (!current.current.active || document.querySelector('dialog[open]')) return
    canvas.current?.focus()
    rfb.current?.focus()
  }

  useEffect(() => {
    if (session.type !== 'rdp' && session.type !== 'vnc') return
    const id = crypto.randomUUID()
    const { host, port } = session
    const surface = screen.current!
    let ended = false
    const listeners = new AbortController()
    let channel: VncChannel | undefined
    function dispose() {
      if (ended) return
      ended = true
      listeners.abort()
      clearCredentials()
      input.current?.dispose()
      rfb.current?.disconnect()
      rfb.current = undefined
      channel?.close()
      if (session.type === 'vnc') {
        vnc.current = undefined
        latest.current = {}
        showClipboard(undefined)
      }
      if (session.type === 'rdp') {
        tools.current?.reset()
        void invoke('rdp_close', { id }).catch(() => {})
        if (canvas.current) canvas.current.width = 0
      }
    }
    function fail(e: unknown) {
      if (ended) return
      dispose()
      verify(undefined)
      ask(undefined)
      reconnect(undefined)
      setError(String(e))
      current.current.update()
    }
    cancel.current = (reason) => fail(reason || t('Connection cancelled.', 'Verbindung abgebrochen.'))
    function ready() {
      clearCredentials()
      verify(undefined)
      ask(undefined)
      current.current.update(id)
    }
    if (session.type === 'rdp') {
      const target = canvas.current!
      input.current = bindInput(target, id, fail)
      const onEvent = new Channel<RdpEvent>((event) => {
        if (ended) return
        if (event.type === 'certificate') {
          verify(event)
          accept.current = () => {
            verify(undefined)
            void invoke('rdp_trust', { id, fingerprint: event.fingerprint }).catch(fail)
          }
        } else if (event.type === 'tools' || event.type === 'clipboard') {
          tools.current?.receive(event)
        } else if (event.type === 'reconnecting') {
          tools.current?.reset()
          input.current?.pause()
          reconnect(event)
        } else if (event.type === 'ready') {
          reconnect(undefined)
          tools.current?.resized()
          target.width = event.width
          target.height = event.height
          setSize(event.width + ' × ' + event.height)
          ready()
        } else fail(event.message)
      })
      const onFrame = new Channel<BinaryResponse>((buffer) => {
        if (ended) return
        try {
          draw(target, binary(buffer))
        } catch (e) {
          fail(e)
        } finally {
          void invoke('rdp_ack', { id }).catch(fail)
        }
      })
      void invoke('rdp_open', {
        id,
        host,
        port,
        autoReconnect: !!tab.profile.reconnect,
        keyboardLayout: tab.credentials?.rdpLayout ?? 0,
        username: session.username ?? '',
        password: tab.credentials?.password,
        vaultId: tab.credentials?.vaultId,
        width: surface.clientWidth,
        height: surface.clientHeight,
        onEvent,
        onFrame,
      })
        .then(() => {
          if (ended) return invoke('rdp_close', { id })
        })
        .catch(fail)
      if (tab.credentials) delete tab.credentials.password
    } else {
      void import('@novnc/novnc')
        .then(({ default: RFB }) => {
          if (ended) return
          channel = vnc.current = new VncChannel(id, fail)
          const client = (rfb.current = new RFB(surface, channel))
          client.scaleViewport = true
          client.addEventListener('clipboard', (event) => {
            if (!ended && !client.viewOnly) latest.current = receiveText((event as CustomEvent).detail?.text)
          })
          client.addEventListener('connect', () => {
            if (ended) return
            const canvas = surface.querySelector('canvas')
            if (canvas) releaseOnBlur(canvas, listeners.signal)
            ready()
          })
          client.addEventListener('disconnect', () =>
            fail(t('VNC disconnected.', 'VNC-Verbindung getrennt.')),
          )
          client.addEventListener('securityfailure', () =>
            fail(t('VNC authentication failed.', 'VNC-Anmeldung fehlgeschlagen.')),
          )
          client.addEventListener('credentialsrequired', (event) => {
            const types: Field[] = (event as CustomEvent).detail.types
            if (types.length && types.every((k) => ['target', 'username', 'password'].includes(k))) ask(types)
            else fail(t('Unsupported VNC authentication.', 'VNC-Anmeldung nicht unterstützt.'))
          })
          client.addEventListener('serververification', (event) => {
            const { type, publickey } = (event as CustomEvent).detail
            if (type !== 'RSA' || !(publickey instanceof Uint8Array)) {
              fail(t('Unsupported VNC server key.', 'VNC-Serverschlüssel nicht unterstützt.'))
              return
            }
            void crypto.subtle
              .digest('SHA-256', new Uint8Array(publickey))
              .then((bytes) => {
                if (ended) return
                const fingerprint = Array.from(new Uint8Array(bytes), (b) =>
                  b.toString(16).padStart(2, '0'),
                ).join(':')
                verify({ fingerprint, reason: 'VNC · RSA · SHA-256' })
                accept.current = () => {
                  verify(undefined)
                  client.approveServer()
                }
              })
              .catch(fail)
          })
          return channel.open(host, port, tab.credentials?.tunnelId, tab.credentials?.allowDirect)
        })
        .catch(fail)
    }
    return dispose
  }, [])
  useEffect(() => {
    if (session.type !== 'vnc' || certificate || credentials || tab.state !== 'opening') return
    const timer = setTimeout(
      () => cancel.current?.(t('VNC handshake timed out.', 'Zeitüberschreitung bei der VNC-Anmeldung.')),
      30000,
    )
    return () => clearTimeout(timer)
  }, [session.type, tab.state, certificate, credentials])
  useEffect(() => {
    input.current?.setEnabled(connected && active && !viewOnly)
    if (rfb.current) {
      if (viewOnly) latest.current = {}
      if (viewOnly || !active) screen.current?.querySelector('canvas')?.blur()
      rfb.current.viewOnly = viewOnly
      rfb.current.scaleViewport = fit
    }
    if (active && connected) focus()
    else if (!active) screen.current?.querySelector('canvas')?.blur()
  }, [active, connected, fit, viewOnly])
  const labels = {
    password: t('Password', 'Passwort'),
    username: t('Username', 'Benutzername'),
    target: t('Target', 'Ziel'),
  }
  return (
    <section
      className={'pane ' + (active ? 'focused' : '')}
      onMouseDown={activate}
      onFocus={activate}
      hidden={!visible}
    >
      <div className="panehead">
        <i className={'dot ' + (retrying ? 'opening' : tab.state)} />
        <span className="truncate">{address(tab.profile)}</span>
        <small>{names[session.type]}</small>
        <div className="grow" />
        {session.type === 'rdp' && (
          <RdpTools
            ref={tools}
            id={connected ? tab.backendId : undefined}
            host={address(tab.profile)}
            active={active}
            viewOnly={viewOnly}
            size={size}
            paneSize={() => [screen.current?.clientWidth || 800, screen.current?.clientHeight || 600]}
            shortcut={(combo) => input.current?.shortcut(combo)}
            focus={focus}
          />
        )}
        {connected && (
          <>
            {size && <small>{size}</small>}
            {session.type === 'vnc' && (
              <IconBtn
                title={t('VNC clipboard', 'VNC-Zwischenablage')}
                disabled={viewOnly}
                onClick={() => showClipboard(latest.current)}
              >
                <Clipboard />
              </IconBtn>
            )}
            <IconBtn
              title={t('View only', 'Nur ansehen')}
              aria-pressed={viewOnly}
              className={viewOnly ? 'lit' : ''}
              onClick={() => protect(!viewOnly)}
            >
              <Eye />
            </IconBtn>
            <IconBtn
              title={fit ? t('Actual size', 'Originalgröße') : t('Fit to pane', 'An Fenster anpassen')}
              onClick={() => scale(!fit)}
            >
              {fit ? <Maximize /> : <Minimize />}
            </IconBtn>
            <IconBtn
              title={t('Send Ctrl+Alt+Delete', 'Strg+Alt+Entf senden')}
              disabled={viewOnly}
              onClick={() => {
                input.current?.shortcut('Ctrl+Alt+Delete')
                rfb.current?.sendCtrlAltDel()
                focus()
              }}
            >
              <Keyboard />
            </IconBtn>
          </>
        )}
        <IconBtn title={t('Close session', 'Sitzung schließen')} onClick={close}>
          <X />
        </IconBtn>
      </div>
      {session.type === 'vnc' && connected && !viewOnly && clipboard && vnc.current && (
        <VncClipboard
          channel={vnc.current}
          direct={directVnc}
          target={address(tab.profile)}
          received={clipboard}
          close={() => {
            showClipboard(undefined)
            requestAnimationFrame(() => rfb.current?.focus())
          }}
        />
      )}
      <div className="panebody">
        <div className={'remote-screen ' + (fit ? 'fit' : '')} ref={screen}>
          {session.type === 'rdp' && <canvas aria-label="RDP" ref={canvas} tabIndex={0} />}
        </div>
        {!connected && !error && (
          <div className="connecting">
            {retrying ? (
              <div className="trust stack" role="status">
                <h2>{t('Connection lost', 'Verbindung unterbrochen')}</h2>
                <p>
                  {t('Retry', 'Versuch')} {retrying.attempt}/3 · {retrying.seconds} s
                </p>
                <button className="btn" onClick={() => cancel.current?.()}>
                  {t('Cancel', 'Abbrechen')}
                </button>
              </div>
            ) : certificate ? (
              <div className="trust stack">
                <ShieldCheck />
                <h2>{t('Verify server identity', 'Serveridentität prüfen')}</h2>
                <strong>{address(tab.profile)}</strong>
                <p>{certificate.reason}</p>
                <code>{certificate.fingerprint}</code>
                <p>
                  {t(
                    'Compare this SHA-256 fingerprint with the server administrator before continuing.',
                    'Vergleiche den SHA-256-Fingerabdruck vor dem Verbinden mit der Angabe des Administrators.',
                  )}
                </p>
                <div className="actions">
                  <button className="btn" onClick={() => cancel.current?.()}>
                    {t('Cancel', 'Abbrechen')}
                  </button>
                  <button className="btn primary" onClick={() => accept.current?.()}>
                    {t('Trust once', 'Einmal vertrauen')}
                  </button>
                </div>
              </div>
            ) : credentials ? (
              <form
                className="trust stack"
                autoComplete="off"
                onSubmit={(e) => {
                  e.preventDefault()
                  const data = new FormData(e.currentTarget)
                  const values: Record<string, string> = {}
                  for (const field of credentials) values[field] = String(data.get(field) ?? '')
                  e.currentTarget.reset()
                  ask(undefined)
                  clearCredentials()
                  vncSecrets.current = values
                  rfb.current?.sendCredentials(values)
                }}
              >
                <h2>{t('VNC sign-in', 'VNC-Anmeldung')}</h2>
                <strong>{address(tab.profile)}</strong>
                <p>
                  {t(
                    'Only enter credentials on a trusted connection.',
                    'Zugangsdaten nur bei einer vertrauenswürdigen Verbindung eingeben.',
                  )}
                </p>
                {credentials.map((key, i) => (
                  <label key={key}>
                    {labels[key]}
                    <input
                      name={key}
                      type={key === 'password' ? 'password' : 'text'}
                      autoFocus={active && i === 0}
                      autoComplete="off"
                      required
                    />
                  </label>
                ))}
                <div className="actions">
                  <button type="button" className="btn" onClick={() => cancel.current?.()}>
                    {t('Cancel', 'Abbrechen')}
                  </button>
                  <button className="btn primary">{t('Connect', 'Verbinden')}</button>
                </div>
              </form>
            ) : (
              <>
                <Busy />
                {t('Connecting…', 'Verbindung wird aufgebaut …')}
              </>
            )}
          </div>
        )}
      </div>
      {error && (
        <div className="errline">
          <Notice>{error}</Notice>
          <button className="btn" onClick={retry}>
            <RefreshCw />
            {t('Reconnect', 'Erneut verbinden')}
          </button>
        </div>
      )}
    </section>
  )
}
