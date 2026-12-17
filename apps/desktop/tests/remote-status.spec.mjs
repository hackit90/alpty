import { expect, test } from '@playwright/test'

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    if (window !== parent) return
    window.isTauri = true
    window.requests = []
    window.writes = []
    let id = 1
    window.__TAURI_INTERNALS__ = {
      metadata: { currentWindow: { label: 'main' } },
      transformCallback: () => ++id,
      invoke: async (cmd, args) => {
        switch (cmd) {
          case 'session_list':
          case 'snippet_list':
          case 'tunnel_list':
          case 'sftp_list':
            return []
          case 'local_info':
            return { shell: 'zsh', hostname: 'localhost', username: 'alice', os: 'macOS' }
          case 'sftp_home':
            return '/home/alice'
          case 'ssh_connect_cmd':
            window.ssh = args.onEvent
            return { id: 'linux-1', host_key_status: 'KnownOk' }
          case 'ssh_write':
            window.writes.push(args.data)
            return
          case 'sftp_linux_status': {
            window.requests.push(args)
            if (window.fail) throw 'Remote error with private details'
            const snapshot = {
              load: [window.requests.length / 10, 0.32, 0.57],
              used_kib: 3670016,
              total_kib: 8388608,
              uptime_secs: 93602,
            }
            if (window.delay)
              return new Promise((resolve) => {
                window.complete = () => resolve(snapshot)
              })
            return snapshot
          }
          default:
            return null
        }
      },
    }
  })
  await page.goto('/')
})

const toggle = (page) => page.getByRole('button', { name: 'Linux status' })
const calls = (page) => page.evaluate(() => window.requests)

async function connect(page, protocol = 'ssh') {
  await page.getByLabel('Protocol', { exact: true }).selectOption(protocol)
  const destination = page.getByLabel('Connection target')
  await destination.fill('alice@linux.test')
  await destination.press('Enter')
  await page.getByLabel('Authentication').selectOption('agent')
  await page.locator('dialog button[type=submit]').click()
  await expect(page.locator('.panehead .connected')).toBeVisible()
  await page.clock.install()
}

test('Linux status is opt-in, polls only on screen and sends no shell input', async ({ page }) => {
  await connect(page)
  const bar = page.getByRole('group', { name: 'Linux status' })
  await page.clock.fastForward(30000)
  expect(await calls(page)).toEqual([])
  await toggle(page).click()
  await expect(bar).toContainText('0.10 0.32 0.57')
  await expect(bar).toContainText('3.5 GiB / 8 GiB')
  await expect(bar).toContainText('1d 2 h')
  await page.clock.fastForward(9000)
  expect(await calls(page)).toEqual([{ sshId: 'linux-1' }])
  await page.clock.fastForward(7000)
  await expect(bar).toContainText('0.20')
  await page.locator('.navlink[aria-label="Settings"]').click()
  await page.clock.fastForward(45000)
  expect(await calls(page)).toHaveLength(2)
  await page.locator('.tabname').click()
  await expect(bar).toContainText('0.30')
  await toggle(page).click()
  await expect(bar).toHaveCount(0)
  await page.clock.fastForward(45000)
  expect(await calls(page)).toHaveLength(3)
  expect(await page.evaluate(() => window.writes)).toEqual([])
})

test('a failed X11 status read clears stale data and waits for a manual retry', async ({ page }) => {
  await connect(page, 'x11')
  await toggle(page).click()
  const bar = page.locator('.remote-status')
  await expect(bar).toContainText('3.5 GiB')
  await page.evaluate(() => (window.fail = true))
  await page.clock.fastForward(16000)
  await expect(bar).toContainText('Linux status unavailable over SFTP')
  await expect(bar).not.toContainText('3.5 GiB')
  await expect(bar).not.toContainText('private details')
  await page.locator('header select[data-language]').selectOption('de')
  await expect(bar).toContainText('Linux-Status über SFTP nicht verfügbar')
  await page.clock.fastForward(45000)
  expect(await calls(page)).toHaveLength(2)
  await page.evaluate(() => (window.fail = false))
  await bar.getByRole('button', { name: 'Erneut versuchen' }).click()
  await expect(bar).toContainText('0.30')
  await expect(bar).toContainText('Laufzeit')
})

test('slow responses cannot queue up, reappear after hiding, or outlive the connection', async ({ page }) => {
  await connect(page)
  const bar = page.locator('.remote-status')
  await page.evaluate(() => (window.delay = true))
  await toggle(page).click()
  await expect(bar).toContainText('Reading Linux status')
  await page.clock.fastForward(45000)
  expect(await calls(page)).toHaveLength(1)
  const hide = (hidden) =>
    page.evaluate((value) => {
      Object.defineProperty(document, 'hidden', { value, configurable: true })
      document.dispatchEvent(new Event('visibilitychange'))
    }, hidden)
  await hide(true)
  await page.clock.fastForward(45000)
  await expect(bar).not.toContainText('0.10')
  expect(await calls(page)).toHaveLength(1)
  await hide(false)
  await page.clock.fastForward(20000)
  expect(await calls(page)).toHaveLength(1)
  await page.evaluate(() => {
    window.delay = false
    window.complete()
  })
  await expect(bar).toContainText('0.20')
  await hide(true)
  await expect(bar).not.toContainText('0.20')
  await page.clock.fastForward(45000)
  expect(await calls(page)).toHaveLength(2)
  await hide(false)
  await expect(bar).toContainText('0.30')
  await page.evaluate(() => window.ssh.onmessage({ event: 'exit', data: { code: 0 } }))
  await expect(bar).toHaveCount(0)
  await page.clock.fastForward(45000)
  expect(await calls(page)).toHaveLength(3)
})
