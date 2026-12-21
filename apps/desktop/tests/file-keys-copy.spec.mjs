import { expect, test } from '@playwright/test'

test.use({ viewport: { width: 900, height: 610 } })

// The xterm buffer and all keyboard interactions are real. Keep the clipboard,
// local folders, SSH session and output channels isolated inside this page.
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'platform', { value: 'MacIntel' })
    window.copied = []
    window.events = []
    window.changes = []
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        async writeText(text) {
          if (window.denyCopy) throw Error('denied')
          window.copied.push(text)
        },
      },
    })
    window.isTauri = true
    let serial = 0
    window.__TAURI_INTERNALS__ = {
      metadata: { currentWindow: { label: 'main' } },
      transformCallback: () => ++serial,
      invoke: async (cmd, args) => {
        if (cmd === 'plugin:event|listen') return 1
        if (cmd === 'session_list' || cmd === 'snippet_list') return []
        if (cmd === 'local_info') return { username: 'test', os: 'macOS' }
        if (cmd === 'pty_spawn') return 'test-' + window.events.push(args.onEvent)
        if (cmd === 'ssh_connect_cmd') return { id: 'test-sftp', host_key_status: 'KnownOk' }
        if (cmd === 'sftp_home') return '/'
        if (cmd === 'sftp_list') {
          if (args.path === '/mail' && window.defer) await new Promise((resolve) => (window.resume = resolve))
          const names =
            args.path === '/'
              ? ['empty', 'mail', 'link', 'readme.txt']
              : args.path === '/mail'
                ? ['sample.txt']
                : []
          return names.map((name) => ({
            name,
            path: (args.path === '/' ? '' : args.path) + '/' + name,
            is_dir: ['mail', 'empty'].includes(name),
            is_link: name === 'link',
          }))
        }
        if (cmd === 'sftp_local_browse') {
          const parent = args.action.kind === 'enter'
          const names = parent ? ['file.txt'] : ['docs', 'photos', 'todo.txt']
          return {
            grant: String(++serial),
            label: parent ? 'test/' + args.action.name : 'test',
            parent,
            skipped: 0,
            entries: names.map((name) => ({ name, is_dir: !name.includes('.') })),
          }
        }
        if (cmd.endsWith('_write') || cmd === 'sftp_prepare' || cmd === 'sftp_transfer')
          window.changes.push(cmd)
        return null
      },
    }
  })
  await page.goto('/')
  await expect(page.locator('#quick')).toBeVisible()
})

async function files(page) {
  await page.getByLabel('Protocol', { exact: true }).selectOption('sftp')
  await page.locator('#quick').fill('test@host.example')
  await page.locator('#quick').press('Enter')
  await page.locator('dialog button[type=submit]').click()
  await expect(page.locator('.filelist')).toContainText('readme.txt')
}
const press = (page, key) => page.keyboard.press(key)
const copied = (page) => page.evaluate(() => window.copied)
const changes = (page) => page.evaluate(() => window.changes)
const output = (page, index, data) =>
  page.evaluate(
    ([n, text]) => window.events[n].onmessage({ event: 'data', data: { data: text } }),
    [index, data],
  )

test('SFTP keys skip disabled links, keep selection and return to the previous directory', async ({
  page,
}) => {
  await files(page)
  const list = page.locator('.filelist')
  const links = list.locator('.filelink')
  const first = list.getByLabel('Select empty')
  await first.check()
  await first.press('ArrowDown')
  await expect(list.getByLabel('Select mail')).toBeFocused()
  await expect(first).toBeChecked()
  await links.first().press('End')
  await expect(links.last()).toBeFocused()
  await press(page, 'ArrowUp')
  await expect(links.nth(1)).toBeFocused()
  await press(page, 'Enter')
  await expect(list.getByTitle('Download sample.txt')).toBeFocused()
  await press(page, 'Backspace')
  await expect(list.getByTitle('Open mail')).toBeFocused()
  await press(page, 'Home')
  await expect(links.first()).toBeFocused()
  await press(page, 'Enter')
  await expect(list).toContainText('Empty folder')
  await expect(list).toBeFocused()
  await press(page, 'Backspace')
  await expect(list.getByTitle('Open empty')).toBeFocused()
  await page.locator('.tabname').press('Shift+F10')
  await expect(page.getByRole('button', { name: 'Copy all output' })).toHaveCount(0)
  expect(await changes(page)).toEqual([])
})

test('delayed navigation does not reclaim focus from a filter or turn Backspace into another navigation', async ({
  page,
}) => {
  await files(page)
  await page.evaluate(() => (window.defer = true))
  await page.getByTitle('Open mail').press('Enter')
  await page.waitForFunction(() => !!window.resume)
  const filter = page.getByLabel('Filter files')
  await filter.fill('text')
  await press(page, 'Backspace')
  await expect(filter).toHaveValue('tex')
  await page.evaluate(() => window.resume())
  await expect(page.getByTitle('Download sample.txt')).toBeVisible()
  await expect(filter).toBeFocused()
  expect(await changes(page)).toEqual([])
})

test('local and remote file lists keep independent keyboard focus and selection in German', async ({
  page,
}, info) => {
  await files(page)
  await page.getByLabel('Select readme.txt').check()
  await page.getByTitle('Choose local folder').click()
  await page.locator('header select[data-language]').selectOption('de')
  const links = page.locator('.local-list .filelink')
  await links.first().press('ArrowDown')
  await expect(links.nth(1)).toBeFocused()
  await press(page, 'Enter')
  await expect(page.getByTitle('Hochladen · file.txt')).toBeFocused()
  await press(page, 'Backspace')
  await expect(page.getByTitle('Lokal öffnen · photos')).toBeFocused()
  await press(page, 'End')
  await expect(links.last()).toBeFocused()
  await press(page, 'Home')
  await expect(links.first()).toBeFocused()
  await expect(page.getByLabel('Auswählen · readme.txt')).toBeChecked()
  expect(await changes(page)).toEqual([])
  await page.screenshot({ path: info.outputPath('file-focus-de.png') })
})

test('copy all from an inactive pane confirms once and preserves wrapped text, scrollback and selection', async ({
  page,
}, info) => {
  await press(page, 'Meta+t')
  await press(page, 'Meta+d')
  await expect(page.locator('.pane .connected')).toHaveCount(2)
  const long = 'A'.repeat(173) + ' café 山'
  const lines = Array.from({ length: 40 }, (_, i) => 'row ' + i)
  await output(page, 0, [long, '', ...lines, 'hidden: \x1b[8mabc\x1b[0m', 'selection'].join('\r\n'))
  await output(page, 1, 'other pane')
  await expect(page.locator('.xterm-rows').first()).toContainText('selection')
  const tab = page.locator('.tabname').first()
  const dialog = page.getByRole('dialog')
  await tab.press('Shift+F10')
  await dialog.getByText('Copy all output').click()
  await expect(dialog).toContainText('sensitive data')
  await expect(dialog).toContainText('Local terminal · localhost')
  await expect(dialog.getByText('Cancel')).toBeFocused()
  await press(page, 'Enter')
  expect(await copied(page)).toEqual([])
  await tab.click({ button: 'right' })
  await dialog.getByText('Copy all output').click()
  await page.screenshot({ path: info.outputPath('copy-confirm.png') })
  await dialog.getByText('Copy', { exact: true }).click()
  const expected = [long, '', ...lines, 'hidden: •••', 'selection'].join('\n')
  await expect.poll(() => copied(page)).toEqual([expected])
  await tab.click()
  await press(page, 'Meta+f')
  await page.locator('.find input').fill('selection')
  await press(page, 'Escape')
  await press(page, 'Meta+k')
  await dialog.getByRole('combobox').fill('copy all output')
  await press(page, 'Enter')
  await dialog.getByText('Copy', { exact: true }).click()
  const input = page.locator('.xterm-helper-textarea').first()
  await input.press('Meta+c')
  await expect.poll(() => copied(page)).toEqual([expected, expected, 'selection'])
  expect(await changes(page)).toEqual([])
})

test('double-clicking Copy all output cannot also confirm the clipboard write', async ({ page }) => {
  await press(page, 'Meta+t')
  await expect(page.locator('.pane .connected')).toHaveCount(1)
  await output(page, 0, 'safe-123')
  await expect(page.locator('.xterm-rows')).toContainText('safe-123')
  await page.locator('.tabname').press('Shift+F10')
  // At 900 × 610 the second click lands on Copy in the next dialog.
  await page.getByRole('button', { name: 'Copy all output' }).dblclick({
    delay: 20,
    position: { x: 390, y: 17 },
  })
  expect(await copied(page)).toEqual([])
  const dialog = page.getByRole('dialog', { name: 'Copy all output?' })
  await expect(dialog).toBeVisible()
  await dialog.getByRole('button', { name: 'Copy', exact: true }).press('Enter')
  await expect.poll(() => copied(page)).toEqual(['safe-123'])
})

test('empty output, changed session and clipboard denial leave existing clipboard data untouched', async ({
  page,
}) => {
  await page.locator('header select[data-language]').selectOption('de')
  await press(page, 'Meta+t')
  await expect(page.locator('.pane .connected')).toHaveCount(1)
  const copy = async () => {
    await page.locator('.tabname').press('Shift+F10')
    await page.getByRole('button', { name: 'Gesamte Ausgabe kopieren' }).click()
    await expect(page.getByRole('dialog')).toContainText('vertrauliche Daten')
  }
  const confirm = page.getByRole('button', { name: 'Kopieren', exact: true })
  await copy()
  await confirm.click()
  await expect(page.locator('.toast')).toContainText('Keine Ausgabe')
  await output(page, 0, 'visible')
  await expect(page.locator('.xterm-rows')).toContainText('visible')
  await page.evaluate(() => (window.denyCopy = true))
  await copy()
  await confirm.click()
  await expect(page.locator('.toast')).toContainText('nicht kopiert')
  await page.evaluate(() => (window.denyCopy = false))
  await copy()
  await page.evaluate(() => window.events[0].onmessage({ event: 'exit', data: { code: 0 } }))
  await expect(page.locator('.tabname .closed')).toHaveCount(1)
  await confirm.click()
  await expect(page.locator('.toast')).toContainText('geändert')
  expect(await copied(page)).toEqual([])
  await copy()
  await confirm.click()
  await expect.poll(() => copied(page)).toEqual(['visible'])
  expect(await changes(page)).toEqual([])
})
