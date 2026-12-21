import { invoke as tauriInvoke, Channel, type InvokeArgs, type InvokeOptions } from '@tauri-apps/api/core'
import { nativeError } from './nativeErrors'

// Keep the original error while a disconnected tab is visible so that a
// language switch can update its notice without reconnecting.
class CommandError extends Error {
  constructor(original: string) {
    super(original)
  }
  override toString() {
    return String(nativeError(this.message))
  }
}

// Responses use ArrayBuffer on the custom protocol and JSON byte lists
// if the WebView falls back to postMessage.
export type BinaryResponse = ArrayBuffer | number[]
export function binary(value: BinaryResponse): ArrayBuffer {
  return value instanceof ArrayBuffer ? value : Uint8Array.from(value).buffer
}

export function invoke<T>(cmd: string, args?: InvokeArgs, options?: InvokeOptions): Promise<T> {
  // Localize app-owned failures only. Host replies and PTY data are never rewritten.
  return tauriInvoke<T>(cmd, args, options).catch((error) => {
    throw typeof error === 'string' ? new CommandError(error) : error
  })
}

// ─────────────────────────────────────────────────────────────────────────────
// Domain Types (must match Rust serde shapes)
// ─────────────────────────────────────────────────────────────────────────────

export type SessionKind =
  | { type: 'ssh'; host: string; port: number; username: string; auth_kind: string; vault_id?: string }
  | { type: 'sftp'; host: string; port: number; username: string; auth_kind?: string; vault_id?: string }
  | { type: 'rdp'; host: string; port: number; username?: string; vault_id?: string }
  | { type: 'vnc'; host: string; port: number }
  | {
      type: 'serial'
      port: string
      baud_rate: number
      data_bits: number
      stop_bits: string
      parity: string
      flow_control?: string
      eol?: 'cr' | 'lf' | 'crlf'
    }
  | { type: 'x11'; auth_kind?: string; vault_id?: string; host: string; username: string; port: number }
  | { type: 'local_shell' }
  | { type: 'telnet'; host: string; port: number }
  | { type: 'mosh'; host: string; username: string }

export type Gateway = {
  host: string
  port: number
  username: string
  auth_kind: 'agent' | 'password' | 'vault'
  vault_id?: string
}

export interface SessionProfile {
  gateway?: Gateway | Gateway[]
  reconnect?: boolean
  keepalive_secs?: number
  retry_secs?: number
  id: string
  name: string
  folder?: string
  icon_nr: number
  tags: string[]
  session: SessionKind
}

export interface ImportedSession {
  name: string
  icon_nr: number
  folder?: string
  warnings?: (
    | 'gateway'
    | 'proxy'
    | 'tls_tunnel'
    | 'startup_command'
    | 'identity_file'
    | 'omitted_fields'
    | 'unsupported_protocol'
  )[]
  kind:
    | { type: 'ssh'; host: string; port: number; username?: string }
    | { type: 'sftp'; host: string; port: number; username?: string }
    | { type: 'rdp'; host: string; port: number; username?: string }
    | { type: 'vnc'; host: string; port: number }
    | { type: 'serial'; port: string; baud_rate: number }
    | { type: 'telnet'; host: string; port: number }
    | { type: 'unknown' }
}

export interface SshConnectResult {
  id: string
  trust_target?: 'gateway' | 'destination'
  trust_hop?: number
  host_key_status: string
  fingerprint: string
}

export interface SftpEntry {
  name: string
  path: string
  is_dir: boolean
  is_link?: boolean
  uid?: number
  gid?: number
  size?: number
  permissions?: number
  modified?: number
}

export interface VaultEntry {
  id: string
  label: string
  kind: string
  username?: string
}

export interface Snippet {
  id: string
  name: string
  folder?: string
  content: string
}

export type TunnelMode = 'local' | 'remote' | 'dynamic'
export interface TunnelConfig {
  saved_id?: string
  bytes_forward: number
  bytes_return: number
  mode: TunnelMode
  id: string
  ssh_session_id: string
  bind_host: string
  bind_port: number
  target_host: string
  target_port: number
  active: boolean
}

export interface TcpPingResult {
  host: string
  port: number
  attempts: (number | null)[]
  avg_ms: number | null
  success_count: number
}

export interface PortScanResult {
  host: string
  open_ports: number[]
  scanned: number
}

export interface DnsRecord {
  record_type: string
  value: string
  ttl: number
}

export interface DnsLookupResult {
  host: string
  record_type: string
  records: DnsRecord[]
}

export interface TracerouteHop {
  hop: number
  host?: string
  ip?: string
  rtt_ms?: number
}

export interface NetstatEntry {
  proto: string
  local_addr: string
  foreign_addr: string
  state?: string
}

export interface SerialPortInfo {
  port_name: string
  description?: string
}

export interface SerialConfig {
  port: string
  baud_rate: number
  data_bits?: number
  stop_bits?: string
  parity?: string
}

// ─────────────────────────────────────────────────────────────────────────────
// PTY / Local Shell event (streamed via Channel<T>)
// ─────────────────────────────────────────────────────────────────────────────

export type PtyEvent =
  | { event: 'data'; data: { data: string } }
  | { event: 'exit'; data: { code: number } }
  | { event: 'error'; data: { message: string } }

// ─────────────────────────────────────────────────────────────────────────────
// Session Profiles
// ─────────────────────────────────────────────────────────────────────────────

export const sessionList = (): Promise<SessionProfile[]> => invoke('session_list')

export const sessionSave = (profile: SessionProfile): Promise<void> => invoke('session_save', { profile })

export const sessionDelete = (id: string): Promise<void> => invoke('session_delete', { id })

export const sessionImportAdd = (imported: ImportedSession[]): Promise<number> =>
  invoke('session_import_add', { imported })

// ─────────────────────────────────────────────────────────────────────────────
// SSH
// ─────────────────────────────────────────────────────────────────────────────

export const sshDisconnect = (id: string): Promise<void> => invoke('ssh_disconnect', { id })

export const sshList = (): Promise<string[]> => invoke('ssh_list')

// ─────────────────────────────────────────────────────────────────────────────
// SFTP
// ─────────────────────────────────────────────────────────────────────────────

export const sftpList = (sshId: string, path: string): Promise<SftpEntry[]> =>
  invoke('sftp_list', { sshId, path })

export const sftpMkdir = (sshId: string, path: string): Promise<void> =>
  invoke('sftp_mkdir_cmd', { sshId, path })

export const sftpSnapshot = ({ permissions, size, modified, uid, gid }: SftpEntry) => ({
  permissions,
  size,
  modified,
  uid,
  gid,
})

export const sftpDelete = (sshId: string, item: SftpEntry): Promise<void> =>
  invoke('sftp_delete', { sshId, path: item.path, expected: sftpSnapshot(item) })

export const sftpRename = (sshId: string, item: SftpEntry, to: string): Promise<void> =>
  invoke('sftp_rename_cmd', { sshId, from: item.path, to, expected: sftpSnapshot(item) })

// ─────────────────────────────────────────────────────────────────────────────
// PTY / Local Shell — Channel used correctly per Tauri v2
// ─────────────────────────────────────────────────────────────────────────────

export const ptySpawn = (
  cols: number,
  rows: number,
  cwd: string | null,
  onEvent: (event: PtyEvent) => void,
): Promise<string> => {
  const channel = new Channel<PtyEvent>()
  channel.onmessage = onEvent
  return invoke('pty_spawn', { cols, rows, cwd, onEvent: channel })
}

export const ptyWrite = (id: string, data: string): Promise<void> => invoke('pty_write', { id, data })

export const ptyResize = (id: string, cols: number, rows: number): Promise<void> =>
  invoke('pty_resize', { id, cols, rows })

export const ptyKill = (id: string): Promise<void> => invoke('pty_kill', { id })

// ─────────────────────────────────────────────────────────────────────────────
// Vault
// ─────────────────────────────────────────────────────────────────────────────

export const vaultUnlock = (masterPassword: string, minutes: number, create: boolean): Promise<void> =>
  invoke('vault_unlock', { masterPassword, minutes, create })

export const vaultLock = (): Promise<void> => invoke('vault_lock')

export const vaultIsUnlocked = (): Promise<boolean> => invoke('vault_is_unlocked')

export const vaultEntryList = (): Promise<VaultEntry[]> => invoke('vault_entry_list')

export const vaultEntrySave = (
  id: string | null,
  label: string,
  kind: string,
  username: string | null,
  secret: string,
): Promise<string> => invoke('vault_entry_save', { id, label, kind, username, secret })

export const vaultEntryDelete = (id: string): Promise<void> => invoke('vault_entry_delete', { id })

// ─────────────────────────────────────────────────────────────────────────────
// Snippets
// ─────────────────────────────────────────────────────────────────────────────

export const snippetList = (): Promise<Snippet[]> => invoke('snippet_list')

export const snippetSave = (snippet: Snippet): Promise<void> => invoke('snippet_save', { snippet })

export const snippetDelete = (id: string): Promise<void> => invoke('snippet_delete', { id })

// ─────────────────────────────────────────────────────────────────────────────
// Tunnels
// ─────────────────────────────────────────────────────────────────────────────

export const tunnelList = (): Promise<TunnelConfig[]> => invoke('tunnel_list')

export const tunnelOpen = (
  sshId: string,
  bindHost: string,
  bindPort: number,
  targetHost: string,
  targetPort: number,
  mode: TunnelMode = 'local',
  socksPassword?: string,
): Promise<string> =>
  invoke('tunnel_open', { sshId, bindHost, bindPort, targetHost, targetPort, mode, socksPassword })

export const tunnelClose = (tunnelId: string): Promise<void> => invoke('tunnel_close', { tunnelId })

// ─────────────────────────────────────────────────────────────────────────────
// Network Tools
// ─────────────────────────────────────────────────────────────────────────────

export const tcpPing = (
  host: string,
  port: number,
  attempts?: number,
  timeoutMs?: number,
): Promise<TcpPingResult> => invoke('tcp_ping', { host, port, attempts, timeoutMs })

export const portScanSpec = (
  host: string,
  portSpec: string,
  timeoutMs?: number,
  concurrency?: number,
): Promise<PortScanResult> => invoke('port_scan_spec', { host, portSpec, timeoutMs, concurrency })

export const dnsLookup = (host: string, recordType?: string): Promise<DnsLookupResult> =>
  invoke('dns_lookup', { host, recordType })

export const traceroute = (host: string): Promise<TracerouteHop[]> => invoke('traceroute_cmd', { host })

export const whois = (query: string): Promise<string> => invoke('whois_cmd', { query })

export const netstat = (): Promise<NetstatEntry[]> => invoke('netstat_cmd')

// ─────────────────────────────────────────────────────────────────────────────
// Serial
// ─────────────────────────────────────────────────────────────────────────────

export const serialListPorts = (): Promise<SerialPortInfo[]> => invoke('serial_list_ports')

export const serialOpen = (config: SerialConfig, onEvent: (event: PtyEvent) => void): Promise<string> => {
  const channel = new Channel<PtyEvent>()
  channel.onmessage = onEvent
  return invoke('serial_open', { config, onEvent: channel })
}

export const serialClose = (id: string): Promise<void> => invoke('serial_close', { id })

// ─────────────────────────────────────────────────────────────────────────────
// App info
// ─────────────────────────────────────────────────────────────────────────────

export const appVersion = (): Promise<string> => invoke('app_version')

export type LocalInfo = {
  shell: string
  os: string
  arch: string
  hostname: string
  username: string
  home: string
}
export type Credentials = {
  rdpLayout?: number
  tunnelId?: string
  allowDirect?: boolean
  external?: boolean
  jumpPasswords?: string[]
  interactive?: boolean
  password?: string
  useAgent?: boolean
  keyPath?: string
  vaultId?: string
  passphrase?: string
}
export type Protocol = SessionKind['type']
export interface Connection {
  dormant?: boolean
  label?: import('./Workspace').Label
  activity?: boolean
  id: string
  profile: SessionProfile
  title?: string
  ordinal?: number
  credentials?: Credentials
  state: 'opening' | 'connected' | 'reconnecting' | 'closed'
  backendId?: string
}
export type Preferences = {
  mark?: string
  highlights?: import('./Highlights').HighlightPreferences
  terminalColors?: import('./terminalColors').Colors
  theme: import('./themes').ThemeChoice
  fontSize: number
  lineHeight?: number
  cursor: 'block' | 'bar' | 'underline'
  font: string
  scrollback: number
  sftp: boolean
  history: boolean
  restore?: boolean
  autoLock: number
}
