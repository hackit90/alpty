import { tinykeys, type KeybindingsMap } from 'tinykeys'
import { mac } from './common'
import { t } from './i18n'

type Group = 'app' | 'workspace' | 'terminal'
type Binding = {
  group: Group
  key: string
  label: () => string
  display?: string
  shifted?: boolean
  control?: boolean
  repeat?: boolean
}
function shortcut(group: Group, key: string, en: string, de: string, opts: Partial<Binding> = {}): Binding {
  return { group, key, label: () => t(en, de), ...opts }
}

export const shortcuts = {
  palette: shortcut('app', 'K', 'Sessions and commands', 'Sitzungen und Befehle'),
  quick: shortcut('app', 'L', 'Quick connect', 'Schnellverbindung'),
  create: shortcut('app', 'N', 'New session', 'Neue Sitzung'),
  ssh: shortcut('app', 'J', 'New SSH session', 'Neue SSH-Sitzung', { shifted: true }),
  local: shortcut('app', 'T', 'Local terminal', 'Lokales Terminal'),
  macros: shortcut('app', 'Y', 'Macros', 'Makros', { shifted: true }),
  recordMacro: shortcut('terminal', 'G', 'Record macro', 'Makro aufnehmen', { shifted: true }),
  sidebar: shortcut('app', 'B', 'Toggle sidebar', 'Seitenleiste umschalten'),
  settings: shortcut('app', 'Comma', 'Settings', 'Einstellungen', { display: ',' }),
  help: shortcut('app', 'H', 'Keyboard shortcuts', 'Tastenkürzel', { shifted: true }),
  lock: shortcut('app', 'X', 'Lock vault', 'Tresor sperren', { shifted: true }),
  next: shortcut('workspace', 'Tab', 'Next tab', 'Nächster Tab', { control: true }),
  previous: shortcut('workspace', 'Tab', 'Previous tab', 'Vorheriger Tab', { control: true, shifted: true }),
  tab: shortcut('workspace', 'Digit', 'Switch to tab', 'Zum Tab wechseln', { display: '1–9' }),
  rename: shortcut('workspace', 'R', 'Rename active tab', 'Aktiven Tab umbenennen', { shifted: true }),
  close: shortcut('workspace', 'W', 'Close active tab', 'Aktiven Tab schließen'),
  duplicate: shortcut('workspace', 'U', 'Duplicate active tab', 'Aktiven Tab duplizieren', { shifted: true }),
  duplicateSplit: shortcut('workspace', 'P', 'Duplicate in split view', 'In geteilter Ansicht duplizieren', {
    shifted: true,
  }),
  restart: shortcut('workspace', 'Enter', 'Restart session', 'Sitzung neu starten', { shifted: true }),
  split: shortcut('workspace', 'D', 'Split with a local terminal', 'Mit lokalem Terminal teilen'),
  arrange: shortcut('workspace', 'S', 'Arrange split view', 'Geteilte Ansicht anordnen', { shifted: true }),
  find: shortcut('terminal', 'F', 'Find in terminal', 'Im Terminal suchen'),
  files: shortcut('terminal', 'E', 'Toggle SFTP browser', 'SFTP-Browser umschalten', { shifted: true }),
  snippets: shortcut('terminal', 'O', 'Insert snippet', 'Snippet einfügen', { shifted: true }),
  broadcast: shortcut('terminal', 'M', 'Send to multiple terminals', 'An mehrere Terminals senden', {
    shifted: true,
  }),
  larger: shortcut('terminal', 'Equal', 'Increase font size', 'Schrift vergrößern', {
    display: '+',
    repeat: true,
  }),
  smaller: shortcut('terminal', 'Minus', 'Decrease font size', 'Schrift verkleinern', {
    display: '−',
    repeat: true,
  }),
  reset: shortcut('terminal', 'Digit0', 'Reset font size', 'Schriftgröße zurücksetzen', { display: '0' }),
}
export type Command = keyof typeof shortcuts
export const commands = Object.keys(shortcuts) as Command[]
type Actions = Partial<Record<Command, (tabNumber?: number) => void>>

export function keyLabel(id: Command, inShell = false) {
  const b = shortcuts[id]
  const control = b.control || !mac
  const shift = b.shifted || (!mac && inShell && !b.control)
  return (
    (mac ? (control ? '⌃' : '⌘') + (shift ? '⇧' : '') : 'Ctrl+' + (shift ? 'Shift+' : '')) +
    (b.display || b.key)
  )
}

const linuxTabKeys = navigator.platform.toLowerCase().startsWith('linux')
  ? ([
      ['next', 'ArrowRight'],
      ['previous', 'ArrowLeft'],
    ] as const)
  : []

export function shortcutLabels(id: Command, inShell: boolean) {
  const labels = [keyLabel(id, inShell)]
  for (const [command, arrow] of linuxTabKeys) {
    if (command === id) labels.push('Ctrl+Shift+' + (arrow === 'ArrowRight' ? '→' : '←'))
  }
  return labels
}

// All dispatch goes through one capture listener. In a shell on Windows and Linux the
// unshifted Control chords belong to the PTY. RDP/VNC and X11 own their keys.
export function listen(actions: Actions) {
  const bindings: KeybindingsMap = {}
  for (const id of commands) {
    const b = shortcuts[id]
    const keys =
      id === 'tab'
        ? Array.from({ length: 9 }, (_, i) => 'Digit' + (i + 1))
        : id === 'larger'
          ? ['Equal', '+', 'NumpadAdd']
          : id === 'smaller'
            ? ['Minus', '-', 'NumpadSubtract']
            : [b.key]
    const modifier = b.control ? 'Control' : mac ? 'Meta' : 'Control'
    const shifts = b.shifted ? [true] : (!mac && !b.control) || id === 'larger' ? [false, true] : [false]
    for (const shift of shifts)
      for (const [i, key] of keys.entries()) {
        const chord = modifier + (shift ? '+Shift' : '') + '+' + key
        bindings[chord] = (e) => {
          const target = e.target instanceof Element ? e.target : null
          if (!mac && !b.control && !shift && target?.closest('.xterm')) return
          if (id !== 'lock' && !b.control && target?.closest('.find') && id !== 'find') return
          if (
            !b.control &&
            target?.closest('#quick') &&
            !['palette', 'quick', 'local', 'create', 'help', 'ssh', 'lock'].includes(id)
          )
            return
          const run = actions[id]
          // A tab can reconnect between keystrokes. Never let a now-disabled
          // restart (Enter) or duplicate shortcut become input on that shell.
          if (!run && !(target?.closest('.xterm') && ['restart', 'duplicate', 'duplicateSplit'].includes(id)))
            return
          e.preventDefault()
          e.stopPropagation()
          if (!e.repeat || b.repeat) run?.(id === 'tab' ? i + 1 : undefined)
        }
      }
  }
  // Keep word selection in Quick connect, terminal search and other editors.
  for (const [id, arrow] of linuxTabKeys) {
    bindings['Control+Shift+' + arrow] = (e) => {
      const target = e.target instanceof Element ? e.target : null
      if (target?.closest('input,textarea:not(.xterm-helper-textarea),select')) return
      // With only one tab, keep this shortcut from becoming an escape sequence.
      if (!actions[id] && !target?.closest('.xterm')) return
      e.preventDefault()
      e.stopPropagation()
      if (!e.repeat) actions[id]?.()
    }
  }
  return tinykeys(window, bindings, {
    capture: true,
    ignore(e) {
      if (
        e.defaultPrevented ||
        e.isComposing ||
        e.keyCode === 229 ||
        e.altKey ||
        e.getModifierState('AltGraph')
      )
        return true
      if (!e.ctrlKey && !e.metaKey) return true
      const target = e.target instanceof Element ? e.target : null
      if (
        actions.lock &&
        e.shiftKey &&
        (mac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey) &&
        (e.code === 'KeyX' || e.key.toLowerCase() === 'x') &&
        !target?.closest('.remote-screen')
      )
        return false
      if (
        document.querySelector('dialog[open]') ||
        target?.closest('.remote-screen,.connecting,[role=menu],[contenteditable=true]')
      )
        return true
      if (e.ctrlKey && e.key === 'Tab') return false
      return (
        !!target?.matches('textarea:not(.xterm-helper-textarea),input:not(#quick),select') &&
        !target.closest('.find')
      )
    },
  })
}
