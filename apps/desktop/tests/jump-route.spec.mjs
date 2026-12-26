import { test, expect } from '@playwright/test'

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    if (window !== parent) return
    window.isTauri = true
    window.saved = JSON.parse(sessionStorage.getItem('test.profiles') || '[]')
    window.connections = []
    window.answers = []
    let id = 0
    window.__TAURI_INTERNALS__ = {
      metadata: { currentWindow: { label: 'main' } },
      transformCallback: () => ++id,
      invoke: async (cmd, args) => {
        switch (cmd) {
          case 'local_info':
            return { shell: 'zsh', hostname: 'localhost', username: 'alex', os: 'macOS' }
          case 'session_list':
            return window.saved
          case 'session_save':
            window.saved = [args.profile]
            return
          case 'vault_entry_list':
            return [
              { id: 'vault-a', label: 'Edge', kind: 'ssh_key' },
              { id: 'vault-b', label: 'Inner', kind: 'password' },
            ]
          case 'vault_is_unlocked':
            return true
          case 'sftp_list':
          case 'snippet_list':
          case 'macro_list':
          case 'tunnel_list':
            return []
          case 'sftp_home':
            return '/'
          case 'plugin:event|listen':
            return 1
          case 'ssh_connect_cmd':
            window.session = args.onEvent || args.onDisconnect
            window.connections.push({
              host: args.host,
              keepaliveSecs: args.keepaliveSecs,
              jump: args.jump,
              trustFingerprint: args.trustFingerprint,
              password: args.password,
            })
            return window.answers.shift() || { id: 'session-' + ++id, host_key_status: 'KnownOk' }
          default:
            return null
        }
      },
    }
  })
  await page.goto('/')
})

const getCalls = (page) => page.evaluate(() => window.connections)
const drop = (page) =>
  page.evaluate(() =>
    window.session.onmessage({ event: 'error', data: { message: 'SSH transport: disconnected' } }),
  )
const hop = (page, n) => page.getByRole('group', { name: 'Hop ' + n, exact: true })
const submit = (page) => page.locator('dialog button[type=submit]').click()
async function setup(page, protocol = 'ssh') {
  await page.getByLabel('Protocol', { exact: true }).selectOption(protocol)
  const target = page.getByLabel('Connection target')
  await target.fill('user@target.example')
  await target.press('Enter')
  const form = page.locator('dialog')
  await form.getByRole('combobox', { name: 'Authentication', exact: true }).selectOption('agent')
  await form.getByLabel('Use an SSH jump host').check()
  await hop(page, 1).getByLabel('Jump Host', { exact: true }).fill('edge.example')
  await form.getByText('Add jump host').click()
  await hop(page, 2).getByLabel('Jump Host', { exact: true }).fill('inner.example')
  return form
}
test('a new hop does not reclaim focus after the user moves to its username', async ({ page }) => {
  const form = await setup(page)
  const focused = await form.getByText('Add jump host').evaluate(async (button) => {
    button.click()
    await Promise.resolve()
    const row = document.querySelectorAll('.gateway')[2]
    const onHost = document.activeElement === row.querySelector('.jump-host')
    const username = row.querySelector('input:not([type]):not(.jump-host)')
    username.focus()
    username.select()
    await new Promise(requestAnimationFrame)
    return onHost && document.activeElement === username
  })
  expect(focused).toBe(true)
  await page.keyboard.type('bob')
  await expect(hop(page, 3).getByLabel('Jump username')).toHaveValue('bob')
  await expect(hop(page, 3).getByLabel('Jump Host', { exact: true })).toHaveValue('')
})
test('reordering moves each password with its host and confirms fingerprints in route order', async ({
  page,
}) => {
  const form = await setup(page)
  const reconnect = form.getByLabel('Reconnect automatically')
  await reconnect.check()
  for (const [n, pw] of [
    [1, 'edge-only'],
    [2, 'inner-only'],
  ]) {
    const item = hop(page, n)
    await item.getByLabel('Jump username').fill('login' + n)
    await item.getByLabel('Jump authentication').selectOption('password')
    await item.getByLabel('Jump password').fill(pw)
  }
  await expect(reconnect).toBeDisabled()
  await page.getByTitle('Move hop 2 up').click()
  await expect(hop(page, 1).getByLabel('Jump password')).toHaveValue('inner-only')
  await form.getByLabel('Save as session').check()
  await page.evaluate(
    () =>
      (window.answers = [
        { host_key_status: 'Unknown', trust_target: 'gateway', trust_hop: 0, fingerprint: 'SHA256:inner' },
        { host_key_status: 'Unknown', trust_target: 'gateway', trust_hop: 1, fingerprint: 'SHA256:edge' },
        { host_key_status: 'Unknown', trust_target: 'destination', fingerprint: 'SHA256:target' },
      ]),
  )
  await submit(page)
  for (const [address, key] of [
    ['login2@inner.example:22', 'inner'],
    ['login1@edge.example:22', 'edge'],
    ['user@target.example', 'target'],
  ]) {
    await expect(page.locator('.trust')).toContainText(address)
    await expect(page.locator('.trust code')).toHaveText('SHA256:' + key)
    await page.getByText('Trust and connect').click()
  }
  await expect(page.locator('.panehead .connected')).toBeVisible()
  const calls = await getCalls(page)
  expect(calls).toHaveLength(4)
  expect(calls[0].jump.map((h) => h.password)).toEqual(['inner-only', 'edge-only'])
  expect(calls[1].jump.map((h) => h.trustFingerprint)).toEqual(['SHA256:inner', undefined])
  expect(calls[2].jump.map((h) => h.trustFingerprint)).toEqual(['SHA256:inner', 'SHA256:edge'])
  expect(calls[2].trustFingerprint).toBeUndefined()
  expect(calls[3].trustFingerprint).toBe('SHA256:target')
  const saved = await page.evaluate(() => window.saved[0])
  expect(saved.gateway.map((g) => g.host)).toEqual(['inner.example', 'edge.example'])
  expect(saved.reconnect).toBeUndefined()
  expect(JSON.stringify(saved)).not.toContain('-only')
  expect(await page.evaluate(() => JSON.stringify(localStorage))).not.toContain('-only')
  await drop(page)
  await expect(page.getByText('Reconnect', { exact: true })).toBeVisible()
})

test('SFTP retries the full agent and vault route, then stops on a new key', async ({ page }) => {
  const form = await setup(page, 'sftp')
  const inner = hop(page, 2)
  await inner.getByLabel('Jump authentication').selectOption('vault')
  await inner.getByLabel('Jump credentials').selectOption('vault-b')
  await form.getByLabel('Reconnect automatically').check()
  await form.getByLabel('Keepalive (s, 0 = off)').fill('0')
  await form.getByLabel('First retry (s)').fill('1')
  await expect(form).toContainText('Retry after 1, 2 and 4 seconds.')
  await submit(page)
  await expect(page.locator('.panehead .connected')).toBeVisible()
  await page.evaluate(
    () =>
      (window.answers = [
        { host_key_status: 'Unknown', trust_target: 'gateway', trust_hop: 1, fingerprint: 'SHA256:new' },
      ]),
  )
  await drop(page)
  await expect(page.locator('.errline')).toContainText('Verify the host key before reconnecting.')
  const [first, second] = await getCalls(page)
  expect([first.keepaliveSecs, second.keepaliveSecs]).toEqual([0, 0])
  expect(second.jump).toEqual(first.jump)
  expect(second.jump[0]).toMatchObject({ host: 'edge.example', useAgent: true })
  expect(second.jump[1]).toMatchObject({ host: 'inner.example', vaultId: 'vault-b' })
  await expect(page.getByText('Trust and connect')).toHaveCount(0)
})

test('duplicate endpoints, accidental password reuse and excessive routes are blocked', async ({ page }) => {
  const form = await setup(page)
  const inner = hop(page, 2)
  await inner.getByLabel('Jump authentication').selectOption('password')
  await inner.getByLabel('Jump password').fill('temporary')
  await inner.getByLabel('Jump Host', { exact: true }).fill('EDGE.example')
  await expect(inner.getByLabel('Jump password')).toHaveValue('')
  await submit(page)
  await expect(form.getByRole('alert')).toContainText('Hop 2')
  expect(await getCalls(page)).toHaveLength(0)
  const add = form.getByRole('button', { name: 'Add jump host' })
  for (let i = 3; i <= 5; i++) await add.click()
  await expect(add).toBeDisabled()
  await expect(form.locator('.gateway')).toHaveCount(5)
  await page.getByTitle('Remove hop 3').click()
  await expect(add).toBeEnabled()
  await expect(form.locator('.gateway')).toHaveCount(4)
})

test('a repeated earlier trust question cannot reuse a later confirmation', async ({ page }) => {
  await setup(page)
  await page.evaluate(
    () =>
      (window.answers = [
        { host_key_status: 'Unknown', trust_target: 'gateway', trust_hop: 1, fingerprint: 'SHA256:second' },
        { host_key_status: 'Unknown', trust_target: 'gateway', trust_hop: 0, fingerprint: 'SHA256:first' },
      ]),
  )
  await submit(page)
  await expect(page.locator('.trust h2')).toContainText('2/2')
  await page.getByText('Trust and connect').click()
  await expect(page.locator('.errline')).toContainText('Verify the host key before reconnecting.')
  expect(await getCalls(page)).toHaveLength(2)
  await expect(page.locator('.trust')).toHaveCount(0)
})

test('original single-hop profile reopens, upgrades and localizes the route', async ({ page }) => {
  await page.evaluate(() => {
    sessionStorage.setItem(
      'test.profiles',
      JSON.stringify([
        {
          id: 'legacy',
          name: 'Legacy',
          tags: [],
          icon_nr: 0,
          session: { type: 'ssh', host: 'old.example', port: 22, username: 'legacy', auth_kind: 'agent' },
          gateway: { host: 'legacy.example', port: 2222, username: 'remote', auth_kind: 'agent' },
        },
      ]),
    )
  })
  await page.reload()
  await page.getByText('Legacy', { exact: true }).first().click()
  await expect(hop(page, 1).getByLabel('Jump Host', { exact: true })).toHaveValue('legacy.example')
  await expect(hop(page, 1).getByLabel('Port')).toHaveValue('2222')
  await page.getByText('Add jump host').click()
  await hop(page, 2).getByLabel('Jump Host', { exact: true }).fill('internal.example')
  await submit(page)
  await expect(page.locator('.panehead')).toContainText(
    'remote@legacy.example:2222 → legacy@internal.example:22',
  )
  await page.locator('header select[data-language]').selectOption('de')
  await page.keyboard.press('Meta+Shift+u')
  await expect(page.getByRole('group', { name: 'Station 2' })).toBeVisible()
  await expect(page.getByText('Jump Host hinzufügen')).toBeVisible()
})
test('closing a tab while connecting cancels the pending route even before a backend id exists', async ({
  page,
}) => {
  await page.evaluate(() => {
    const invoke = window.__TAURI_INTERNALS__.invoke
    window.__TAURI_INTERNALS__.invoke = (cmd, args, ...rest) => {
      if (cmd === 'ssh_reserve') return Promise.resolve('early-ticket')
      if (cmd === 'ssh_connect_cmd')
        return new Promise((_, reject) => {
          window.abandon = reject
          window.ticket = args.ticket
        })
      if (cmd === 'ssh_cancel_login') {
        window.cancelled = args.ticket
        window.abandon('cancelled')
        return Promise.resolve()
      }
      return invoke(cmd, args, ...rest)
    }
  })
  await setup(page)
  await submit(page)
  await page.waitForFunction(() => window.abandon)
  await page.getByTitle('Close session', { exact: true }).click()
  await expect.poll(() => page.evaluate(() => window.cancelled)).toBe('early-ticket')
  await expect(page.locator('.pane')).toHaveCount(0)
})
