/**
 * This module runs exclusively in an opaque-origin sandbox. The window
 * manager, focus handling and canvas live here, outside the app document.
 * Vite bundles this entry as a standalone script with no Tauri imports.
 */
import type { X11Connection } from 'x11.wasm'
// The public wrapper fetches WASM from the caller's origin. The sandbox
// cannot fetch app assets so instantiate from the parent's transferred bytes.
// @ts-expect-error Emscripten's native module has no declaration file.
import instantiate from '../../node_modules/x11.wasm/x11-server.mjs'
import type { XEvent } from './XServer'

type Client = { wire: X11Connection; writing: boolean }
type FrameCommand = XEvent | { type: 'written'; id: string } | { type: 'theme'; colors: [string, string][] }

async function start(port: MessagePort, bytes: ArrayBuffer) {
  const module = await WebAssembly.compile(bytes)
  const native: { openX11Connection: (wake: () => void) => X11Connection } = await instantiate({
    x11WasmRoot: document.getElementById('display'),
    x11WasmWindowManager: true,
    x11WasmBrowserWheelEvents: true,
    instantiateWasm(imports: WebAssembly.Imports, ready: (instance: WebAssembly.Instance) => void) {
      ready(new WebAssembly.Instance(module, imports))
    },
  })
  const clients = new Map<string, Client>()
  function close(id: string, notify = true) {
    const client = clients.get(id)
    clients.delete(id)
    client?.wire.close()
    if (notify) port.postMessage({ id, type: 'close' })
  }
  const buffer = new Uint8Array(32768)
  function drain(id: string) {
    const client = clients.get(id)
    if (!client || client.writing) return
    try {
      const count = client.wire.readInto(buffer)
      if (count) {
        client.writing = true
        port.postMessage({ id, type: 'data', data: btoa(String.fromCharCode(...buffer.subarray(0, count))) })
      } else if (client.wire.closed) close(id)
    } catch {
      close(id)
    }
  }
  port.onmessage = ({ data }: MessageEvent<FrameCommand>) => {
    if (data.type === 'theme') {
      for (const [name, color] of data.colors) document.documentElement.style.setProperty(name, color)
      return
    }
    const { id } = data
    try {
      let client = clients.get(id)
      if (data.type === 'close') return close(id, false)
      if (data.type === 'written') {
        if (client) client.writing = false
      } else {
        if (!client) {
          client = { wire: native.openX11Connection(() => drain(id)), writing: false }
          clients.set(id, client)
        }
        const bytes = Uint8Array.from(atob(data.data), (char) => char.charCodeAt(0))
        if (!client.wire.write(bytes)) return close(id)
        port.postMessage({ id, type: 'ack' })
      }
      drain(id)
    } catch {
      close(id)
    }
  }
  port.postMessage({ type: 'ready' })
}

window.addEventListener(
  'message',
  (event) => {
    if (event.source !== parent || !event.ports[0] || !(event.data instanceof ArrayBuffer)) return
    const port = event.ports[0]
    start(port, event.data).catch(() => port.postMessage({ type: 'error' }))
  },
  { once: true },
)
