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
