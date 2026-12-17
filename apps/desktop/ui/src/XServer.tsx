/// <reference types="vite/client" />
import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react'
import { Maximize2, Minimize2, PanelsTopLeft, RefreshCw } from 'lucide-react'
import { invoke } from './api'
import { IconBtn } from './common'
import { t } from './i18n'
import guest from './XServerGuest.ts?worker&url'
import wasm from '../../node_modules/x11.wasm/x11-server.wasm?url'
import './XServer.css'

export type XEvent = { type: 'data'; id: string; data: string } | { type: 'close'; id: string }
export type XServerHandle = { receive: (event: XEvent) => void }
type Reply = { type: 'ack' | 'close' } | { type: 'data'; data: string }
const send = (id: string, message: Reply) => invoke<void>('x11_send', { id, message })

// A bundled classic script works without CORS from an opaque origin.
const html = `<!doctype html><html><head>
<meta http-equiv="Content-Security-Policy" content="connect-src 'none'; frame-src 'none'; form-action 'none'; object-src 'none'; base-uri 'none'">
<style>
html,body,#display{margin:0;width:100%;height:100%;overflow:hidden}
#display .x11-wasm-frame{box-shadow:0 0 0 1px var(--edge),0 3px 12px #0004}
#display .x11-wasm-titlebar,#display .x11-wasm-taskbar{background:var(--panel);color:var(--text);border-color:var(--edge)}
#display [data-x11-wasm-active="1"] .x11-wasm-titlebar{box-shadow:inset 0 2px var(--brand)}
#display .x11-wasm-task{color:var(--text);background:var(--bg)}
#display .x11-wasm-task[aria-pressed=true]{border-color:var(--brand)}
</style>
</head><body><div id="display"></div>
<script src="${import.meta.env.DEV ? '/x11-guest.js' : guest}"></script></body></html>`

const XServer = forwardRef<XServerHandle>((_, ref) => {
  const [expanded, expand] = useState(false)
  const [state, status] = useState<'loading' | 'ready' | 'error'>('loading')
  const [clients, count] = useState(0)
  const [version, restart] = useState(0)
  const frame = useRef<HTMLIFrameElement>(null)
  const inbound = useRef<(event: XEvent) => void>()
  useImperativeHandle(ref, () => ({ receive: (event) => inbound.current?.(event) }), [])

  useEffect(() => {
    const iframe = frame.current!
    const { port1, port2 } = new MessageChannel()
    const active = new Set<string>()
    let running = true
    const updateTheme = () => {
      const styles = getComputedStyle(iframe)
      const colors = ['--edge', '--panel', '--brand', '--text', '--bg'].map((key) => [
        key,
        styles.getPropertyValue(key),
      ])
      port1.postMessage({ type: 'theme', colors })
    }
    const observer = new MutationObserver(updateTheme)
    const app = iframe.closest('.app')
    if (app) observer.observe(app, { attributes: true, attributeFilter: ['style', 'class'] })
    const stop = () => {
      running = false
      observer.disconnect()
      port1.close()
      port2.close()
      for (const id of active) void send(id, { type: 'close' }).catch(() => {})
      active.clear()
    }
    const fail = () => {
      if (!running) return
      stop()
      count(0)
      status('error')
    }
    const timeout = window.setTimeout(fail, 12000)
    inbound.current = (event) => {
      if (!running) {
        if (event.type !== 'close') void send(event.id, { type: 'close' }).catch(() => {})
        return
      }
      if (event.type === 'close') active.delete(event.id)
      else active.add(event.id)
      count(active.size)
      port1.postMessage(event)
    }
    // Treat messages from the guest as untrusted. It can return only X11
    // wire bytes and acknowledgements for this tab's authenticated clients.
    port1.onmessage = async ({ data }) => {
      if (!running || !data) return
      const { id, type } = data
      if (type === 'error') return fail()
      if (type === 'ready') {
        window.clearTimeout(timeout)
        updateTheme()
        status('ready')
        return
      }
      if (!active.has(id)) return
      try {
        if (type === 'data' && typeof data.data === 'string' && data.data.length <= 43692) {
          await send(id, { type, data: data.data })
          if (running) port1.postMessage({ type: 'written', id })
        } else if (type === 'ack' || type === 'close') {
          await send(id, { type })
        }
      } catch {
        if (running && active.has(id)) port1.postMessage({ type: 'close', id })
      }
    }
    iframe.onload = async () => {
      try {
        const response = await fetch(wasm)
        if (!response.ok) return fail()
        const bytes = await response.arrayBuffer()
        if (running) iframe.contentWindow!.postMessage(bytes, '*', [port2, bytes])
      } catch {
        fail()
      }
    }
    iframe.srcdoc = html
    return () => {
      window.clearTimeout(timeout)
      iframe.onload = null
      stop()
    }
  }, [version])

  return (
    <section
      className={'xdisplay' + (expanded ? ' expanded' : '')}
      aria-label={t('X11 display', 'X11-Anzeige')}
    >
      <header>
        <PanelsTopLeft size={14} />
        <strong>X11</strong>
        <small role="status">
          {state === 'error'
            ? t('Unavailable', 'Nicht verfügbar')
            : state === 'loading'
              ? t('Starting…', 'Startet…')
              : clients
                ? t(`${clients} connected`, `${clients} verbunden`)
                : t('Ready', 'Bereit')}
        </small>
        <IconBtn
          title={
            expanded ? t('Show terminal', 'Terminal anzeigen') : t('Expand display', 'Anzeige vergrößern')
          }
          onClick={() => expand(!expanded)}
        >
          {expanded ? <Minimize2 /> : <Maximize2 />}
        </IconBtn>
      </header>
      <div className="xscreen">
        <iframe
          ref={frame}
          key={version}
          title={t('Remote X11 windows', 'Entfernte X11-Fenster')}
          sandbox="allow-scripts"
          allow="clipboard-read 'none'; clipboard-write 'none'; fullscreen 'none'"
        />
        {state === 'error' ? (
          <div className="xhint">
            <span>
              {t('Could not start the embedded X server.', 'Der integrierte X-Server konnte nicht starten.')}
            </span>
            <button
              onClick={() => {
                status('loading')
                restart(version + 1)
              }}
            >
              <RefreshCw size={14} />
              {t('Retry', 'Erneut versuchen')}
            </button>
          </div>
        ) : (
          !clients &&
          state === 'ready' && (
            <div className="xhint">
              <span>{t('Run an X11 app in the SSH terminal.', 'Starte eine X11-App im SSH-Terminal.')}</span>
              <code>xclock &amp;</code>
              <small>
                {t(
                  'Only run trusted apps. Windows in this tab share one display.',
                  'Starte nur vertrauenswürdige Apps. Alle Fenster in diesem Tab teilen sich eine Anzeige.',
                )}
              </small>
            </div>
          )
        )}
      </div>
    </section>
  )
})
export default XServer
