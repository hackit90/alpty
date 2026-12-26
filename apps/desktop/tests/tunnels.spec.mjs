import { test, expect } from '@playwright/test'

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    if (parent !== window) return
    let serial = 0
    let profile
    let live
    let saved
    window.isTauri = true
    window.recovered = []
    window.opened = []
    window.__TAURI_INTERNALS__ = {
      metadata: { currentWindow: { label: 'main' } },
      transformCallback: () => ++serial,
      invoke: async (cmd, args) => {
        switch (cmd) {
          case 'session_save':
            profile = args.profile
            return
          case 'session_list':
            return profile ? [profile] : []
          case 'local_info':
            return { shell: 'zsh', hostname: 'localhost', username: 'alice', os: 'macOS' }
          case 'sftp_list':
          case 'snippet_list':
            return []
          case 'sftp_home':
            return '/'
          case 'plugin:event|listen':
            return 1
          case 'ssh_connect_cmd':
            window.channel = args.onEvent
            window.opened.push(args.profileId)
            return { id: 'ssh-' + window.opened.length, host_key_status: 'KnownOk' }
          case 'tunnel_list':
            if (window.failLive) throw 'Could not refresh active tunnels.'
            return live ? [{ ...live, bytes_forward: window.bytes ?? 2000, bytes_return: 23 }] : []
          case 'tunnel_saved':
            if (window.failSaved) throw 'Could not refresh saved tunnels.'
            return saved ? [saved] : []
          case 'tunnel_open':
            live = {
              id: 'running',
              mode: args.mode,
              ssh_session_id: args.sshId,
              bind_host: args.bindHost,
              bind_port: args.bindPort,
              target_host: args.targetHost,
              target_port: args.targetPort,
            }
            return live.id
          case 'tunnel_save':
            window.savedArgs = args
            saved = {
              ...live,
              id: 'first',
              restore: args.restore,
              profile_id: profile.id,
              route: [{ username: 'alice', endpoint: 'target.example:22' }],
            }
            delete saved.ssh_session_id
            live.saved_id = saved.id
            return
          case 'tunnel_restore':
            window.recovered.push(args)
            if (live) live.ssh_session_id = args.sshId
            return
          case 'tunnel_close':
            live = undefined
            return
          case 'tunnel_start':
            window.startedArgs = args
            live = { ...saved, id: 'again', saved_id: saved.id, ssh_session_id: args.sshId }
            return
          case 'tunnel_forget':
            saved = undefined
            return
          default:
            return null
        }
      },
    }
  })
  await page.goto('/')
  await page.getByLabel('Connection target').fill('alice@target.example')
  await page.getByLabel('Connection target').press('Enter')
  const dialog = page.locator('dialog')
  await dialog.getByLabel('Authentication').selectOption('agent')
  await dialog.getByLabel('Reconnect automatically').check()
  await dialog.getByLabel('Save as session').check()
  await dialog.locator('button[type=submit]').click()
  await expect(page.locator('.panehead .connected')).toBeVisible()
  await page.locator('.navlink[aria-label="SSH tunnels"]').click()
  await page.getByRole('button', { name: 'New tunnel' }).click()
})

test('saving is opt-in, one-second live payload counters and same-tab reconnect recovery', async ({
  page,
}) => {
  const dialog = page.locator('dialog')
  await dialog.locator('[name=port]').fill('8080')
  await dialog.getByLabel('Destination port').fill('80')
  await dialog.getByText('Open tunnel').click()
  const row = page.locator('.tunnel-row')
  await expect(row).toContainText('2.0 KiB')
  await expect(row).toContainText('23 B')
  await page.evaluate(() => {
    window.bytes = 3145728
  })
  await expect(row).toContainText('3.0 MiB')
  await row.getByTitle('Save tunnel').click()
  const restore = dialog.getByLabel(/Restore after automatic/)
  await expect(restore).not.toBeChecked()
  await restore.check()
  await dialog.locator('button[type=submit]').click()
  await expect(row).toContainText('Restore on reconnect')
  expect(await page.evaluate(() => window.savedArgs)).toEqual({
    sshId: 'ssh-1',
    tunnelId: 'running',
    restore: true,
  })
  expect(await page.evaluate(() => window.recovered)).toEqual([])
  await page.evaluate(() =>
    window.channel.onmessage({ event: 'error', data: { message: 'SSH transport: disconnected' } }),
  )
  await expect
    .poll(() => page.evaluate(() => window.recovered))
    .toEqual([{ sshId: 'ssh-2', previousId: 'ssh-1' }])
  const [first, second] = await page.evaluate(() => window.opened)
  expect(first).toBeTruthy()
  expect(first).toEqual(second)
  await row.getByRole('button', { name: 'Close' }).click()
  await dialog.locator('button[type=submit]').click()
  await expect(row).toContainText('Closed')
  await row.getByRole('button', { name: 'Open' }).click()
  await dialog.locator('button[type=submit]').click()
  await expect(row).toContainText('Open')
  expect(await page.evaluate(() => window.startedArgs)).toMatchObject({ id: 'first', sshId: 'ssh-2' })
})

test('live refresh recovers automatically while saved-tunnel errors stay until a saved refresh succeeds', async ({
  page,
}) => {
  const dialog = page.locator('dialog')
  await dialog.locator('[name=port]').fill('8080')
  await dialog.getByLabel('Destination port').fill('80')
  await dialog.getByText('Open tunnel').click()
  const row = page.locator('.tunnel-row')
  await expect(row).toContainText('2.0 KiB')
  await page.evaluate(() => (window.failLive = true))
  await expect(page.getByRole('alert')).toContainText('Could not refresh active tunnels.')
  await page.evaluate(() => {
    window.failLive = false
    window.bytes = 3145728
  })
  await expect(row).toContainText('3.0 MiB')
  await expect(page.getByRole('alert')).toHaveCount(0)
  await page.evaluate(() => (window.failSaved = true))
  await page.getByTitle('Refresh tunnels').click()
  await expect(page.getByRole('alert')).toContainText('Could not refresh saved tunnels.')
  await page.evaluate(() => (window.bytes = 4194304))
  await expect(row).toContainText('4.0 MiB')
  await expect(page.getByRole('alert')).toContainText('Could not refresh saved tunnels.')
  await page.evaluate(() => (window.failSaved = false))
  await page.getByTitle('Refresh tunnels').click()
  await expect(page.getByRole('alert')).toHaveCount(0)
})

test('SOCKS5 requires a new password on reopen and a saved tunnel can be deleted while closed', async ({
  page,
}) => {
  const dialog = page.locator('dialog')
  await dialog.getByLabel('Forwarding').selectOption('dynamic')
  await dialog.locator('[name=port]').fill('1080')
  await dialog.getByLabel('SOCKS5 password').fill('demo-only-strong')
  await dialog.getByText('Open tunnel').click()
  await page.setViewportSize({ width: 900, height: 610 })
  await page.locator('header select[data-language]').selectOption('de')
  const row = page.locator('.tunnel-row')
  await row.getByTitle('Tunnel speichern').click()
  await expect(dialog.getByRole('checkbox')).toHaveCount(0)
  await dialog.locator('button[type=submit]').click()
  await expect(row).toContainText('Gespeichert')
  expect(await page.evaluate(() => window.savedArgs)).toEqual({
    sshId: 'ssh-1',
    tunnelId: 'running',
    restore: false,
  })
  await row.getByRole('button', { name: 'Beenden' }).click()
  await dialog.locator('button[type=submit]').click()
  await row.getByRole('button', { name: 'Öffnen' }).click()
  await expect(dialog.locator('input[type=password]')).toHaveValue('')
  await dialog.locator('button[type=submit]').click()
  expect(await page.evaluate(() => window.startedArgs)).toBeUndefined()
  await page.keyboard.press('Escape')
  await row.getByTitle('Gespeicherten Tunnel löschen').click()
  await dialog.locator('button[type=submit]').click()
  await expect(row).toHaveCount(0)
  expect(await page.evaluate(() => JSON.stringify(localStorage))).not.toContain('demo-only-strong')
})
