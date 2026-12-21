import type { Connection } from './api'
import { jumpAddress, jumpHosts } from './jump.ts'
import { address, names, tabTitle } from './profiles.ts'

// Keep just the reviewed identity and its display label. A new backend in the
// same tab is a different destination, even if all profile fields still match.
export type Target = { tab: string; backend: string; label: string }

export function isTerminal(tab: Connection) {
  return (
    tab.state === 'connected' &&
    !!tab.backendId &&
    !tab.dormant &&
    !['sftp', 'rdp', 'vnc'].includes(tab.profile.session.type)
  )
}

export function labelFor(tab: Connection) {
  const route = jumpHosts(tab.profile.gateway).map(jumpAddress)
  const endpoint = names[tab.profile.session.type] + ' · ' + address(tab.profile)
  return tabTitle(tab) + ' · ' + endpoint + (route.length ? ' via ' + route.join(' → ') : '')
}

export function targetOf(tab: Connection): Target {
  if (!isTerminal(tab)) throw new Error('Inactive terminal')
  return { tab: tab.id, backend: tab.backendId!, label: labelFor(tab) }
}

export function targetsReady(targets: Target[], tabs: Connection[]) {
  const live = new Map(tabs.filter(isTerminal).map((t) => [t.id, t.backendId]))
  return (
    targets.length > 0 &&
    new Set(targets.map((t) => t.backend)).size === targets.length &&
    targets.every((t) => live.get(t.tab) === t.backend)
  )
}
