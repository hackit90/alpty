import { ArrowDown, ArrowUp, Plus, X } from 'lucide-react'
import { useLayoutEffect, useRef } from 'react'
import type { Gateway, SessionProfile, VaultEntry } from './api'
import { IconBtn } from './common'
import { t } from './i18n'
import { asRoute, jumpHosts, maxJumpHosts } from './jump'
import './JumpEditor.css'

// Keep a stable key while reordering. Passwords remain in this dialog until
// connection, separate from the whitelist of serializable profile fields.
type Hop = { key: string; gateway: Gateway; password: string }

function hop(gateway: Gateway): Hop {
  return { key: crypto.randomUUID(), gateway, password: '' }
}

export function draftRoute(route: SessionProfile['gateway']) {
  return jumpHosts(route).map(hop)
}

export function profileRoute(
  route: Hop[],
  connecting: boolean,
  entries: VaultEntry[],
  target: { host: string; port: number },
) {
  if (route.length > maxJumpHosts)
    throw Error(t('At most five jump hosts are supported.', 'Höchstens fünf Jump Hosts möglich.'))
  const seen = new Set([target.host.toLowerCase() + ':' + target.port])
  return asRoute(
    route.map(({ gateway: g, password }, i) => {
      const prefix = t('Hop ', 'Station ') + (i + 1) + ' · '
      const host = g.host.trim().replace(/^\[([^\]]+)\]$/, '$1')
      const username = g.username.trim()
      if (
        !host ||
        !username ||
        /[\s@/\\?#\[\]\p{Cc}\p{Cf}]/u.test(host) ||
        host.startsWith('-') ||
        /[\p{Cc}\p{Cf}]/u.test(username)
      )
        throw Error(
          prefix + t('Enter a valid host and username.', 'Gültigen Host und Benutzernamen eingeben.'),
        )
      if (host.includes(':')) {
        try {
          new URL('http://[' + host + ']')
        } catch {
          throw Error(prefix + t('Invalid IPv6 address.', 'Ungültige IPv6-Adresse.'))
        }
      }
      if (!Number.isInteger(g.port) || g.port < 1 || g.port > 65535)
        throw Error(prefix + t('Invalid port.', 'Ungültiger Port.'))
      const endpoint = host.toLowerCase() + ':' + g.port
      if (seen.has(endpoint))
        throw Error(
          prefix +
            t(
              'Each address and port must appear only once in the route.',
              'Jede Kombination aus Adresse und Port darf nur einmal in der Route vorkommen.',
            ),
        )
      seen.add(endpoint)
      if (g.auth_kind === 'password' && connecting && !password)
        throw Error(prefix + t('Enter the jump password.', 'Jump-Passwort eingeben.'))
      if (g.auth_kind === 'vault' && !entries.some((e) => e.id === g.vault_id))
        throw Error(
          prefix + t('Select a vault entry for this hop.', 'Tresoreintrag für diese Station auswählen.'),
        )
      if (!['agent', 'password', 'vault'].includes(g.auth_kind))
        throw Error(prefix + t('Select an authentication method.', 'Anmeldemethode auswählen.'))
      return {
        host,
        port: g.port,
        username,
        auth_kind: g.auth_kind,
        vault_id: g.auth_kind === 'vault' ? g.vault_id : undefined,
      }
    }),
  )
}

type Props = {
  route: Hop[]
  change: (route: Hop[]) => void
  username: string
  edit: boolean
  entries: VaultEntry[]
  unlocked: boolean
}

export default function JumpEditor({ route, change, username, edit, entries, unlocked }: Props) {
  const list = useRef<HTMLDivElement>(null)
  const focusHop = useRef<number | null>(null)
  // Focus at commit time. A later animation frame can steal input from the
  // username or password field if the user has already moved on.
  useLayoutEffect(() => {
    const index = focusHop.current
    focusHop.current = null
    if (index !== null) list.current?.querySelectorAll<HTMLInputElement>('.jump-host')[index]?.focus()
  }, [route])
  function add() {
    if (route.length >= maxJumpHosts) return
    focusHop.current = route.length
    change([...route, hop({ host: '', port: 22, username, auth_kind: 'agent' })])
  }
  function move(i: number, offset: number) {
    const next = route.slice()
    const dest = i + offset
    ;[next[i], next[dest]] = [next[dest], next[i]]
    focusHop.current = dest
    change(next)
  }
  return (
    <>
      <label className="check">
        <input
          type="checkbox"
          checked={route.length > 0}
          onChange={(e) => (e.target.checked ? add() : change([]))}
        />
        {t('Use an SSH jump host', 'SSH Jump Host verwenden')}
      </label>
      {route.length > 0 && (
        <div className="jump-list" ref={list}>
          {route.map((item, i) => {
            const n = i + 1
            const g = item.gateway
            const replace = (next: Hop) => change(route.map((old, index) => (i === index ? next : old)))
            function update(patch: Partial<Gateway>) {
              // Re-enter credentials after an endpoint or identity change.
              replace({ ...item, gateway: { ...g, vault_id: undefined, ...patch }, password: '' })
            }
            const title = t('Hop ', 'Station ') + n
            return (
              <div key={item.key} className="gateway stack" role="group" aria-label={title}>
                <div className="jump-actions">
                  <strong>{title}</strong>
                  {route.length > 1 && (
                    <>
                      <IconBtn
                        title={t('Move hop ' + n + ' up', 'Station ' + n + ' nach oben')}
                        disabled={i === 0}
                        onClick={() => move(i, -1)}
                      >
                        <ArrowUp />
                      </IconBtn>
                      <IconBtn
                        title={t('Move hop ' + n + ' down', 'Station ' + n + ' nach unten')}
                        disabled={i === route.length - 1}
                        onClick={() => move(i, 1)}
                      >
                        <ArrowDown />
                      </IconBtn>
                      <IconBtn
                        title={t('Remove hop ' + n, 'Station ' + n + ' entfernen')}
                        onClick={() => change(route.filter((x) => x.key !== item.key))}
                      >
                        <X />
                      </IconBtn>
                    </>
                  )}
                </div>
                <div className="fields">
                  <label style={{ flex: 3 }}>
                    Jump Host
                    <input
                      className="jump-host"
                      required
                      value={g.host}
                      autoComplete="off"
                      spellCheck={false}
                      placeholder="bastion.example.org"
                      onChange={(e) => update({ host: e.target.value })}
                    />
                  </label>
                  <label>
                    Port
                    <input
                      type="number"
                      min={1}
                      max={65535}
                      required
                      value={g.port || ''}
                      onChange={(e) => update({ port: +e.target.value })}
                    />
                  </label>
                </div>
                <div className="fields">
                  <label>
                    {t('Jump username', 'Jump-Benutzername')}
                    <input
                      required
                      value={g.username}
                      autoComplete="off"
                      spellCheck={false}
                      onChange={(e) => update({ username: e.target.value })}
                    />
                  </label>
                  <label>
                    {t('Jump authentication', 'Jump-Anmeldung')}
                    <select
                      value={g.auth_kind}
                      onChange={(e) => update({ auth_kind: e.target.value as Gateway['auth_kind'] })}
                    >
                      <option value="agent">{t('SSH agent', 'SSH-Agent')}</option>
                      <option value="vault">{t('Vault', 'Tresor')}</option>
                      <option value="password">{t('Password', 'Passwort')}</option>
                    </select>
                  </label>
                </div>
                {g.auth_kind === 'password' && !edit && (
                  <label>
                    {t('Jump password', 'Jump-Passwort')}
                    <input
                      type="password"
                      value={item.password}
                      autoComplete="off"
                      onChange={(e) => replace({ ...item, password: e.target.value })}
                    />
                  </label>
                )}
                {g.auth_kind === 'vault' && unlocked && (
                  <label>
                    {t('Jump credentials', 'Jump-Zugangsdaten')}
                    <select value={g.vault_id || ''} onChange={(e) => update({ vault_id: e.target.value })}>
                      {g.vault_id && !entries.some((item) => item.id === g.vault_id) && (
                        <option value={g.vault_id} disabled>
                          {t('Entry unavailable. Choose another.', 'Eintrag fehlt. Anderen auswählen.')}
                        </option>
                      )}
                      <option value="">{t('Select an entry', 'Eintrag auswählen')}</option>
                      {entries.map((entry) => (
                        <option key={entry.id} value={entry.id}>
                          {entry.label}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
              </div>
            )
          })}
          <div className="jump-actions">
            <button
              type="button"
              className="textbutton"
              disabled={route.length >= maxJumpHosts}
              onClick={add}
            >
              <Plus />
              {t('Add jump host', 'Jump Host hinzufügen')}
            </button>
            <small>
              {route.length} / {maxJumpHosts}
            </small>
          </div>
        </div>
      )}
    </>
  )
}
