import type { ToolEvent } from './RdpTools'
import { invoke } from './api'

export type RdpEvent =
  | ToolEvent
  | { type: 'certificate'; fingerprint: string; reason: string }
  | { type: 'reconnecting'; attempt: number; seconds: number }
  | { type: 'ready'; width: number; height: number }
  | { type: 'closed'; message: string; retryable: boolean }

type Input =
  | { type: 'move'; x: number; y: number }
  | { type: 'button'; button: number; down: boolean }
  | { type: 'wheel'; delta: number; horizontal: boolean }
  | { type: 'key'; scancode: number; down: boolean }
  | { type: 'text'; text: string }
  | { type: 'release' }

// Set 1 scancodes, indexed by physical key. Layout translation belongs to Windows.
const codes: Record<string, number> = {}
function keys(first: number, list: string) {
  list.split(' ').forEach((name, i) => {
    codes[name] = first + i
  })
}
keys(
  1,
  'Escape Digit1 Digit2 Digit3 Digit4 Digit5 Digit6 Digit7 Digit8 Digit9 Digit0 Minus Equal Backspace Tab',
)
keys(0x10, 'KeyQ KeyW KeyE KeyR KeyT KeyY KeyU KeyI KeyO KeyP BracketLeft BracketRight Enter ControlLeft')
keys(0x1e, 'KeyA KeyS KeyD KeyF KeyG KeyH KeyJ KeyK KeyL Semicolon Quote Backquote ShiftLeft Backslash')
keys(
  0x2c,
  'KeyZ KeyX KeyC KeyV KeyB KeyN KeyM Comma Period Slash ShiftRight NumpadMultiply AltLeft Space CapsLock',
)
keys(
  0x3b,
  'F1 F2 F3 F4 F5 F6 F7 F8 F9 F10 NumLock ScrollLock Numpad7 Numpad8 Numpad9 NumpadSubtract Numpad4 Numpad5 Numpad6 NumpadAdd Numpad1 Numpad2 Numpad3 Numpad0 NumpadDecimal',
)
keys(0x56, 'IntlBackslash F11 F12')
keys(0xe01c, 'NumpadEnter ControlRight')
keys(0xe035, 'NumpadDivide')
keys(0xe037, 'PrintScreen AltRight')
keys(0xe047, 'Home ArrowUp PageUp')
keys(0xe04b, 'ArrowLeft')
keys(0xe04d, 'ArrowRight')
keys(0xe04f, 'End ArrowDown PageDown Insert Delete')
keys(0xe05b, 'MetaLeft MetaRight ContextMenu')

const shortcuts = {
  'Ctrl+Alt+Delete': [29, 56, 0xe053],
  'Ctrl+Shift+Esc': [29, 42, 1],
  'Alt+Tab': [56, 15],
  'Alt+F4': [56, 62],
  'Win+E': [0xe05b, 18],
  'Win+D': [0xe05b, 32],
  'Win+Tab': [0xe05b, 15],
  'Win+R': [0xe05b, 19],
}
export type RdpShortcut = keyof typeof shortcuts

export function draw(canvas: HTMLCanvasElement, buffer: ArrayBuffer) {
  const head = new DataView(buffer)
  const [x, y, w, h] = [0, 2, 4, 6].map((i) => head.getUint16(i, true))
  if (!w || !h || x + w > canvas.width || y + h > canvas.height || buffer.byteLength !== 8 + w * h * 4)
    throw Error('Invalid RDP frame')
  canvas.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(buffer, 8), w, h), x, y)
}
export function bindInput(canvas: HTMLCanvasElement, id: string, fail: (e: unknown) => void) {
  const abort = new AbortController()
  const signal = abort.signal
  let enabled = false
  let pending: Input[] = []
  let sending = false
  async function flush() {
    if (sending || !pending.length || signal.aborted) return
    sending = true
    try {
      await invoke('rdp_input', { id, events: pending.splice(0, 64) })
    } catch (e) {
      if (!signal.aborted) fail(e)
    } finally {
      sending = false
      void flush()
    }
  }
  function send(...events: Input[]) {
    if (!enabled || signal.aborted) return
    if (pending.length > 512) {
      fail(Error('RDP input queue full'))
      return
    }
    if (events[0].type === 'move' && pending[pending.length - 1]?.type === 'move') pending.pop()
    pending.push(...events)
    void flush()
  }
  const key = (scancode: number, down: boolean): Input => ({ type: 'key', scancode, down })
  function keyboard(e: KeyboardEvent) {
    if (!enabled) return
    const code = codes[e.code]
    e.preventDefault()
    // macOS may omit keyup while Command is held.
    if (
      code &&
      navigator.platform.includes('Mac') &&
      e.metaKey &&
      !/^(Meta|Shift|Alt|Control)/.test(e.code)
    ) {
      if (e.type === 'keydown') send(key(code, true), key(code, false))
    } else if (code) send(key(code, e.type === 'keydown'))
    else if (e.type === 'keydown' && Array.from(e.key).length === 1) send({ type: 'text', text: e.key })
  }
  function position(e: MouseEvent): Input {
    const r = canvas.getBoundingClientRect()
    const coord = (v: number, n: number) => Math.max(0, Math.min(n - 1, Math.floor(v * n)))
    return {
      type: 'move',
      x: coord((e.clientX - r.left) / r.width, canvas.width),
      y: coord((e.clientY - r.top) / r.height, canvas.height),
    }
  }
  let held = 0
  function pointer(e: PointerEvent) {
    if (!enabled) return
    e.preventDefault()
    if (e.type === 'pointerdown') {
      canvas.focus()
      canvas.setPointerCapture(e.pointerId)
    }
    // Additional pressed buttons and partial releases arrive as pointermove.
    const changes: Input[] = [position(e)]
    for (const [button, bit] of [1, 4, 2, 8, 16].entries()) {
      if ((held ^ e.buttons) & bit) changes.push({ type: 'button', button, down: !!(e.buttons & bit) })
    }
    held = e.buttons
    send(...changes)
  }
  function release() {
    held = 0
    send({ type: 'release' })
  }
  canvas.addEventListener('pointerdown', pointer, { signal })
  canvas.addEventListener('pointerup', pointer, { signal })
  canvas.addEventListener('pointermove', pointer, { signal })
  canvas.addEventListener('pointercancel', release, { signal })
  canvas.addEventListener('contextmenu', (e) => e.preventDefault(), { signal })
  canvas.addEventListener(
    'wheel',
    (e) => {
      if (!enabled) return
      e.preventDefault()
      const horizontal = Math.abs(e.deltaX) > Math.abs(e.deltaY)
      send(position(e), {
        type: 'wheel',
        delta: 120 * Math.sign(horizontal ? e.deltaX : -e.deltaY),
        horizontal,
      })
    },
    { passive: false, signal },
  )
  canvas.addEventListener('keydown', keyboard, { signal })
  canvas.addEventListener('keyup', keyboard, { signal })
  canvas.addEventListener('blur', release, { signal })
  return {
    pause() {
      held = 0
      enabled = false
      pending = []
    },
    setEnabled(value: boolean) {
      if (!value) release()
      enabled = value
    },
    dispose() {
      abort.abort()
      pending = []
    },
    shortcut(name: RdpShortcut) {
      const chord = shortcuts[name]
      send(
        { type: 'release' },
        ...chord.map((k) => key(k, true)),
        ...[...chord].reverse().map((k) => key(k, false)),
      )
    },
  }
}
