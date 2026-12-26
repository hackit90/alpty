import { expect, test } from '@playwright/test'

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    window.isTauri = true
    window.requests = []
    window.present = false
    window.unlocked = false
    window.snapshot = {
      name: 'example',
      head: 'fedcba9876'.repeat(4),
      branch: 'feature/test',
      tracking: { name: 'origin/main', ahead: 2, behind: 1 },
      total: 253,
      changes: [
        { path: 'new.txt', index: 'added', worktree: 'modified' },
        { path: 'another.txt', index: '', worktree: 'untracked' },
      ],
      history: [
        { id: 'fedcba9876'.repeat(4), subject: '<b>Check change</b>', author: 'Alex', seconds: 1767200000 },
      ],
    }
    let id = 0
    let selected = false
    window.__TAURI_INTERNALS__ = {
      metadata: { currentWindow: { label: 'main' } },
      transformCallback: () => ++id,
      invoke: async (cmd, args) => {
        if (cmd === 'local_info')
          return { shell: 'zsh', hostname: 'localhost', username: 'alex', os: 'macOS' }
        if (cmd === 'vault_exists') return window.present
        if (cmd === 'vault_is_unlocked' || cmd === 'vault_activity') return window.unlocked
        if (cmd === 'vault_lock') {
          window.unlocked = false
          return
        }
        if (cmd === 'vault_unlock') {
          window.requests.push(args.create ? 'create' : 'open')
          if (window.pause)
            await new Promise((resolve) => {
              window.finish = resolve
            })
          if (window.disappear) {
            window.present = false
            throw 'Die Tresordatei fehlt.'
          }
          if (!window.pause) {
            window.unlocked = true
            window.present = true
          }
          return
        }
        if (cmd === 'vault_verify_backup') {
          window.requests.push(cmd)
          if (window.fail) throw 'Falsches Passwort oder beschädigter Tresor.'
          return window.cancel ? null : 3
        }
        if (cmd === 'vault_restore' || cmd === 'vault_backup') {
          window.requests.push(cmd)
          if (window.fail) throw 'Falsches Passwort oder beschädigter Tresor.'
          if (window.cancel) return false
          if (cmd === 'vault_restore') window.present = true
          return true
        }
        if (cmd === 'vault_entry_list') return [{ id: '1', kind: 'password', label: 'Build profile' }]
        if (cmd.endsWith('_list')) return []
        if (cmd === 'git_snapshot') {
          if (Object.keys(args).join(',') !== 'choose') throw 'Unexpected picker parameter'
          if (window.cancel) return null
          if (window.fail) throw 'Bitte den Stammordner eines Git-Arbeitsverzeichnisses wählen.'
          if (args.choose) selected = true
          return selected ? window.snapshot : null
        }
        if (cmd === 'git_close') {
          selected = false
          return
        }
        return null
      },
    }
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        writeText: async (data) => {
          window.copied = data
        },
      },
    })
  })
  await page.goto('/')
})

const button = (p, name) => p.getByRole('button', { name, exact: true })
const open = (p, name) => p.locator('.navlink[aria-label="' + name + '"]').click()
const master = (p) => p.locator('input[name=master]')
const requests = (p) => p.evaluate(() => window.requests)

test('Git keeps index and working tree separate, filters and copies only the commit ID', async ({ page }) => {
  await open(page, 'Git')
  await button(page, 'Choose repository').click()
  await expect(page.getByText('feature/test')).toBeVisible()
  await expect(page.getByText(/origin\/main.*2 ahead.*1 behind/)).toBeVisible()
  const row = page.getByRole('row').filter({ hasText: 'new.txt' })
  await expect(row.getByText('Added')).toBeVisible()
  await expect(row.getByText('Modified')).toBeVisible()
  await page.getByRole('searchbox').fill('NEW')
  await expect(page.getByText('another.txt')).toHaveCount(0)
  await expect(page.getByText('<b>Check change</b>')).toBeVisible()
  await button(page, 'Copy commit ID fedcba9876').click()
  await expect.poll(() => page.evaluate(() => window.copied)).toBe('fedcba9876'.repeat(4))
  await expect(page.getByText('Copied', { exact: true })).toBeInViewport()
  await page.evaluate(() => {
    navigator.clipboard.writeText = async () => {
      throw Error('clipboard unavailable')
    }
  })
  await button(page, 'Copy commit ID fedcba9876').click()
  await expect(page.getByText('Copy failed')).toBeVisible()
  await expect(page.getByText('Copied', { exact: true })).toHaveCount(0)
  await page.evaluate(() => {
    window.cancel = true
  })
  await button(page, 'Choose repository').click()
  await expect(row).toBeVisible()
  await page.evaluate(() => {
    window.cancel = false
    window.fail = true
  })
  await button(page, 'Refresh').click()
  await expect(page.getByText('feature/test')).toHaveCount(0)
  await button(page, 'Close repository').click()
  await expect(page.getByText('feature/test')).toHaveCount(0)
  await expect(button(page, 'Choose repository')).toBeVisible()
  expect(await page.evaluate(() => JSON.stringify(localStorage))).not.toContain('feature/test')
})

test('Git retries after a bad folder, handles unborn and detached HEAD and long names', async ({ page }) => {
  await page.setViewportSize({ width: 900, height: 620 })
  await open(page, 'Git')
  await page.evaluate(() => {
    window.fail = true
  })
  await button(page, 'Choose repository').click()
  await expect(page.getByText('Choose the root folder of a Git working tree.')).toBeVisible()
  await page.evaluate(() => {
    window.fail = false
    Object.assign(window.snapshot, { head: null, tracking: null, history: [], total: 0, changes: [] })
  })
  await button(page, 'Choose repository').click()
  await expect(page.getByText('No commits yet.')).toBeVisible()
  await page.evaluate(() =>
    Object.assign(window.snapshot, {
      head: 'a'.repeat(40),
      branch: null,
      total: 1,
      changes: [{ path: 'b'.repeat(240), index: 'conflict', worktree: '' }],
    }),
  )
  await button(page, 'Refresh').click()
  await expect(page.getByText('Detached HEAD')).toBeVisible()
  await page.locator('header select[data-language]').selectOption('de')
  await expect(page.getByText('Konflikt')).toBeVisible()
  expect(await page.locator('main').evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
})

test('restore is explicit, canceled or rejected input is cleared, and the restored vault is locked', async ({
  page,
}) => {
  await open(page, 'Vault')
  await button(page, 'Restore from backup').click()
  await expect(page.locator('input[name=confirm]')).toHaveCount(0)
  for (const state of ['cancel', 'fail', 'success']) {
    await page.evaluate((s) => {
      window.cancel = s === 'cancel'
      window.fail = s === 'fail'
    }, state)
    await master(page).fill('only-for-this-test')
    await button(page, 'Choose backup').click()
    await expect(master(page)).toHaveValue('')
    await expect(master(page)).toBeFocused()
    if (state === 'fail') await expect(page.getByText('Incorrect password or damaged vault.')).toBeVisible()
  }
  await expect(button(page, 'Unlock')).toBeVisible()
  expect(await requests(page)).toEqual(Array(3).fill('vault_restore'))
  await expect(page.getByText('Build profile')).toHaveCount(0)
  await master(page).fill('only-for-this-test')
  await button(page, 'Unlock').click()
  await expect(page.getByText('Build profile')).toBeVisible()
  await button(page, 'Backups').click()
  await button(page, 'Back up vault').click()
  await expect(page.getByText('Encrypted backup saved.')).toBeVisible()
  expect(await requests(page)).toEqual([...Array(3).fill('vault_restore'), 'open', 'vault_backup'])
  expect(await page.evaluate(() => JSON.stringify(localStorage))).not.toContain('only-for-this-test')
})

test('a disappearing vault can only be replaced by a separate explicit creation', async ({ page }) => {
  await page.evaluate(() => {
    window.present = true
    window.disappear = true
  })
  await open(page, 'Vault')
  await master(page).fill('test-only')
  await button(page, 'Unlock').click()
  await expect(button(page, 'Create vault')).toBeVisible()
  await expect(master(page)).toHaveValue('')
  expect(await requests(page)).toEqual(['open'])
  await page.evaluate(() => {
    window.disappear = false
  })
  await master(page).fill('test-only')
  await page.locator('input[name=confirm]').fill('test-only')
  await button(page, 'Create vault').click()
  await expect(page.getByRole('alert')).toContainText('at least 12 characters')
  expect(await requests(page)).toEqual(['open'])
  await master(page).fill('test-only-fixture')
  await page.locator('input[name=confirm]').fill('test-only-fixture')
  await button(page, 'Create vault').click()
  await expect(button(page, 'Backups')).toBeVisible()
  expect(await requests(page)).toEqual(['open', 'create'])
})

test('a late unlock response cannot reopen a manually locked vault', async ({ page }) => {
  await page.evaluate(() => {
    window.present = true
    window.pause = true
  })
  await open(page, 'Vault')
  await master(page).fill('test-only')
  await button(page, 'Unlock').click()
  await button(page, 'Cancel unlock').click()
  await page.evaluate(() => window.finish())
  await expect(button(page, 'Unlock')).toBeEnabled()
  await expect(page.getByText('Build profile')).toHaveCount(0)
})

test('verify a backup without opening, restoring or replacing the current vault', async ({ page }) => {
  await page.evaluate(() => {
    window.present = true
  })
  await open(page, 'Vault')
  await button(page, 'Verify backup').click()
  const dialog = page.getByRole('dialog')
  const pw = dialog.getByLabel('Backup password')
  for (const state of ['cancel', 'fail', 'success']) {
    await page.evaluate((s) => {
      window.cancel = s === 'cancel'
      window.fail = s === 'fail'
    }, state)
    await pw.fill('test-only')
    await button(dialog, 'Choose and verify').click()
    await expect(pw).toHaveValue('')
    if (state === 'fail') await expect(dialog.getByRole('alert')).toContainText('Incorrect password')
  }
  await expect(dialog.getByRole('status')).toContainText('3')
  await dialog.press('Escape')
  await expect(button(page, 'Unlock')).toBeVisible()
  expect(await requests(page)).toEqual(Array(3).fill('vault_verify_backup'))
  expect(await page.evaluate(() => window.unlocked)).toBe(false)
})

test('backup errors stay next to the action and verification restores focus', async ({ page }) => {
  await page.evaluate(() => {
    window.present = true
    window.fail = true
  })
  await open(page, 'Vault')
  await master(page).fill('test-only')
  await button(page, 'Unlock').click()
  await button(page, 'Backups').click()
  const dialog = page.getByRole('dialog')
  await button(dialog, 'Back up vault').click()
  await expect(dialog.getByRole('alert')).toBeVisible()
  await expect(dialog.locator('form').getByRole('alert')).toHaveCount(0)
  const field = dialog.getByLabel('Backup password')
  await field.fill('test-only')
  await button(dialog, 'Choose and verify').click()
  await expect(dialog.locator('form').getByRole('alert')).toBeVisible()
  await expect(field).toHaveValue('')
  await expect(field).toBeFocused()
})
