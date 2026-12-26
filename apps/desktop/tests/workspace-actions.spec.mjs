import { test, expect } from '@playwright/test'

test.use({ viewport: { width: 900, height: 610 } })

// Run the real tab, dialog and xterm UI, with only the native transport replaced.
async function openWorkspace(page, platform = 'MacIntel') {
  await page.addInitScript((os) => {
    Object.defineProperty(navigator, 'platform', { value: os })
    window.isTauri = true
    window.sessions = []
    window.writes = []
    let counter = 0
    window.__TAURI_INTERNALS__ = {
      metadata: { currentWindow: { label: 'main' } },
      transformCallback: () => ++counter,
      invoke: async (cmd, args) => {
        if (['session_list', 'snippet_list', 'serial_list_ports', 'sftp_list'].includes(cmd)) return []
        if (cmd === 'local_info') return { username: 'test', os: os }
        if (cmd === 'sftp_home') return '/home/test'
        if (cmd === 'plugin:event|listen') return 1
        if (cmd === 'pty_write') window.writes.push(args.id)
        if (['pty_spawn', 'serial_open', 'ssh_connect_cmd'].includes(cmd)) {
          const id = 'session-' + window.sessions.length
          window.sessions.push({ event: args.onEvent, passwordProvided: !!args.password })
          return cmd === 'ssh_connect_cmd' ? { id, host_key_status: 'Trusted' } : id
        }
        return null
      },
    }
  }, platform)
  await page.goto('/')
  await expect(page.locator('#quick')).toBeVisible()
}

const end = (page, n) =>
  page.evaluate((i) => window.sessions[i].event.onmessage({ event: 'exit', data: { code: 0 } }), n)
const count = (page) => page.evaluate(() => window.sessions.length)
const submit = (page) => page.locator('dialog button[type=submit]').click()
const ssh = async (page) => {
  await page.locator('#quick').fill('test@server.example:2222')
  await page.locator('#quick').press('Enter')
}

test('the selected background tab and its new shell share a split while other tabs stay open', async ({
  page,
}, testInfo) => {
  await openWorkspace(page)
  await page.locator('header select[data-language]').selectOption('de')
  for (let n = 1; n <= 3; n++) {
    await page.keyboard.press(n === 3 ? 'Meta+d' : 'Meta+t')
    await expect(page.locator('.tabname .connected')).toHaveCount(n)
  }
  const tabs = page.locator('.tabname')
  await tabs.first().press('Shift+F10')
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByRole('button', { name: 'Sitzung neu starten' })).toHaveCount(0)
  expect(
    await dialog.evaluate((el) => el.scrollHeight <= el.clientHeight && el.scrollWidth <= el.clientWidth),
  ).toBe(true)
  await page.screenshot({ path: testInfo.outputPath('tab-actions-de.png') })
  await dialog.getByRole('button', { name: 'In geteilter Ansicht duplizieren' }).click()
  await expect(tabs).toHaveCount(4)
  await expect(page.locator('.tab.open .tabname')).toHaveText(['Lokales Terminal', 'Lokales Terminal 4'])
  const visible = page.locator('.pane:visible')
  await expect(visible).toHaveCount(2)
  await expect(visible.last().locator('.xterm-helper-textarea')).toBeFocused()
  const [left, right] = await visible.evaluateAll((els) => els.map((el) => el.getBoundingClientRect()))
  expect(right.left).toBeGreaterThan(left.left)
  expect(right.top).toBe(left.top)
  await page.keyboard.type('a')
  await expect.poll(() => page.evaluate(() => window.writes)).toEqual(['session-3'])
  await page.keyboard.press('Meta+k')
  await dialog.getByRole('combobox').fill('In geteilter Ansicht')
  await page.keyboard.press('Enter')
  await expect(visible).toHaveCount(3)
  await expect(tabs).toHaveCount(5)
})

test('Windows keyboard adds up to eight panes and never restarts a live tab', async ({ page }) => {
  await openWorkspace(page, 'Win32')
  await page.keyboard.press('Control+t')
  for (let n = 1; n <= 8; n++) {
    await expect(page.locator('.pane:visible .connected')).toHaveCount(n)
    await expect(page.locator('.pane.focused .xterm-helper-textarea')).toBeFocused()
    await page.keyboard.press('Control+Shift+p')
  }
  await expect(page.getByRole('status')).toContainText('up to eight panes')
  await page.keyboard.press('Control+Shift+Enter')
  await expect(page.locator('.tabname')).toHaveCount(8)
  expect(await page.evaluate(() => window.writes)).toEqual([])
  expect(await count(page)).toBe(8)
  await end(page, 7)
  await expect(page.locator('.pane .closed')).toHaveCount(1)
  await page.keyboard.press('Control+Shift+Enter')
  await expect(page.locator('.pane:visible .connected')).toHaveCount(8)
  expect(await count(page)).toBe(9)
})

test('restart in place keeps the tab label, split and recording until discard is confirmed', async ({
  page,
}) => {
  await openWorkspace(page)
  await page.keyboard.press('Meta+t')
  await page.keyboard.press('Meta+d')
  await expect(page.locator('.pane:visible .connected')).toHaveCount(2)
  const tab = page.locator('.tabname').last()
  await tab.click({ button: 'right' })
  await page.getByRole('button', { name: 'Blue', exact: true }).click()
  await tab.dblclick()
  await page.getByRole('dialog').getByRole('textbox').fill('Build')
  await page.keyboard.press('Enter')
  await page.locator('.pane.focused').getByTitle('Record output').click()
  await page.getByRole('button', { name: 'Start recording' }).click()
  await end(page, 1)
  await expect(tab.locator('.closed')).toBeVisible()
  await tab.click({ button: 'right' })
  await expect(page.getByRole('button', { name: 'Duplicate in split view' })).toHaveCount(0)
  await page.getByRole('button', { name: 'Restart session' }).click()
  await page.getByRole('dialog', { name: 'Discard recording?' }).getByText('Cancel').click()
  await expect(page.getByTitle('Save recording')).toBeVisible()
  expect(await count(page)).toBe(2)
  await page.keyboard.press('Meta+k')
  await page.getByRole('dialog').getByRole('combobox').fill('Restart session')
  await page.keyboard.press('Enter')
  await page.getByRole('button', { name: 'Discard', exact: true }).click()
  await expect(page.locator('.pane:visible .connected')).toHaveCount(2)
  await expect(tab).toHaveText('Build')
  await expect(tab.locator('.tab-label')).toBeVisible()
  await expect(page.locator('.pane:visible').last().locator('.xterm-helper-textarea')).toBeFocused()
  await page.keyboard.press('Meta+Shift+Enter')
  expect(await page.evaluate(() => window.writes)).toEqual([])
  expect(await count(page)).toBe(3)
})

test('SSH duplicate and restart ask again and reject a stale source', async ({ page }) => {
  await openWorkspace(page)
  await ssh(page)
  const password = page.locator('dialog input[type=password]')
  await password.fill('test-only')
  await submit(page)
  const tabs = page.locator('.tabname')
  await expect(tabs.locator('.connected')).toHaveCount(1)
  await page.keyboard.press('Meta+Shift+p')
  await expect(page.getByLabel('Host or IP address')).toHaveValue('server.example')
  await expect(page.getByLabel('Port', { exact: true })).toHaveValue('2222')
  await expect(password).toHaveValue('')
  await page.keyboard.press('Escape')
  await expect(tabs).toHaveCount(1)
  expect(await count(page)).toBe(1)
  await page.keyboard.press('Meta+Shift+p')
  await submit(page)
  await expect(page.locator('.pane:visible .connected')).toHaveCount(2)
  expect(await page.evaluate(() => window.sessions.map((s) => s.passwordProvided))).toEqual([true, false])
  await expect(page.locator('.termwrap:visible')).toHaveCount(2)
  const duplicate = page.locator('.pane:visible').last()
  await expect(duplicate).toHaveClass(/\bfocused\b/)
  await expect(duplicate.locator('.xterm-helper-textarea')).toBeFocused()
  await page.keyboard.press('Meta+Shift+p')
  await expect(password).toBeVisible()
  await end(page, 1)
  await submit(page)
  await expect(page.getByRole('dialog').getByRole('alert')).toContainText('Session changed')
  await page.keyboard.press('Escape')
  await page.keyboard.press('Meta+Shift+Enter')
  await expect(password).toHaveValue('')
  expect(await count(page)).toBe(2)
  await submit(page)
  await expect(page.locator('.pane:visible .connected')).toHaveCount(2)
  await expect(tabs).toHaveCount(2)
  expect(await count(page)).toBe(3)
})

test('a narrow SSH split keeps file transfers mounted and leaves editor drafts alone', async ({ page }) => {
  await openWorkspace(page)
  await page.evaluate(() => {
    const invoke = window.__TAURI_INTERNALS__.invoke
    window.__TAURI_INTERNALS__.invoke = async (cmd, args) => {
      if (cmd === 'sftp_prepare') return [{ id: 'upload', name: 'upload.txt' }]
      if (cmd === 'sftp_transfer') return new Promise((resolve) => (window.finish = resolve))
      if (cmd === 'sftp_list') return [{ name: 'note.txt', path: '/note.txt', is_dir: false, size: 3 }]
      if (cmd === 'sftp_read_text') return { text: 'abc', digest: 'initial' }
      return invoke(cmd, args)
    }
  })
  await ssh(page)
  await submit(page)
  await page.getByRole('button', { name: 'Upload', exact: true }).click()
  const progress = page.locator('[data-transferring=true]')
  await expect(progress).toBeVisible()
  await page.keyboard.press('Meta+Shift+p')
  await submit(page)
  await expect(page.locator('.termwrap:visible')).toHaveCount(2)
  await expect(progress).toHaveCount(1)
  await expect(progress).toBeHidden()
  await page.locator('.pane').first().getByTitle('SFTP files').click()
  await expect(progress).toBeVisible()
  await page.evaluate(() => window.finish(512))
  await expect(progress).toHaveCount(0)
  await expect(page.locator('.transfer-row:visible')).toContainText('512 B')
  await page.getByRole('button', { name: /^Edit file/ }).click()
  const field = page.getByLabel('File contents')
  await field.fill('my draft')
  await page.keyboard.press('Meta+Shift+p')
  await page.keyboard.press('Meta+Shift+y')
  await expect(field).toHaveValue('my draft')
  await expect(page.locator('dialog[open]')).toHaveCount(1)
  expect(await count(page)).toBe(2)
})

test('manual restart waits for automatic SSH retry to be cancelled', async ({ page }) => {
  await openWorkspace(page)
  await ssh(page)
  await page.getByLabel('Authentication').selectOption('agent')
  await page.getByLabel('Reconnect automatically').check()
  await page.getByLabel('First retry (s)').fill('60')
  await submit(page)
  await expect(page.locator('.tabname .connected')).toHaveCount(1)
  await page.evaluate(() =>
    window.sessions[0].event.onmessage({ event: 'error', data: { message: 'SSH transport: lost' } }),
  )
  await expect(page.locator('.errline')).toContainText('Reconnecting')
  await page.keyboard.press('Meta+Shift+Enter')
  await expect(page.locator('.toast')).toContainText('Already reconnecting')
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await page.locator('.errline').getByText('Cancel').click()
  await page.keyboard.press('Meta+Shift+Enter')
  await expect(page.getByRole('dialog', { name: 'Connect via SSH' })).toBeVisible()
  expect(await count(page)).toBe(1)
})

test('serial device cannot be duplicated and restored tabs remain dormant', async ({ page }) => {
  await openWorkspace(page)
  await page.getByTitle('New SSH session').click()
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('button', { name: 'Serial', exact: true }).click()
  await dialog.getByLabel('Device').fill('COM5')
  await submit(page)
  const tab = page.locator('.tabname')
  await expect(tab.locator('.connected')).toHaveCount(1)
  await tab.click({ button: 'right' })
  await expect(dialog.getByRole('button', { name: /Duplicate/ })).toHaveCount(0)
  await page.keyboard.press('Escape')
  await page.keyboard.press('Meta+Shift+p')
  await page.keyboard.press('Meta+Shift+u')
  expect(await count(page)).toBe(1)
  await page.evaluate(() => {
    const prefs = JSON.parse(localStorage.getItem('alpty.settings'))
    localStorage.setItem('alpty.settings', JSON.stringify({ ...prefs, restore: true }))
    localStorage.setItem('alpty.workspace', JSON.stringify({ tabs: [{ profile: 'local', active: true }] }))
  })
  await page.reload()
  await tab.click()
  await expect(page.locator('.restored')).toBeVisible()
  await page.keyboard.press('Meta+Shift+p')
  await page.keyboard.press('Meta+Shift+Enter')
  await expect(page.locator('.restored')).toBeVisible()
  expect(await count(page)).toBe(0)
})
