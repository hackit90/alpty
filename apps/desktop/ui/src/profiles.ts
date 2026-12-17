import { t } from './i18n.ts'
import type { Connection, SessionKind, SessionProfile, Protocol } from './api'

export const local: SessionProfile = {
  id: 'local',
  get name() {
    return t('Local terminal', 'Lokales Terminal')
  },
  tags: [],
  icon_nr: 0,
  session: { type: 'local_shell' },
}
export function tabTitle(tab: Connection) {
  return tab.title || (tab.ordinal ? tab.profile.name + ' ' + tab.ordinal : tab.profile.name)
}

export const ports: Partial<Record<Protocol, number>> = {
  ssh: 22,
  sftp: 22,
  x11: 22,
  rdp: 3389,
  vnc: 5900,
  telnet: 23,
}
export const names: Record<Protocol, string> = {
  ssh: 'SSH',
  sftp: 'SFTP',
  rdp: 'RDP',
  vnc: 'VNC',
  get serial() {
    return t('Serial', 'Seriell')
  },
  telnet: 'Telnet',
  mosh: 'Mosh',
  x11: 'X11',
  get local_shell() {
    return t('Local', 'Lokal')
  },
}
export function profile(type: Protocol, host = '', username = '', port = ports[type] || 22): SessionProfile {
  let session: SessionKind
  switch (type) {
    case 'serial':
      session = {
        type,
        port: '',
        baud_rate: 115200,
        data_bits: 8,
        stop_bits: '1',
        parity: 'none',
        flow_control: 'none',
      }
      break
    case 'local_shell':
      session = { type }
      break
    case 'ssh':
      session = { type, host, username, port, auth_kind: 'password' }
      break
    case 'sftp':
    case 'rdp':
    case 'x11':
      session = { type, host, username, port }
      break
    case 'mosh':
      session = { type, host, username }
      break
    default:
      session = { type, host, port }
  }
  return { id: crypto.randomUUID(), name: host, icon_nr: 0, tags: [], session }
}
export function quickProfile(type: Protocol, text: string) {
  const value = text.trim().replace(/^ssh\s+/i, '')
  const match = value.match(/^(?:([^@:\/\s]+)@)?(\[[0-9a-f:.]+\]|[a-z0-9_.-]+)(?::(\d{1,5}))?$/i)
  if (!match || match[2].startsWith('-'))
    throw Error(
      t(
        'Enter a host or user@host:port. Put IPv6 addresses in square brackets.',
        'Bitte Host oder benutzer@host:port eingeben. IPv6-Adressen in eckige Klammern setzen.',
      ),
    )
  const [, username, host, port] = match
  if (host.startsWith('[')) {
    try {
      new URL('http://' + host)
    } catch {
      throw Error(t('Invalid IPv6 address.', 'Ungültige IPv6-Adresse.'))
    }
  }
  if (port && (+port < 1 || +port > 65535))
    throw Error(t('Port must be between 1 and 65535.', 'Der Port muss zwischen 1 und 65535 liegen.'))
  if (username && ['vnc', 'telnet'].includes(type))
    throw Error(
      t('Use only a host and port for this connection.', 'Für diese Verbindung nur Host und Port eingeben.'),
    )
  return profile(type, host.replace(/^\[|\]$/g, ''), username, port ? Number(port) : ports[type])
}
export function address(p: SessionProfile) {
  const s = p.session
  if (s.type === 'serial') return s.port + ' · ' + s.baud_rate + ' Baud'
  if (s.type === 'local_shell') return 'localhost'
  return (
    ('username' in s && s.username ? s.username + '@' : '') +
    (s.host.includes(':') ? '[' + s.host + ']' : s.host) +
    ('port' in s && s.port !== ports[s.type] ? ':' + s.port : '')
  )
}
export function matches(p: SessionProfile, q: string) {
  const fields = [p.name, names[p.session.type], ...p.tags, p.folder, address(p)].join(' ').toLowerCase()
  return q
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .every((w) => fields.includes(w))
}

export function folderTree(profiles: SessionProfile[]) {
  type Folder = { folders: Map<string, Folder>; items: SessionProfile[] }
  const create = (): Folder => ({ folders: new Map(), items: [] })
  const all = create()
  for (const p of profiles) {
    let current = all
    for (const part of (p.folder || '').split(/[\\/]/).filter(Boolean)) {
      if (!current.folders.has(part)) current.folders.set(part, create())
      current = current.folders.get(part)!
    }
    current.items.push(p)
  }
  return all
}

// OSC 7 is advisory. It never changes the server or starts an SFTP operation.
export function remoteDirectory(value: string) {
  if (!value.startsWith('file://') || value.length > 8192) return
  try {
    const url = new URL(value)
    const path = decodeURIComponent(url.pathname)
    if (path.startsWith('/') && !/[\x00-\x1f\x7f]/.test(path) && !url.search && !url.hash) return path
  } catch {
    /* Invalid or incomplete OSC 7 data. */
  }
}
