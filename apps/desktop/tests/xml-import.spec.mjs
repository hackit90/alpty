import { test, expect } from '@playwright/test'

const session = (name, host, folder = 'Lab') => ({
  name,
  folder,
  icon_nr: 109,
  kind: { type: 'ssh', host, port: 22 },
})
const rows = [
  session('Build', 'new.example'),
  session('BUILD', 'other.example', 'Test'),
  session('Shared', 'one.example'),
  session('shared', 'two.example'),
  { ...session('Ignored settings', 'omitted.example'), warnings: ['omitted_fields'] },
]
test.beforeEach(async ({ page }) => {
  await page.addInitScript((preview) => {
    window.isTauri = true
    let cb = 0
    window.__TAURI_INTERNALS__ = {
      metadata: { currentWindow: { label: 'main' } },
      transformCallback: () => ++cb,
      invoke: async (cmd, args) => {
        switch (cmd) {
          case 'session_list':
            return [
              {
                id: 'local1',
                name: 'build',
                folder: 'Lab',
                icon_nr: 109,
                tags: [],
                session: {
                  type: 'ssh',
                  host: 'old.example',
                  port: 22,
                  username: 'alice',
                  auth_kind: 'password',
                },
              },
            ]
          case 'snippet_list':
          case 'tunnel_list':
            return []
          case 'local_info':
            return {
              os: 'macOS',
              username: 'alice',
              hostname: 'test',
              home: '/Users/alice',
              shell: 'zsh',
              arch: 'aarch64',
            }
          case 'import_sessions':
            window.format = args.format
            return preview
          case 'session_import_add':
            window.chosen = args.imported
            return window.chosen.length
          case 'plugin:event|listen':
            return 1
          default:
            return null
        }
      },
    }
  }, rows)
  await page.goto('/')
})

for (const language of ['en', 'de'])
  test('XML import previews name conflicts and requires explicit choices · ' + language, async ({ page }) => {
    const en = language === 'en'
    await page.locator('header select[data-language]').selectOption(language)
    await page.getByTitle(en ? 'Import sessions' : 'Sitzungen importieren').click()
    const dialog = page.getByRole('dialog')
    await expect(dialog).toContainText('.xml')
    await dialog.locator('input[type=file]').setInputFiles({
      name: 'Sessions.XML',
      mimeType: 'application/xml',
      buffer: Buffer.from('<Sessions/>'),
    })
    await expect(dialog.getByRole('status')).toContainText('1/5')
    expect(await page.evaluate(() => window.format)).toBe('xml')
    await expect(
      dialog.getByText(en ? /Same name in this folder/ : /Gleicher Name in diesem Ordner/),
    ).toHaveCount(3)
    await expect(dialog).toContainText(
      en ? 'Additional settings are omitted' : 'Weitere Einstellungen entfallen',
    )
    const choices = dialog.getByRole('listitem').getByRole('checkbox')
    await expect(choices.nth(0)).not.toBeChecked()
    await expect(choices.nth(1)).toBeChecked()
    await expect(choices.nth(2)).not.toBeChecked()
    await expect(choices.nth(3)).not.toBeChecked()
    await expect(choices.nth(4)).not.toBeChecked()
    await choices.nth(0).check()
    await dialog.getByRole('button', { name: en ? 'Import' : 'Importieren', exact: true }).click()
    await expect(dialog).toHaveCount(0)
    expect(await page.evaluate(() => window.chosen)).toEqual(rows.slice(0, 2))
  })

const backupProfile = {
  id: '',
  icon_nr: 109,
  name: 'Build',
  folder: 'Lab',
  tags: ['one'],
  session: { type: 'ssh', host: 'new.example', port: 22, username: 'alice', auth_kind: 'password' },
}
const backupRows = [
  backupProfile,
  {
    ...backupProfile,
    name: 'Routed',
    gateway: [
      { host: 'jump.example', username: 'alice', port: 2222, auth_kind: 'password' },
      { host: '2001:db8::1', username: 'bob', port: 22, auth_kind: 'password' },
    ],
  },
  { ...backupProfile, name: 'Local', session: { type: 'local_shell' } },
  { ...backupProfile, name: 'Direct' },
]
for (const language of ['en', 'de'])
  test(
    'JSON previews sanitized routes, preserves explicit selection and omits raw file data · ' + language,
    async ({ page }) => {
      const en = language === 'en'
      await page.setViewportSize({ width: 900, height: 610 })
      await page.evaluate((profiles) => {
        const api = window.__TAURI_INTERNALS__
        const invoke = api.invoke
        api.invoke = async (cmd, args) => {
          if (cmd === 'session_preview_json') {
            if (args.content !== 'raw-source') throw Error('unexpected source')
            return profiles
          }
          if (cmd === 'session_import_json') {
            window.chosen = JSON.parse(args.content)
            return window.chosen.length
          }
          return invoke(cmd, args)
        }
      }, backupRows)
      await page.locator('header select[data-language]').selectOption(language)
      await page.getByTitle(en ? 'Import sessions' : 'Sitzungen importieren').click()
      const dialog = page.getByRole('dialog')
      await dialog.locator('input[type=file]').setInputFiles({
        name: 'profiles.JSON',
        mimeType: 'application/json',
        buffer: Buffer.from('raw-source'),
      })
      await expect(dialog.getByRole('status')).toContainText('1/4')
      await expect(dialog).toContainText('via alice@jump.example:2222 → bob@[2001:db8::1]:22')
      await expect(dialog).not.toContainText('raw-source')
      const checks = dialog.getByRole('listitem').getByRole('checkbox')
      for (const index of [0, 1, 2]) await expect(checks.nth(index)).not.toBeChecked()
      await expect(checks.nth(3)).toBeChecked()
      const submit = dialog.getByRole('button', { name: en ? 'Import' : 'Importieren', exact: true })
      await expect(submit).toBeInViewport({ ratio: 1 })
      await checks.nth(1).check()
      await submit.click()
      await expect(dialog).toHaveCount(0)
      expect(await page.evaluate(() => window.chosen)).toEqual([backupRows[1], backupRows[3]])
    },
  )

test('a malformed replacement clears the previous choices and cannot be saved', async ({ page }) => {
  await page.locator('header select[data-language]').selectOption('en')
  await page.getByTitle('Import sessions').click()
  const dialog = page.getByRole('dialog')
  const input = dialog.locator('input[type=file]')
  const submit = dialog.getByRole('button', { name: 'Import', exact: true })
  await input.setInputFiles({
    name: 'Sessions.xml',
    mimeType: 'application/xml',
    buffer: Buffer.from('<Sessions/>'),
  })
  await expect(submit).toBeEnabled()
  await input.setInputFiles({
    name: 'bad.json',
    mimeType: 'application/json',
    buffer: Buffer.from([0xc3, 0x28]),
  })
  await expect(dialog.getByRole('alert')).toContainText('UTF-8')
  await expect(dialog.getByRole('listitem')).toHaveCount(0)
  await expect(submit).toBeDisabled()
})

test('export explains cleartext metadata and Cancel never opens the file picker', async ({ page }) => {
  await page.evaluate(() => {
    const api = window.__TAURI_INTERNALS__
    const invoke = api.invoke
    window.exportsRequested = 0
    api.invoke = async (cmd, args) => {
      if (cmd === 'session_export') {
        window.exportsRequested++
        return true
      }
      return invoke(cmd, args)
    }
  })
  await page.locator('header select[data-language]').selectOption('en')
  await page.locator('.navlink[aria-label="Sessions"]').click()
  const button = page.getByRole('button', { name: 'Export', exact: true })
  await button.click()
  const dialog = page.getByRole('dialog')
  await expect(dialog).toContainText('in plain text')
  await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeFocused()
  await page.keyboard.press('Escape')
  expect(await page.evaluate(() => window.exportsRequested)).toBe(0)
  await button.click()
  await dialog.getByRole('button', { name: 'Choose location' }).click()
  await expect(dialog).toHaveCount(0)
  expect(await page.evaluate(() => window.exportsRequested)).toBe(1)
})
