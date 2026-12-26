import { test, expect } from '@playwright/test'

test.use({ viewport: { width: 900, height: 610 } })

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    window.isTauri = true
    // Hold either side of the existence check. Record only operation counts
    // and creation intent, never passwords or connection arguments.
    window.mode = 'pending'
    window.attempts = []
    window.locks = 0
    window.started = 0
    let unlocked = false
    let id = 0
    window.__TAURI_INTERNALS__ = {
      metadata: { currentWindow: { label: 'main' } },
      transformCallback: () => ++id,
      invoke: async (cmd, args) => {
        switch (cmd) {
          case 'local_info':
            return { shell: 'zsh', hostname: 'localhost', username: 'alex', os: 'macOS' }
          case 'session_list':
          case 'snippet_list':
          case 'macro_list':
          case 'tunnel_list':
            return []
          case 'vault_is_unlocked':
          case 'vault_activity':
            return unlocked
          case 'vault_exists':
            if (window.mode === 'checking') await new Promise((resolve) => (window.finish = resolve))
            return true
          case 'vault_unlock': {
            const generation = window.locks
            window.attempts.push(args.create)
            if (window.mode === 'wrong') throw 'Falsches Passwort oder beschädigter Tresor.'
            if (window.mode === 'pending') await new Promise((resolve) => (window.finish = resolve))
            // Deliver a late successful IPC response even after native lock.
            if (generation === window.locks) unlocked = true
            return
          }
          case 'vault_lock':
            window.locks++
            unlocked = false
            return
          case 'vault_entry_list':
            return [{ id: 'entry', kind: 'password', label: 'Demo' }]
          case 'ssh_connect_cmd':
          case 'rdp_open':
            window.started++
            return
          default:
            return null
        }
      },
    }
  })
  await page.goto('/')
})

async function connection(page, protocol = 'ssh', jump = false) {
  await page.getByLabel('Protocol', { exact: true }).selectOption(protocol)
  const target = page.getByLabel('Connection target')
  await target.fill('alex@demo.example')
  await target.press('Enter')
  const dialog = page.getByRole('dialog')
  await dialog
    .getByRole('combobox', { name: 'Authentication', exact: true })
    .selectOption(jump ? 'agent' : 'vault')
  if (jump) {
    await dialog.getByLabel('Use an SSH jump host').check()
    await dialog.getByLabel('Jump authentication').selectOption('vault')
  }
  await dialog.getByLabel('Master password').fill('example')
  return dialog
}

const counters = (page) => page.evaluate(() => [window.attempts, window.locks, window.started])

test('Escape cancels a pending SSH unlock and ignores its late response', async ({ page }) => {
  const dialog = await connection(page)
  await dialog.getByRole('button', { name: 'Unlock', exact: true }).click()
  await page.waitForFunction(() => !!window.finish)
  await expect(dialog.getByLabel('Master password')).toHaveValue('')
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  await page.evaluate(() => window.finish())
  await expect(page.locator('.vaultlink')).toHaveText('Vault locked')
  expect(await counters(page)).toEqual([[false], 1, 0])
})

test('closing during the existence check never starts an RDP vault unlock', async ({ page }) => {
  await page.evaluate(() => (window.mode = 'checking'))
  const dialog = await connection(page, 'rdp')
  await dialog.getByLabel('Master password').press('Enter')
  await page.waitForFunction(() => !!window.finish)
  await dialog.getByRole('button', { name: 'Close dialog' }).click()
  await expect(dialog).toHaveCount(0)
  await page.evaluate(() => window.finish())
  expect(await counters(page)).toEqual([[], 0, 0])
})

test('Cancel stops an unlock requested by the SSH jump host', async ({ page }) => {
  const dialog = await connection(page, 'sftp', true)
  await dialog.getByLabel('Master password').press('Enter')
  await page.waitForFunction(() => !!window.finish)
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click()
  await page.evaluate(() => window.finish())
  await expect(page.locator('.vaultlink')).toHaveText('Vault locked')
  expect(await counters(page)).toEqual([[false], 1, 0])
})

test('switching away from vault authentication cancels the pending unlock', async ({ page }) => {
  const dialog = await connection(page)
  await dialog.getByLabel('Master password').press('Enter')
  await page.waitForFunction(() => !!window.finish)
  await dialog.getByRole('combobox', { name: 'Authentication', exact: true }).selectOption('agent')
  await page.evaluate(() => window.finish())
  await expect(dialog.locator('button[type=submit]')).toBeEnabled()
  await expect(dialog.getByRole('alert')).toHaveCount(0)
  await expect(page.locator('.vaultlink')).toHaveText('Vault locked')
  expect(await counters(page)).toEqual([[false], 1, 0])
})

test('wrong master password clears immediately and a successful retry survives closing', async ({ page }) => {
  await page.evaluate(() => (window.mode = 'wrong'))
  const dialog = await connection(page)
  const master = dialog.getByLabel('Master password')
  await master.press('Enter')
  await expect(dialog.getByRole('alert')).toContainText('Incorrect password')
  await expect(master).toHaveValue('')
  await expect(master).toBeFocused()
  await page.evaluate(() => (window.mode = 'success'))
  await master.fill('example-retry')
  await master.press('Enter')
  await expect(dialog.getByLabel('Credentials')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  await expect(page.locator('.vaultlink')).toHaveText('Lock vault')
  expect(await counters(page)).toEqual([[false, false], 0, 0])
})

for (const protocol of ['ssh', 'rdp']) {
  test(
    protocol + ' clears selected vault and typed credentials when editing a destination',
    async ({ page }) => {
      await page.evaluate(() => (window.mode = 'success'))
      const dialog = await connection(page, protocol)
      await dialog.getByLabel('Master password').press('Enter')
      const choice = dialog.getByRole('combobox', { name: 'Credentials', exact: true })
      await choice.selectOption('entry')
      await dialog.getByLabel('Host or IP address').fill('new.example')
      await expect(choice).toHaveValue('')
      await choice.selectOption('entry')
      await dialog.getByLabel('Port', { exact: true }).fill('2222')
      await expect(choice).toHaveValue('')
      await dialog.getByRole('combobox', { name: 'Authentication', exact: true }).selectOption('password')
      const pw = dialog.getByLabel('Password', { exact: true })
      await pw.fill('synthetic-only')
      await dialog.getByLabel('Username', { exact: true }).fill('second')
      await expect(pw).toHaveValue('')
      expect(await counters(page)).toEqual([[false], 0, 0])
    },
  )
}
