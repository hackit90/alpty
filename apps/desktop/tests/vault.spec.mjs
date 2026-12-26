import { test, expect } from '@playwright/test'

// Only type synthetic credentials into the browser. The mock records counts
// and public metadata, never password values.
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    window.isTauri = true
    window.openVault = true
    window.keyTypes = []
    window.activity = []
    window.attempts = 0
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
          case 'vault_entry_list':
            return [{ id: 'entry', label: 'Workspace credentials', kind: 'password' }]
          case 'vault_exists':
            return true
          case 'vault_is_unlocked':
            return window.openVault
          case 'vault_activity':
            window.activity.push(args)
            return window.openVault
          case 'vault_generate_key':
            window.keyTypes.push(args.algorithm)
            return { id: 'pub', public_key: 'ssh-rsa example-public-key' }
          case 'vault_change_password':
            window.attempts++
            if (args.currentPassword !== 'example-current') throw 'Das aktuelle Master-Passwort stimmt nicht.'
            if (args.newPassword !== 'example-next-valid') throw 'Master-Passwort fehlt.'
            return
          case 'plugin:event|listen':
            return 1
          default:
            return null
        }
      },
    }
  })
  await page.goto('/')
  await page.locator('.navlink[aria-label=Vault]').click()
  await expect(page.getByText('Workspace credentials')).toBeVisible()
})

test('master password form validates locally, clears rejected input, and keeps the vault usable', async ({
  page,
}) => {
  await page.getByRole('button', { name: 'Change password' }).click()
  const dialog = page.getByRole('dialog', { name: 'Change master password' })
  const current = dialog.getByLabel('Current master password')
  const next = dialog.getByLabel('New master password', { exact: true })
  const confirm = dialog.getByLabel('Confirm new master password')
  await expect(current).toBeFocused()
  await current.fill('wrong')
  await next.fill('example-next-valid')
  await confirm.fill('mismatch')
  await confirm.press('Enter')
  await expect(dialog.getByText('Passwords do not match.')).toBeVisible()
  expect(await page.evaluate(() => window.attempts)).toBe(0)
  await confirm.fill('example-next-valid')
  await confirm.press('Enter')
  await expect(dialog.getByText('The current master password is incorrect.')).toBeVisible()
  for (const field of [current, next, confirm]) await expect(field).toHaveValue('')
  await current.fill('example-current')
  await next.fill('example-next-valid')
  await confirm.fill('example-next-valid')
  await confirm.press('Enter')
  await expect(dialog).toHaveCount(0)
  await expect(page.getByText('Master password changed.')).toBeVisible()
  await expect(page.getByText('Workspace credentials')).toBeVisible()
  expect(await page.evaluate(() => window.attempts)).toBe(2)
  expect(await page.evaluate(() => JSON.stringify(localStorage))).not.toContain('example-')
})

test('German key generation offers six native types and only displays the public key', async ({ page }) => {
  await page.setViewportSize({ width: 900, height: 610 })
  await page.locator('header select[data-language]').selectOption('de')
  await expect(page.getByRole('button', { name: 'Passwort ändern' })).toBeInViewport()
  await page.getByRole('button', { name: 'Schlüssel erzeugen' }).click()
  const dialog = page.getByRole('dialog')
  const type = dialog.getByLabel('Schlüsseltyp')
  await expect(type).toHaveValue('ed25519')
  await expect(type.locator('option')).toHaveText([
    'Ed25519',
    'ECDSA P-256',
    'ECDSA P-384',
    'ECDSA P-521',
    'RSA 3072',
    'RSA 4096',
  ])
  await type.selectOption('rsa4096')
  await dialog.getByLabel('Name', { exact: true }).fill('Server')
  await dialog.getByRole('button', { name: 'Erzeugen' }).click()
  await expect(dialog.getByLabel('Öffentlicher Schlüssel')).toHaveValue('ssh-rsa example-public-key')
  expect(await page.evaluate(() => window.keyTypes)).toEqual(['rsa4096'])
})

test('native lock on resume removes the password form and entry metadata', async ({ page }) => {
  await page.locator('.navlink[aria-label=Settings]').click()
  await page.getByLabel('Lock vault when idle').selectOption('1')
  await expect.poll(() => page.evaluate(() => window.activity.some((a) => a.minutes === 1))).toBe(true)
  await page.locator('.navlink[aria-label=Vault]').click()
  await page.getByRole('button', { name: 'Change password' }).click()
  await page.getByLabel('Current master password').fill('synthetic')
  await page.evaluate(() => {
    window.activity = []
    window.openVault = false
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'a' }))
    window.dispatchEvent(new Event('focus'))
  })
  await expect(page.getByRole('heading', { name: 'Vault locked' })).toBeVisible()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(page.getByText('Workspace credentials')).toHaveCount(0)
  expect(await page.evaluate(() => window.activity.every((entry) => !entry.active))).toBe(true)
})
