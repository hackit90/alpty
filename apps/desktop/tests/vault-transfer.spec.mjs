import { test, expect } from '@playwright/test'

test.use({ viewport: { width: 900, height: 610 } })
const button = (page, name) => page.getByRole('button', { name, exact: true })
const dialog = (page) => page.getByRole('dialog')
const start = async (page) => button(page, 'Import / Export').click()
async function preview(page) {
  await start(page)
  await dialog(page).getByLabel('File password').fill('test-file-password')
  await button(dialog(page), 'Choose file and preview').click()
}

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    window.isTauri = true
    window.unlocked = true
    window.calls = []
    const local = [
      { id: 'a', kind: 'password', label: 'Office', username: 'alice' },
      { id: 'b', kind: 'ssh_key', label: 'Router', username: 'netops' },
    ]
    const incoming = [
      { ...local[0], duplicate: true },
      { id: 'c', kind: 'ssh_key', label: 'Gateway', username: 'admin', duplicate: false },
      { id: 'd', kind: 'password', label: 'Lab', duplicate: false },
    ]
    let id = 0
    window.__TAURI_INTERNALS__ = {
      metadata: { currentWindow: { label: 'main' } },
      transformCallback: () => ++id,
      invoke: async (cmd, args) => {
        switch (cmd) {
          case 'local_info':
            return { shell: 'zsh', hostname: 'localhost', username: 'alex', os: 'macOS' }
          case 'session_list':
            return [
              {
                id: 'p1',
                name: 'Remote desktop',
                folder: 'Lab',
                session: { type: 'rdp', host: 'test.invalid', port: 3389, vault_id: 'a' },
                tags: [],
              },
              {
                id: 'p2',
                name: 'Two hops',
                session: {
                  type: 'ssh',
                  host: 'demo.invalid',
                  port: 22,
                  auth_kind: 'agent',
                  username: 'alex',
                },
                gateway: [
                  { host: 'one.invalid', port: 22, username: 'alex', auth_kind: 'agent' },
                  { host: 'two.invalid', port: 22, username: 'alex', auth_kind: 'vault', vault_id: 'b' },
                ],
                tags: [],
              },
            ]
          case 'vault_is_unlocked':
          case 'vault_activity':
            return window.unlocked
          case 'vault_exists':
            return true
          case 'vault_lock':
            window.unlocked = false
            return
          case 'vault_entry_list':
            return [...local]
          case 'vault_entry_delete':
            window.calls.push(['delete'])
            return
          case 'vault_preview_import':
            if (window.pause)
              await new Promise((resolve) => {
                window.finish = resolve
              })
            if (window.cancel) return null
            if (window.fail) throw 'Falsches Passwort oder beschädigter Tresor.'
            return {
              token: 'preview',
              entries: window.empty ? [] : window.duplicates ? incoming.slice(0, 1) : incoming,
            }
          case 'vault_cancel_import':
            window.calls.push(['cancel', args.token])
            return
          case 'vault_import_entries':
            window.calls.push(['import', args.token, args.ids])
            if (window.stale) throw 'This preview is out of date. Choose the file again.'
            for (const item of incoming)
              if (args.ids.includes(item.id)) local.push({ ...item, id: 'new-' + item.id })
            return args.ids.length
          case 'vault_export_entries':
            window.calls.push(['export', args.ids, !!args.currentPassword, !!args.password])
            if (window.fail) throw 'Das aktuelle Master-Passwort stimmt nicht.'
            return !window.cancel
          case 'vault_import_key':
            return null
          default:
            return cmd.endsWith('_list') ? [] : null
        }
      },
    }
  })
  await page.goto('/')
  await page.locator('.navlink[aria-label=Vault]').click()
  await expect(page.getByText('Office', { exact: true })).toBeVisible()
})

test('only checked entries are committed, including an explicitly selected filtered row', async ({
  page,
}) => {
  await preview(page)
  const d = dialog(page)
  await expect(d.getByRole('checkbox', { name: /Office/ })).toBeDisabled()
  await expect(button(d, 'Import selected (0)')).toBeDisabled()
  await d.getByRole('checkbox', { name: /Gateway/ }).check()
  await d.getByRole('searchbox').fill('Lab')
  await expect(d.getByRole('status').filter({ hasText: /Hidden by/ })).toContainText('1')
  await d.getByRole('searchbox').press('Enter')
  expect(await page.evaluate(() => window.calls)).toEqual([])
  await button(d, 'Import selected (1)').click()
  await expect(page.getByText('Imported 1 entry.')).toBeVisible()
  await expect(page.locator('.vault-page .row')).toHaveCount(3)
  expect(await page.evaluate(() => window.calls)).toEqual([['import', 'preview', ['c']]])
  expect(await page.evaluate(() => JSON.stringify(localStorage))).not.toContain('test-file-password')
})

test('selection is reviewed before export, new password confirmed and cleared on cancellation or denial', async ({
  page,
}) => {
  await start(page)
  const d = dialog(page)
  await button(d, 'Export entries').click()
  await expect(button(d, 'Review selection')).toBeDisabled()
  await d.getByRole('searchbox').fill('netops')
  await button(d, 'Select visible').click()
  await button(d, 'Review selection').click()
  await expect(d).not.toContainText('Office')
  const master = d.getByLabel('Current master password')
  const next = d.getByLabel('File password', { exact: true })
  const confirm = d.getByLabel('Confirm file password')
  await expect(master).toBeFocused()
  const save = button(d, 'Save encrypted file')
  await master.fill('test-master-password')
  await next.fill('test-master-password')
  await confirm.fill('test-file-password')
  await save.click()
  await expect(d.getByRole('alert')).toContainText('different password')
  await expect(next).toBeFocused()
  await next.fill('test-mismatch-password')
  await save.click()
  await expect(d.getByRole('alert')).toContainText('do not match')
  await expect(confirm).toBeFocused()
  expect(await page.evaluate(() => window.calls)).toEqual([])
  for (const mode of ['fail', 'cancel', 'save']) {
    await page.evaluate((mode) => {
      window.fail = mode === 'fail'
      window.cancel = mode === 'cancel'
    }, mode)
    await master.fill('test-master-password')
    await next.fill('test-file-password')
    await confirm.fill('test-file-password')
    await save.click()
    if (mode !== 'save') {
      for (const field of [master, next, confirm]) await expect(field).toHaveValue('')
      if (mode === 'fail') await expect(d.getByRole('alert')).toContainText('incorrect')
      else await expect(d.getByRole('alert')).toHaveCount(0)
    }
  }
  await expect(page.getByText('Encrypted export saved.')).toBeVisible()
  expect(await page.evaluate(() => window.calls)).toEqual(Array(3).fill(['export', ['b'], true, true]))
})

test('empty and conflicting files are read-only, cancelled preview is discarded', async ({ page }) => {
  await page.evaluate(() => (window.empty = true))
  await preview(page)
  const d = dialog(page)
  await expect(d).toContainText('The file contains no entries.')
  await button(d, 'Choose another file').click()
  await page.evaluate(() => {
    window.empty = false
    window.duplicates = true
  })
  await d.getByLabel('File password').fill('test-file-password')
  await button(d, 'Choose file and preview').click()
  await expect(d).toContainText('No entries available for import.')
  await expect(button(d, 'Import selected (0)')).toBeDisabled()
  await page.keyboard.press('Escape')
  await expect(d).toHaveCount(0)
  expect(await page.evaluate(() => window.calls)).toEqual([
    ['cancel', 'preview'],
    ['cancel', 'preview'],
  ])
})

test('manual lock in a focused password field revokes a late native preview', async ({ page }) => {
  await page.evaluate(() => (window.pause = true))
  await preview(page)
  await expect.poll(() => page.evaluate(() => !!window.finish)).toBe(true)
  const mod = await page.evaluate(() =>
    navigator.platform.toLowerCase().includes('mac') ? 'Meta' : 'Control',
  )
  await page.keyboard.press(mod + '+Shift+x')
  await expect(page.getByRole('heading', { name: 'Vault locked' })).toBeVisible()
  await page.evaluate(() => window.finish())
  await expect.poll(() => page.evaluate(() => window.calls)).toEqual([['cancel', 'preview']])
  await expect(dialog(page)).toHaveCount(0)
  await expect(page.locator('.vault-page')).not.toContainText('Gateway')
})

test('lock shortcut clears a German export dialog while entering the master password', async ({ page }) => {
  await page.locator('header select[data-language]').selectOption('de')
  await start(page)
  const d = dialog(page)
  await button(d, 'Einträge exportieren').click()
  await button(d, 'Sichtbare auswählen').click()
  await button(d, 'Auswahl prüfen').click()
  await d.getByLabel('Aktuelles Master-Passwort').fill('test-input')
  expect(await d.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
  const mod = await page.evaluate(() =>
    navigator.platform.toLowerCase().includes('mac') ? 'Meta' : 'Control',
  )
  await page.keyboard.press(mod + '+Shift+x')
  await expect(page.getByRole('heading', { name: 'Tresor gesperrt' })).toBeVisible()
  await expect(d).toHaveCount(0)
  expect(await page.evaluate(() => window.calls)).toEqual([])
})

test('RDP and second jump host references protect the entry from deletion', async ({ page }) => {
  for (const [entry, usage] of [
    ['Office', 'Lab / Remote desktop'],
    ['Router', 'Two hops'],
  ]) {
    await button(page, 'Delete ' + entry).click()
    const d = dialog(page)
    await expect(d).toContainText(usage)
    await expect(button(d, 'Delete')).toHaveCount(0)
    await button(d, 'Close').click()
  }
  expect(await page.evaluate(() => window.calls)).toEqual([])
})

test('rejected and cancelled imports clear the file password, expired preview never reports success', async ({
  page,
}) => {
  await start(page)
  const d = dialog(page)
  for (const behavior of ['fail', 'cancel', 'stale']) {
    await page.evaluate((s) => {
      window.fail = s === 'fail'
      window.cancel = s === 'cancel'
      window.stale = s === 'stale'
    }, behavior)
    await d.getByLabel('File password').fill('test-file-password')
    await button(d, 'Choose file and preview').click()
    if (behavior !== 'stale') await expect(d.getByLabel('File password')).toHaveValue('')
    if (behavior === 'fail') await expect(d.getByRole('alert')).toContainText('Incorrect password')
  }
  await d.getByRole('checkbox', { name: /Gateway/ }).check()
  await button(d, 'Import selected (1)').click()
  await expect(d.getByRole('alert')).toContainText('out of date')
  await button(d, 'Choose another file').click()
  await expect(d.getByRole('alert')).toHaveCount(0)
  await expect(page.locator('.vault-page .row')).toHaveCount(2)
})
