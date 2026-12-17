import { test, expect } from '@playwright/test'

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    window.isTauri = true
    window.reads = []
    window.writes = []
    window.text = '\ufeff[app]\r\nPort=22\r\n[APP]\r\n'
    let id = 1
    window.__TAURI_INTERNALS__ = {
      metadata: { currentWindow: { label: 'main' } },
      transformCallback: () => ++id,
      invoke: async (cmd, args) => {
        switch (cmd) {
          case 'session_list':
          case 'snippet_list':
          case 'tunnel_list':
            return []
          case 'local_info':
            return { shell: 'zsh', hostname: 'localhost', username: 'alice', os: 'macOS' }
          case 'plugin:event|listen':
            return 1
          case 'ssh_connect_cmd':
            window.ssh = args.onEvent || args.onDisconnect
            return { id: 'sftp-' + ++id, host_key_status: 'KnownOk' }
          case 'sftp_home':
            return '/srv'
          case 'sftp_list':
            return [
              { name: 'folder', path: '/srv/folder', is_dir: true },
              { name: 'config.ini', path: '/srv/config.ini', is_dir: false, permissions: 0o100640, size: 24 },
            ]
          case 'sftp_read_text':
            window.reads.push(args)
            if (window.openError) throw window.openError
            return { text: window.text, digest: 'initial' }
          case 'sftp_save_text':
            window.writes.push(args)
            if (window.conflict && !args.copyTo) throw 'SFTP: The file changed on the server.'
            return 'revision-' + window.writes.length
          default:
            return null
        }
      },
    }
  })
  await page.goto('/')
})

async function connect(page, reconnect = false) {
  await page.getByLabel('Protocol', { exact: true }).selectOption('sftp')
  await page.getByLabel('Connection target').fill('alice@lab.test')
  await page.getByLabel('Connection target').press('Enter')
  const dialog = page.locator('dialog')
  await dialog.getByLabel('Authentication').selectOption('agent')
  if (reconnect) await dialog.getByLabel('Reconnect automatically').check()
  await dialog.locator('button[type=submit]').click()
  await expect(page.locator('.panehead .connected')).toBeVisible()
}

const open = (page) => page.getByRole('button', { name: /^Edit file/ }).click()
const writes = (page) => page.evaluate(() => window.writes)
const area = (page) => page.getByLabel('File contents')
const loseConnection = (page) =>
  page.evaluate(() =>
    window.ssh.onmessage({ event: 'error', data: { message: 'SSH transport: disconnected' } }),
  )

test('finds literal text, checks before writing and preserves BOM, CRLF and the current revision', async ({
  page,
}) => {
  await connect(page)
  await expect(page.getByRole('button', { name: /^Edit file/ })).toHaveCount(1)
  await open(page)
  const field = area(page)
  await expect(field).toHaveValue('[app]\nPort=22\n[APP]\n')
  await expect(page.locator('.editor-gutter')).toContainText('1234')
  await expect(page.getByRole('button', { name: 'Save', exact: true })).toBeDisabled()
  await field.press('Control+f')
  const find = page.getByRole('textbox', { name: 'Find in file' })
  await find.fill('[app]')
  await find.press('Enter')
  await expect(page.locator('.editor-search')).toContainText('1 / 2')
  await page.getByRole('button', { name: 'Next match' }).click()
  await expect(page.locator('.editor-search')).toContainText('2 / 2')
  expect(await field.evaluate((el) => el.value.slice(el.selectionStart, el.selectionEnd))).toBe('[APP]')
  await page.keyboard.press('Escape')
  await expect(find).toHaveCount(0)
  await field.fill('[app]\nPort=2222\n')
  await field.press('Control+s')
  const confirm = page.getByRole('button', { name: 'Replace file' })
  await expect(confirm).toBeVisible()
  await expect(page.locator('.remote-editor dialog code')).toContainText('alice@lab.test')
  expect(await writes(page)).toEqual([])
  await page.getByRole('button', { name: 'Cancel', exact: true }).click()
  await field.press('Meta+s')
  await confirm.click()
  await expect(page.locator('.editor-status')).toContainText('Saved')
  expect(await writes(page)).toEqual([
    {
      sshId: expect.any(String),
      path: '/srv/config.ini',
      text: '\ufeff[app]\r\nPort=2222\r\n',
      digest: 'initial',
    },
  ])
  await field.fill('next')
  await field.press('Control+s')
  await confirm.click()
  await expect(page.locator('.editor-status')).toContainText('Saved')
  expect((await writes(page))[1]).toMatchObject({ digest: 'revision-1', text: '\ufeffnext' })
  await field.press('Escape')
  await expect(field).toHaveCount(0)
})

test('find scrolls both axes and keeps the active line visible in a smaller window', async ({ page }) => {
  await connect(page)
  await page.evaluate(() => {
    window.text = 'row\n'.repeat(1250) + '\tlong '.repeat(100) + 'match\n' + 'row\n'.repeat(40)
  })
  await open(page)
  const field = area(page)
  await field.press('Control+f')
  const search = page.getByRole('textbox', { name: 'Find in file' })
  await search.fill('match')
  await search.press('Enter')
  await expect(field).toBeFocused()
  await expect(page.locator('.editor-gutter .current')).toHaveText('1251')
  await page.setViewportSize({ width: 850, height: 510 })
  await expect(page.locator('.editor-gutter .current')).toBeInViewport()
  await expect
    .poll(() => field.evaluate((el) => el.scrollWidth - el.scrollLeft - el.clientWidth))
    .toBeLessThan(3)
  expect(await page.locator('.editor-gutter > div > div').count()).toBeLessThan(60)
})

test('a conflict keeps the draft and a named copy becomes the new save target', async ({ page }) => {
  await connect(page)
  await page.evaluate(() => {
    window.conflict = true
    window.text = 'a\nb\r\n'
  })
  await open(page)
  const field = area(page)
  await field.fill('changed\n')
  await field.press('Control+s')
  await expect(page.getByText('Mixed line endings will be converted to LF.')).toBeVisible()
  await page.getByRole('button', { name: 'Replace file' }).click()
  await expect(page.getByRole('alert')).toContainText('changed on the server')
  await expect(field).toHaveValue('changed\n')
  await page.getByRole('button', { name: 'Save a copy' }).click()
  const form = page.getByRole('dialog', { name: 'Save a copy' })
  const name = form.getByLabel('New filename in the same folder')
  await name.fill('../other')
  await expect(form.locator('[type=submit]')).toBeDisabled()
  await name.fill('draft.ini')
  await form.locator('[type=submit]').click()
  await expect(page.locator('.editor-title')).toContainText('/srv/draft.ini')
  await expect(page.locator('.editor-status')).toContainText('Saved')
  expect((await writes(page))[1]).toMatchObject({ copyTo: 'draft.ini', digest: 'initial', text: 'changed\n' })
  await page.evaluate(() => {
    window.conflict = false
  })
  await field.fill('again')
  await field.press('Control+s')
  await page.getByRole('button', { name: 'Replace file' }).click()
  await expect(page.locator('.editor-status')).toContainText('Saved')
  expect((await writes(page))[2]).toMatchObject({ path: '/srv/draft.ini', digest: 'revision-2' })
})

test('a lost session leaves unsaved text available and reconnect never replays a write', async ({ page }) => {
  await connect(page, true)
  await open(page)
  const field = area(page)
  await field.fill('private draft')
  await loseConnection(page)
  await expect(page.locator('.editor-offline')).toContainText('Disconnected')
  await expect(field).toHaveValue('private draft')
  await expect(page.getByRole('button', { name: 'Save', exact: true })).toBeDisabled()
  await expect(page.locator('.panehead .connected')).toBeVisible()
  await expect(field).toHaveValue('private draft')
  expect(await page.evaluate(() => window.reads.length)).toBe(1)
  expect(await writes(page)).toHaveLength(0)
  expect(await page.evaluate(() => JSON.stringify(localStorage))).not.toContain('private draft')
  await field.press('Escape')
  const discard = page.getByRole('button', { name: 'Discard changes', exact: true })
  await expect(discard).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(field).toHaveValue('private draft')
  await page.getByRole('button', { name: 'Close editor' }).click()
  await discard.click()
  await expect(field).toHaveCount(0)
  expect(await writes(page)).toHaveLength(0)
})

test('German editor reports a failed read without offering to save a blank file', async ({ page }) => {
  await connect(page)
  await page.locator('header select[data-language]').selectOption('de')
  await page.evaluate(() => {
    window.openError = 'SFTP: Datei enthält Binärdaten.'
  })
  await page.getByRole('button', { name: /^Datei bearbeiten/ }).click()
  const dialog = page.getByRole('dialog', { name: 'Remote-Editor' })
  await expect(dialog.getByRole('alert')).toContainText('Binärdaten')
  await expect(dialog.getByRole('textbox')).toHaveCount(0)
  await dialog.getByRole('button', { name: 'Editor schließen' }).click()
  expect(await writes(page)).toHaveLength(0)
})
