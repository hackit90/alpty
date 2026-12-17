import { invoke, binary, type BinaryResponse } from './api'

// noVNC's raw channel interface. The peer is a native TCP connection.
// Reads are serialized by the consumer, writes copy noVNC's reusable buffer.
export class VncChannel {
  binaryType = 'arraybuffer'
  protocol = ''
  readyState: number = WebSocket.CONNECTING
  onopen = () => {}
  onclose = (_event: CloseEvent) => {}
  onerror = () => {}
  onmessage = (_event: { data: ArrayBuffer }) => {}
  private queued = 0
  private pending = Promise.resolve()
  constructor(
    private id: string,
    private fail: (e: unknown) => void,
  ) {}
  private release() {
    void invoke('vnc_close', { id: this.id }).catch(() => {})
  }
  close() {
    if (this.readyState === WebSocket.CLOSED) return
    this.readyState = WebSocket.CLOSED
    this.release()
    queueMicrotask(() => this.onclose(new CloseEvent('close', { code: 1000, wasClean: true })))
  }
  async open(host: string, port: number, tunnelId?: string, allowDirect = false) {
    try {
      const id = this.id
      const data = binary(await invoke<BinaryResponse>('vnc_open', { id, host, port, tunnelId, allowDirect }))
      if (this.readyState === WebSocket.CLOSED) {
        this.release()
        return
      }
      this.readyState = WebSocket.OPEN
      this.onopen()
      this.onmessage({ data })
      while (this.readyState === WebSocket.OPEN) {
        const packet = binary(await invoke<BinaryResponse>('vnc_read', { id }))
        if (this.readyState !== WebSocket.OPEN) return
        if (!packet.byteLength) {
          this.close()
          return
        }
        this.onmessage({ data: packet })
      }
    } catch (e) {
      if (this.readyState !== WebSocket.CLOSED) this.fail(e)
    }
  }
  send(bytes: Uint8Array) {
    if (this.readyState !== WebSocket.OPEN) return
    if (this.queued + bytes.byteLength > 1024 * 1024) {
      this.fail(Error('VNC input queue full'))
      return
    }
    this.queued += bytes.byteLength
    const copy = bytes.slice()
    this.pending = this.pending
      .then(async () => {
        for (let i = 0; i < copy.length && this.readyState === WebSocket.OPEN; i += 65536)
          await invoke('vnc_write', { id: this.id, data: Array.from(copy.subarray(i, i + 65536)) })
      })
      .catch(this.fail)
      .finally(() => {
        this.queued -= copy.length
      })
  }
}

// noVNC handles window blur. Switching Alpine Ty panes only blurs its canvas.
// Send matching releases before focus or control moves to another session.
export function releaseOnBlur(canvas: HTMLCanvasElement, signal: AbortSignal) {
  const pressed = new Map<string, string>()
  canvas.addEventListener('keydown', (e) => pressed.set(e.code, e.key), { capture: true, signal })
  canvas.addEventListener('keyup', (e) => pressed.delete(e.code), { capture: true, signal })
  canvas.addEventListener(
    'blur',
    () => {
      for (const [code, key] of pressed)
        canvas.dispatchEvent(new KeyboardEvent('keyup', { code, key, cancelable: true }))
      pressed.clear()
    },
    { signal },
  )
}
