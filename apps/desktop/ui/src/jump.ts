import type { Gateway, SessionProfile } from './api'

// Keep the single-object shape for existing profiles and backups. Older clients
// reject the array rather than silently connecting without part of the route.
export const maxJumpHosts = 5

export function jumpHosts(route: SessionProfile['gateway']): Gateway[] {
  return Array.isArray(route) ? route : route ? [route] : []
}

export function asRoute<T>(hosts: T[]) {
  return hosts.length > 1 ? hosts : hosts[0]
}

export function jumpAddress({ host, port, username }: Gateway) {
  return username + '@' + (host.includes(':') ? '[' + host + ']' : host) + ':' + port
}

export function reusableJump(host: Gateway) {
  return host.auth_kind === 'agent' || (host.auth_kind === 'vault' && !!host.vault_id)
}

export function jumpRequest(
  hosts: Gateway[],
  passwords: string[] | undefined,
  fingerprints: (string | undefined)[],
) {
  return (
    asRoute(
      hosts.map(({ host, port, username, auth_kind, vault_id }, index) => ({
        host,
        port,
        username,
        ...(auth_kind === 'agent'
          ? { useAgent: true }
          : auth_kind === 'vault'
            ? { vaultId: vault_id }
            : { password: passwords?.[index] }),
        trustFingerprint: fingerprints[index],
      })),
    ) ?? null
  )
}
