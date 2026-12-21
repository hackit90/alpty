import { test, expect } from '@playwright/test'

test.use({ viewport: { width: 900, height: 610 } })
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    window.isTauri = true
    window.calls = []
    window.answers = []
    window.sessions = []
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        writeText: async (text) => {
          window.copied = text
        },
      },
    })
    let id = 0
    const callbacks = new Map()
    window.__TAURI_INTERNALS__ = {
      metadata: { currentWindow: { label: 'main' } },
      transformCallback: (handler) => {
        callbacks.set(++id, handler)
        return id
      },
      invoke: async (cmd, args) => {
        if (cmd === 'plugin:event|listen') {
          if (args.event === 'tauri://close-requested')
            window.closeRequest = () =>
              callbacks.get(args.handler)({ event: args.event, id: 1, payload: null })
          return 1
        }
        if (cmd === 'plugin:window|destroy') window.destroyed = true
        if (cmd === 'pty_spawn') return 'local-' + ++id
        if (cmd === 'ssh_reserve') {
          window.calls.push(cmd)
          const value = 'pending-' + ++id
          if (window.pauseReserve)
            return new Promise((resolve) => {
              window.finishReserve = () => resolve(value)
            })
          return value
        }
        if (cmd === 'ssh_connect_cmd') {
          window.channels = args.onEvent || args.onDisconnect
          window.calls.push(cmd)
          const next = window.answers.shift()
          if (next === 'wait')
            return new Promise((resolve) => {
              window.finishLogin = () => resolve({ id: 'late', host_key_status: 'KnownOk' })
            })
          if (next === 'drop') throw 'SSH transport: private-error-marker'
          if (next === 'reject') throw 'private-failure-marker'
          if (next === 'prompt') {
            args.onAuth.onmessage({
              requestId: 'q',
              name: 'private-prompt-marker',
              instructions: '',
              prompts: [{ prompt: 'Prompt', echo: false }],
            })
            await new Promise((resolve) => {
              window.finishAuth = resolve
            })
          } else if (next) return next
          const session = 'active-' + ++id
          window.sessions.push(session)
          return { id: session, host_key_status: 'KnownOk', fingerprint: 'private-key-marker' }
        }
        if (cmd === 'ssh_auth_reply') {
          window.finishAuth()
          return
        }
        if (['ssh_cancel_login', 'ssh_disconnect', 'tunnel_restore', 'ssh_write'].includes(cmd)) {
          window.calls.push([cmd, args.id || args.ticket])
          return
        }
        if (['session_list', 'snippet_list', 'sftp_list', 'serial_list_ports', 'tunnel_list'].includes(cmd))
          return []
        if (cmd === 'sftp_home') return '/'
        if (cmd === 'local_info') return { os: 'macOS', username: 'tester', hostname: 'test' }
        return null
      },
    }
  })
  await page.goto('/')
})

const button = (page, name) => page.getByRole('button', { name, exact: true })
async function connect(page, protocol = 'ssh', auth = 'agent', delay = '60') {
  await page.getByLabel('Protocol', { exact: true }).selectOption(protocol)
  await page.locator('#quick').fill('private-user@private-host.example:2222')
  await page.locator('#quick').press('Enter')
  const form = page.getByRole('dialog')
  await form.getByRole('combobox', { name: 'Authentication', exact: true }).selectOption(auth)
  if (auth === 'agent') {
    await form.getByLabel('Reconnect automatically').check()
    await form.getByLabel('First retry (s)').fill(delay)
  }
  await form.locator('button[type=submit]').click()
}
const connected = (page) => expect(page.locator('.panehead .connected')).toBeVisible()
const drop = (page) =>
  page.evaluate(() =>
    window.channels.onmessage({ event: 'error', data: { message: 'SSH transport: private-error-marker' } }),
  )
const calls = (page) => page.evaluate(() => window.calls)
const log = (page) => button(page, 'Connection log').click()
const retryNow = (page) => button(page, 'Reconnect now').click()

test('a scheduled retry protects the last tab and window until cancelled', async ({ page }) => {
  await connect(page)
  await connected(page)
  await drop(page)
  const tab = page.locator('.tabname')
  await expect(tab).toHaveAttribute('aria-description', 'Reconnecting')
  await expect(tab.locator('.reconnecting')).toBeVisible()
  await expect(page.locator('.panehead .reconnecting')).toBeVisible()
  const dialog = page.getByRole('dialog')
  await tab.click({ button: 'right' })
  await expect(dialog).toBeVisible()
  await expect(button(dialog, 'Restart session')).toHaveCount(0)
  await page.keyboard.press('Escape')
  await page.keyboard.press('Meta+k')
  await expect(dialog.getByRole('combobox')).toBeVisible()
  await expect(dialog.getByText('Restart session')).toHaveCount(0)
  await page.keyboard.press('Escape')
  await page.getByTitle(/^Close tab/).click()
  await expect(dialog).toContainText('Close session?')
  await button(dialog, 'Cancel').click()
  await page.evaluate(() => window.closeRequest())
  await expect(dialog).toContainText('Close window?')
  expect(await page.evaluate(() => window.destroyed)).toBeFalsy()
  await button(dialog, 'Cancel').click()
  await page.keyboard.press('Meta+Shift+Enter')
  await expect(page.locator('.toast')).toContainText('Already reconnecting')
  await button(page, 'Cancel').click({ timeout: 1500 })
  await expect(tab).toHaveAttribute('aria-description', 'Disconnected')
  await expect(tab.locator('.closed')).toBeVisible()
  await tab.click({ button: 'right' })
  await expect(button(dialog, 'Restart session')).toBeVisible()
  await page.keyboard.press('Escape')
  await page.evaluate(() => window.closeRequest())
  expect(await page.evaluate(() => window.destroyed)).toBe(true)
  expect((await calls(page)).filter((v) => v === 'ssh_connect_cmd')).toHaveLength(1)
})

test('an automatic retry keeps the background tab pending without moving focus', async ({ page }) => {
  await connect(page, 'ssh', 'agent', '1')
  await connected(page)
  await page.keyboard.press('Meta+t')
  const input = page.locator('.pane:visible .xterm-helper-textarea')
  await expect(input).toBeFocused()
  await page.evaluate(() => window.answers.push('wait'))
  await drop(page)
  const tab = page.locator('.tabname').first()
  await expect(tab).toHaveAttribute('title', /Reconnecting$/)
  await page.waitForFunction(() => !!window.finishLogin)
  await expect(tab).toHaveAttribute('aria-description', 'Reconnecting')
  await expect(input).toBeFocused()
  await page.evaluate(() => window.finishLogin())
  await expect(tab).toHaveAttribute('aria-description', 'Connected')
  await expect(page.locator('.tabname .connected')).toHaveCount(2)
  await expect(input).toBeFocused()
  expect((await calls(page)).filter((v) => v === 'ssh_connect_cmd')).toHaveLength(2)
})

test('retry now keeps the log in this tab and excludes identity, errors and terminal content', async ({
  page,
}, info) => {
  await connect(page)
  await connected(page)
  await page.evaluate(() =>
    window.channels.onmessage({ event: 'data', data: { data: 'private-output-marker' } }),
  )
  await drop(page)
  await expect(page.locator('.errline')).toContainText('60 s · 1/3')
  const language = page.locator('header select[data-language]')
  await language.selectOption('de')
  await expect(page.locator('.tabname')).toHaveAttribute(
    'aria-description',
    'Verbindung wird wiederhergestellt',
  )
  await language.selectOption('en')
  await retryNow(page)
  await connected(page)
  await log(page)
  const dialog = page.getByRole('dialog')
  await expect(dialog.locator('li span')).toHaveText([
    'Reconnected',
    'Reconnect attempt 1/3',
    'Reconnect in 60 s',
    'Transport connection lost',
    'Connected',
    'Connecting',
  ])
  await button(dialog, 'Copy log').click()
  await expect(dialog.getByRole('status')).toHaveText('Copied')
  const copy = await page.evaluate(() => window.copied)
  expect(copy).toContain('Reconnect attempt 1/3')
  expect(copy).not.toContain('private-')
  await expect(dialog).not.toContainText('private-')
  expect(await page.evaluate(() => JSON.stringify(localStorage))).not.toContain('Reconnect attempt')
  await page.keyboard.press('Escape')
  await language.selectOption('de')
  await button(page, 'Verbindungsprotokoll').click()
  await expect(dialog).toContainText('Verbindung wiederhergestellt')
  await expect(dialog).not.toContainText('Reconnected')
  await page.screenshot({ path: info.outputPath('log-de.png') })
  expect(
    await dialog.evaluate((el) => el.scrollHeight <= el.clientHeight && el.scrollWidth <= el.clientWidth),
  ).toBe(true)
  await page.keyboard.press('Escape')
  await page.keyboard.press('Meta+t')
  await expect(button(page, 'Verbindungsprotokoll')).toHaveCount(0)
  expect((await calls(page)).filter((v) => v === 'ssh_connect_cmd')).toHaveLength(2)
})

test('cancel during reservation releases the ticket without launching authentication', async ({ page }) => {
  await page.evaluate(() => {
    window.pauseReserve = true
  })
  await connect(page, 'sftp')
  await button(page, 'Cancel connection').click()
  await expect(page.locator('.errline')).toContainText('cancelled')
  await page.evaluate(() => window.finishReserve())
  await expect
    .poll(() => calls(page))
    .toEqual(['ssh_reserve', ['ssh_cancel_login', expect.stringMatching(/^pending-/)]])
  await log(page)
  await expect(page.getByRole('dialog')).toContainText('Connection attempt cancelled')
})

test('cancel a running reconnect, discard a late response and never restore tunnels', async ({ page }) => {
  await connect(page)
  await connected(page)
  await page.evaluate(() => window.answers.push('wait'))
  await drop(page)
  await retryNow(page)
  await expect(page.locator('.ssh-opening')).toContainText('1/3')
  await expect(page.locator('.tabname .reconnecting')).toBeVisible()
  await expect(button(page, 'Cancel connection')).toBeFocused()
  await page.keyboard.press('Meta+Shift+Enter')
  await expect(button(page, 'Cancel connection')).toBeVisible()
  await button(page, 'Cancel connection').click()
  await expect(page.locator('.errline')).toContainText('cancelled')
  await expect(page.locator('.tabname .closed')).toBeVisible()
  await page.evaluate(() => window.finishLogin())
  await expect.poll(() => calls(page)).toContainEqual(['ssh_disconnect', 'late'])
  const recorded = await calls(page)
  expect(recorded.filter((a) => a[0] === 'ssh_cancel_login')).toHaveLength(1)
  expect(recorded.filter((a) => a[0] === 'tunnel_restore')).toHaveLength(0)
  await expect(page.locator('.panehead .connected')).toHaveCount(0)
  await expect(button(page, 'Reconnect now')).toHaveCount(0)
  await log(page)
  await expect(page.getByRole('dialog')).not.toContainText('Reconnected')
})

test('retry limits apply to immediate retries and normal exit is never retried', async ({ page }) => {
  await connect(page, 'sftp')
  await connected(page)
  await page.evaluate(() => window.answers.push('drop', 'drop', 'drop'))
  await drop(page)
  for (let n = 0; n < 3; n++) {
    await expect(page.locator('.errline')).toContainText(60 * 2 ** n + ' s · ' + (n + 1) + '/3')
    await expect(page.locator('.tabname .reconnecting')).toBeVisible()
    await retryNow(page)
  }
  await expect(button(page, 'Reconnect')).toBeVisible()
  await expect(page.locator('.tabname .closed')).toBeVisible()
  expect((await calls(page)).filter((v) => v === 'ssh_connect_cmd')).toHaveLength(4)
  await log(page)
  await expect(page.getByRole('dialog')).toContainText('Retry limit reached')
  await expect(page.getByRole('dialog')).not.toContainText('private-')
  await page.keyboard.press('Escape')
  await button(page.getByRole('navigation'), 'Overview').click()
  await connect(page)
  await connected(page)
  await page.evaluate(() => window.channels.onmessage({ event: 'exit', data: { code: 12 } }))
  await expect(page.locator('.tabname .closed')).toHaveCount(2)
  await expect(button(page, 'Reconnect now')).toHaveCount(0)
  await log(page)
  await expect(page.getByRole('dialog')).toContainText('Session ended with exit code 12')
  await expect(page.getByRole('dialog')).not.toContainText('Retry limit reached')
})

test('host verification and interactive prompt metadata never record prompt text or answers', async ({
  page,
}) => {
  await page.evaluate(() =>
    window.answers.push(
      { host_key_status: 'Unknown', trust_target: 'destination', fingerprint: 'private-fingerprint' },
      'prompt',
    ),
  )
  await connect(page, 'ssh', 'interactive')
  await button(page, 'Trust and connect').click()
  await page.getByLabel('Prompt').fill('private-reply')
  await button(page, 'Send response').click()
  await connected(page)
  await log(page)
  const dialog = page.getByRole('dialog')
  await expect(dialog).toContainText('Check destination host key')
  await expect(dialog).toContainText('Host key accepted')
  await expect(dialog).toContainText('Authentication prompt received')
  await expect(dialog).not.toContainText('private-')
  await button(dialog, 'Copy log').click()
  expect(await page.evaluate(() => window.copied)).not.toContain('private-')
})

test('a new host key stops an immediate retry without prompting or entering credentials', async ({
  page,
}) => {
  await connect(page)
  await connected(page)
  await page.evaluate(() =>
    window.answers.push({
      host_key_status: 'Unknown',
      trust_target: 'destination',
      fingerprint: 'private-fingerprint',
    }),
  )
  await drop(page)
  await retryNow(page)
  await expect(page.locator('.errline')).toContainText('Verify the host key')
  await expect(page.locator('.tabname .closed')).toBeVisible()
  await expect(button(page, 'Trust and connect')).toHaveCount(0)
  await expect(button(page, 'Reconnect now')).toHaveCount(0)
  await log(page)
  await expect(page.getByRole('dialog')).toContainText('Host key review required')
  await expect(page.getByRole('dialog')).not.toContainText('private-')
})

test('X11 cancellation stays in the log and denied clipboard access shows no raw error', async ({ page }) => {
  await connect(page, 'x11')
  await connected(page)
  await drop(page)
  await button(page, 'Cancel').click()
  await expect(button(page, 'Reconnect')).toBeVisible()
  await page.evaluate(() => {
    navigator.clipboard.writeText = async () => {
      throw Error('private-denied-marker')
    }
  })
  await button(page, 'Connection log').press('Enter')
  const dialog = page.getByRole('dialog')
  await expect(dialog).toContainText('Automatic reconnect cancelled')
  await button(dialog, 'Copy log').press('Enter')
  await expect(dialog.getByRole('alert')).toHaveText('Could not copy the log.')
  await expect(dialog).not.toContainText('private-')
  await page.keyboard.press('Escape')
  await expect(button(page, 'Reconnect')).toBeVisible()
  expect((await calls(page)).filter((v) => v === 'ssh_connect_cmd')).toHaveLength(1)
})

test('Escape returns keyboard focus to the log button in the right split, even after disconnect', async ({
  page,
  browserName,
}) => {
  await connect(page)
  await connected(page)
  await page.keyboard.press('Meta+Shift+p')
  await page.locator('dialog button[type=submit]').click()
  const panes = page.locator('.pane:visible')
  await expect(panes.locator('.panehead .connected')).toHaveCount(2)
  const source = panes.nth(1)
  const trigger = button(source, 'Connection log')
  for (const disconnected of [false, true]) {
    if (disconnected) {
      await drop(page)
      await button(source, 'Cancel').click()
      await expect(button(source, 'Reconnect')).toBeVisible()
    }
    await trigger.press('Enter')
    const dialog = page.getByRole('dialog')
    await button(dialog, 'Copy log').press('Enter')
    await expect(dialog.getByRole('status')).toHaveText('Copied')
    await page.keyboard.press('Escape')
    await expect(dialog).toHaveCount(0)
    await expect(trigger).toBeFocused({ timeout: 1000 })
    await page.keyboard.press(browserName === 'webkit' ? 'Alt+Tab' : 'Tab')
    await expect(button(source, 'Linux status')).toBeFocused()
  }
})
