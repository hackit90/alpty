import { test, expect } from '@playwright/test'

// Exercise real React, xterm, focus and layout. All native events stay in this
// isolated page. No live servers, user files or credentials are required.
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    window.isTauri = true
    window.calls = []
    window.profiles = []
    let counter = 1
    window.__TAURI_INTERNALS__ = {
      metadata: { currentWindow: { label: 'main' } },
      transformCallback: () => ++counter,
      invoke: async (cmd, args) => {
        window.calls.push([cmd, args])
        switch (cmd) {
          case 'session_list':
            return [...window.profiles]
          case 'session_save':
            window.profiles = [...window.profiles.filter((p) => p.id !== args.profile.id), args.profile]
            return
          case 'session_delete':
            window.profiles = window.profiles.filter((p) => p.id !== args.id)
            return
          case 'local_info':
            return {
              shell: 'zsh',
              hostname: 'localhost',
              username: 'alice',
              os: 'macOS',
              arch: 'aarch64',
              home: '/Users/alice',
            }
          case 'app_version':
            return '0.2.0'
          case 'snippet_list':
          case 'serial_list_ports':
          case 'tunnel_list':
            return []
          case 'vault_exists':
          case 'vault_is_unlocked':
            return false
          case 'pty_spawn':
            return 'term-' + counter++
          case 'ssh_connect_cmd':
            if (!args.trustFingerprint)
              return { id: '', host_key_status: 'Unknown', fingerprint: 'SHA256:TEST' }
            if (args.onAuth) {
              await new Promise((resolve) => {
                window.finishAuth = resolve
                args.onAuth.onmessage({
                  requestId: 'r1',
                  name: 'Login',
                  instructions: '',
                  prompts: [{ prompt: 'Testcode', echo: false }],
                })
              })
            }
            return { id: 'native-ssh', host_key_status: 'NewTrusted', fingerprint: 'SHA256:TEST' }
          case 'ssh_auth_reply':
            window.finishAuth()
            return
          case 'sftp_home':
            return '/home/alice'
          case 'sftp_list':
            return [{ name: 'Documents', path: '/home/alice/Documents', is_dir: true }]
          case 'plugin:event|listen':
            return 1
          default:
            return null
        }
      },
    }
  })
  await page.goto('/')
  await expect(page.getByRole('heading', { name: 'Schnellverbindung' })).toBeVisible()
})
test('keyboard, panes, resizing and independent terminal lifetimes', async ({ page }) => {
  await page.keyboard.press('Meta+k')
  await expect(page.getByRole('searchbox')).toBeFocused()
  await page.keyboard.type('ssh')
  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await page.keyboard.press('Meta+t')
  await expect(page.locator('footer')).toContainText('1 aktive Sitzung')
  await page.keyboard.type('hello')
  await page.keyboard.press('Meta+d')
  await expect(page.locator('footer')).toContainText('2 aktive Sitzungen')
  await expect(page.locator('.pane:visible')).toHaveCount(2)
  await page.setViewportSize({ width: 900, height: 610 })
  await page.locator('.navlink').filter({ hasText: 'Netzwerk' }).click()
  await expect(page.locator('.pane:visible')).toHaveCount(0)
  await page.locator('.tabname').first().click()
  await expect(page.locator('.pane:visible')).toHaveCount(2)
  await page.keyboard.press('Meta+w')
  await page.locator('.redbtn').click()
  await expect(page.locator('footer')).toContainText('1 aktive Sitzung')
  const calls = await page.evaluate(() => window.calls)
  expect(calls.filter(([name]) => name === 'pty_kill')).toHaveLength(1)
  expect(calls.filter(([name]) => name === 'pty_spawn')).toHaveLength(2)
  expect(
    calls
      .filter(([name]) => name === 'pty_write')
      .map((c) => c[1].data)
      .join(''),
  ).toBe('hello')
  expect(
    calls.filter(([name]) => name === 'pty_resize').every((c) => c[1].cols > 0 && c[1].rows > 0),
  ).toBeTruthy()
})
test('store, find, favorite and delete profile without secrets', async ({ page }) => {
  await page.getByTitle('Neue SSH-Sitzung').click()
  await page.getByLabel('Host oder IP-Adresse').fill('host.test')
  await page.getByLabel('Benutzername').fill('alice')
  await page.getByPlaceholder('Nur für diese Verbindung').fill('sensitive-test')
  await page.getByLabel('Tags').fill('storage, nas')
  await page.getByLabel('Ordner').fill('Prod/Europe')
  await page.getByRole('button', { name: 'Speichern', exact: true }).click()
  await expect(page.locator('dialog')).toHaveCount(0)
  expect(await page.evaluate(() => JSON.stringify(window.profiles))).not.toContain('sensitive-test')
  await page.locator('.navlink[aria-label="Sitzungen"]').click()
  await page.getByRole('searchbox').fill('nas')
  await expect(page.locator('.sessionrow')).toHaveCount(1)
  await page.getByTitle('Zu Favoriten hinzufügen').click()
  await page.locator('.navlink[aria-label="Favoriten"]').click()
  await expect(page.locator('.sessionrow')).toHaveCount(1)
  await page.getByTitle('Sitzungsmenü').click()
  await page.getByRole('button', { name: 'Löschen' }).click()
  await page.locator('.redbtn').click()
  await expect(page.locator('.sessionrow')).toHaveCount(0)
})
test('host approval and interactive authentication precede the file browser', async ({ page }) => {
  await page.getByLabel('Verbindungsziel').fill('alice@host.test:2222')
  await page.getByLabel('Verbindungsziel').press('Enter')
  await page.getByLabel('Anmeldung').selectOption('interactive')
  await page.locator('dialog button[type=submit]').click()
  await expect(page.getByText('SHA256:TEST')).toBeVisible()
  await expect(page.locator('.files')).toHaveCount(0)
  await page.getByText('Vertrauen und verbinden').click()
  await page.getByLabel('Testcode').fill('12345')
  await page.getByText('Antwort senden').click()
  await expect(page.locator('.filelist')).toContainText('Documents')
  await expect(page.locator('footer')).toContainText('1 aktive Sitzung')
  const log = await page.evaluate(() => JSON.stringify(localStorage))
  expect(log).not.toContain('12345')
})
test('local cast replay', async ({ page }) => {
  await page.getByText('Aufnahmen', { exact: true }).click()
  await page.locator('input[type=file]').setInputFiles({
    name: 'example.cast',
    mimeType: 'text/plain',
    buffer: Buffer.from('{"version":2,"width":80,"height":24}\n[0.1,"o","OK"]\n'),
  })
  await page.getByTitle('Abspielen').click()
  await expect(page.locator('.xterm-rows')).toContainText('OK')
  const screen = await page.locator('.xterm-rows').elementHandle()
  await page.getByLabel('Farbschema wechseln').selectOption('paper')
  await expect(page.locator('.app')).toHaveAttribute('data-theme', 'paper')
  expect(await screen.evaluate((el) => el.isConnected)).toBe(true)
  await expect(page.locator('.xterm-rows')).toContainText('OK')
  const background = await page.locator('.cast-screen').evaluate((el) => getComputedStyle(el).backgroundColor)
  await expect(page.locator('.xterm-viewport')).toHaveCSS('background-color', background)
})

test('palette changes reach xterm without restarting an open shell', async ({ page }) => {
  const app = page.locator('.app')
  await expect(app).toHaveAttribute('data-theme', 'neon')
  await page.setViewportSize({ width: 900, height: 610 })
  await page.keyboard.press('Meta+t')
  await expect(page.locator('.termwrap .xterm-viewport')).toBeVisible()
  await page.locator('.navlink[aria-label="Einstellungen"]').click()
  const palettes = {
    Neon: 'neon',
    Graphit: 'dark',
    Polar: 'polar',
    Violett: 'violet',
    Amber: 'amber',
    Hell: 'light',
    Papier: 'paper',
  }
  const backgrounds = new Set()
  for (const [name, id] of Object.entries(palettes)) {
    const settings = page.locator('.settings')
    await settings.getByText(name, { exact: true }).click()
    await expect(settings.getByRole('radio', { name })).toBeChecked()
    await expect(app).toHaveAttribute('data-theme', id)
    const bg = await page.locator('.termwrap').evaluate((el) => getComputedStyle(el).backgroundColor)
    await expect(page.locator('.xterm-viewport')).toHaveCSS('background-color', bg)
    backgrounds.add(bg)
    const ratios = await app.evaluate((el) => {
      const luminance = (rgb) => {
        const [r, g, b] = rgb.match(/\d+/g).map((n) => {
          const c = Number(n) / 255
          return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
        })
        return r * 0.2126 + g * 0.7152 + b * 0.0722
      }
      const contrast = (text, surface) => {
        const a = luminance(getComputedStyle(text).color)
        const b = luminance(getComputedStyle(surface).backgroundColor)
        return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)
      }
      return {
        app: contrast(el, el),
        shell: contrast(el.querySelector('.xterm-rows'), el.querySelector('.termwrap')),
      }
    })
    expect(ratios.app, name + ' app').toBeGreaterThanOrEqual(4.5)
    expect(ratios.shell, name + ' shell').toBeGreaterThanOrEqual(4.5)
  }
  expect(backgrounds.size).toBeGreaterThan(1)
  expect(await page.locator('.workspace').evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
  await page.locator('.tabname').click()
  await expect(page.locator('.termwrap .xterm-viewport')).toBeVisible()
  const lifecycle = await page.evaluate(() => window.calls.map(([cmd]) => cmd))
  expect(lifecycle.filter((cmd) => cmd === 'pty_spawn')).toHaveLength(1)
  expect(lifecycle).not.toContain('pty_kill')
})

test('saved appearance survives reload and only System follows the OS', async ({ page }) => {
  const app = page.locator('.app')
  const settings = page.locator('.navlink[aria-label="Einstellungen"]')
  await settings.click()
  await page.locator('.settings').getByText('Amber', { exact: true }).click()
  await expect(app).toHaveAttribute('data-theme', 'amber')
  const missing = []
  page.on('response', (res) => {
    if (res.status() >= 400) missing.push(res.url())
  })
  await page.emulateMedia({ colorScheme: 'light' })
  await page.reload()
  await expect(app).toHaveAttribute('data-theme', 'amber')
  await settings.click()
  await page.locator('.settings').getByText('System', { exact: true }).click()
  await expect(app).toHaveClass(/light/)
  await page.emulateMedia({ colorScheme: 'dark' })
  await expect(app).not.toHaveClass(/light/)
  await page.emulateMedia({ colorScheme: 'light' })
  await expect(app).toHaveClass(/light/)
  expect(missing).toEqual([])
})

test('quick address, sorting and pinned navigation work at minimum size', async ({ page }) => {
  await page.setViewportSize({ width: 900, height: 610 })
  await page.evaluate(() => {
    localStorage.setItem('alpty.favorites', JSON.stringify(['old', 'missing']))
  })
  await page.reload()
  await expect(page.getByText('Schnellzugriff')).toHaveCount(0)
  await page.getByTitle('Neue SSH-Sitzung').click()
  await page.getByLabel('Host oder IP-Adresse').fill('alpha.test')
  await page.getByLabel('Benutzername').fill('alice')
  await page.getByRole('button', { name: 'Speichern', exact: true }).click()
  await page.locator('.navlink[aria-label="Übersicht"]').click()
  await page.locator('.session-head').getByText('Name').click()
  await expect(page.locator('.sessionrow').first()).toContainText('alpha.test')
  await page.getByTitle('Zu Favoriten hinzufügen').first().click()
  await expect(page.locator('.navlink[aria-label="Einstellungen"]')).toBeInViewport({ ratio: 1 })
  await page.locator('.session-head').getByText('Name').click()
  await expect(page.locator('.sessionrow').first()).toContainText('Lokales Terminal')
  await page.locator('.navlink[aria-label="Einstellungen"]').click()
  await page.keyboard.press('Meta+l')
  await expect(page.getByLabel('Verbindungsziel')).toBeFocused()
})
