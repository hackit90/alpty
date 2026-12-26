import { test as base, expect } from '@playwright/test'

const test = base.extend({ seedGerman: [true, { option: true }] })

// Exercise real React, xterm, focus and layout. All native events stay in this
// isolated page. No live servers, user files or credentials are required.
test.beforeEach(async ({ page, seedGerman }) => {
  if (seedGerman) {
    await page.addInitScript(() => {
      if (localStorage.getItem('alpty.language') === null)
        localStorage.setItem('alpty.language', JSON.stringify('de'))
    })
  }
  await page.addInitScript(() => {
    window.isTauri = true
    window.calls = []
    window.profiles = JSON.parse(sessionStorage.getItem('test-profiles') || '[]')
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
            return '0.8.1'
          case 'serial_open':
            return 'port-1'
          case 'snippet_list':
            return JSON.parse(sessionStorage.getItem('test-snippets') || '[]')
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
  await expect(
    page.getByRole('heading', { name: seedGerman ? 'Schnellverbindung' : 'Quick connect' }),
  ).toBeVisible()
})

test.describe('language', () => {
  // A German system locale must not override the default on a clean installation.
  test.use({ seedGerman: false, locale: 'de-CH' })

  test('first launch is English and the header switch preserves a connection target', async ({ page }) => {
    const language = page.locator('header select[data-language]')
    await expect(language).toHaveValue('en')
    await expect(language.locator('option[value=en]')).toHaveText('English')
    await expect(language.locator('option[value=de]')).toHaveText('Deutsch')
    await expect(page.getByTitle('New SSH session')).toBeVisible()
    await expect(page.locator('.navlink[aria-label="Sessions"]')).toBeVisible()
    const address = 'alice@lab.test:2222'
    await page.getByLabel('Connection target').fill(address)
    await language.selectOption('de')
    await expect(page.getByLabel('Verbindungsziel')).toHaveValue(address)
    await page.getByLabel('Verbindungsziel').press('Enter')
    const dialog = page.getByRole('dialog')
    await expect(dialog.getByLabel('Host oder IP-Adresse')).toHaveValue('lab.test')
    await expect(dialog.getByLabel('Benutzername')).toHaveValue('alice')
    await expect(dialog.getByLabel('Port', { exact: true })).toHaveValue('2222')
    await page.keyboard.press('Escape')
    await page.reload()
    await expect(page.getByRole('heading', { name: 'Schnellverbindung' })).toBeVisible()
    await expect(language).toHaveValue('de')
  })

  test('settings and header stay in sync while the same shell remains usable', async ({ page }) => {
    await page.setViewportSize({ width: 900, height: 610 })
    await page.keyboard.press('Meta+t')
    const screen = await page.locator('.termwrap .xterm-rows').elementHandle()
    await page.locator('.navlink[aria-label="Settings"]').click()
    const settings = page.locator('.settings select[data-language]')
    const header = page.locator('header select[data-language]')
    await expect(settings).toHaveValue('en')
    await settings.selectOption('de')
    await expect(header).toHaveValue('de')
    await expect(page.locator('.navlink[aria-label="Einstellungen"]')).toBeVisible()
    await expect(settings.locator('option[value=en]')).toHaveText('English')
    await expect(settings.locator('option[value=de]')).toHaveText('Deutsch')
    await header.selectOption('en')
    await expect(settings).toHaveValue('en')
    await page.locator('.tabname').click()
    expect(await screen.evaluate((el) => el.isConnected)).toBe(true)
    await expect(page.locator('.xterm-helper-textarea')).toBeFocused()
    await page.keyboard.type('ok')
    const calls = await page.evaluate(() => window.calls)
    expect(calls.filter(([cmd]) => cmd === 'pty_spawn')).toHaveLength(1)
    expect(calls.some(([cmd]) => cmd === 'pty_kill')).toBe(false)
    expect(
      calls
        .filter(([cmd]) => cmd === 'pty_write')
        .map(([, args]) => args.data)
        .join(''),
    ).toBe('ok')
  })
})

test('keyboard, panes, resizing and independent terminal lifetimes', async ({ page }) => {
  await page.keyboard.press('Meta+k')
  await expect(page.locator('dialog').getByRole('combobox')).toBeFocused()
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
  const language = page.locator('header select[data-language]')
  await language.selectOption('en')
  await expect(page.getByRole('heading', { name: 'Sessions', exact: true })).toBeVisible()
  await expect(page.getByRole('searchbox')).toHaveValue('nas')
  await expect(page.locator('.sessionrow')).toContainText('alice@host.test')
  await language.selectOption('de')
  await page.getByTitle('Zu Favoriten hinzufügen').click()
  await page.locator('.navlink[aria-label="Favoriten"]').click()
  await expect(page.locator('.sessionrow')).toHaveCount(1)
  await page.getByTitle('Sitzungsmenü').click()
  await page.getByRole('menuitem', { name: 'Löschen' }).click()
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

test('System follows a change between first render and listener registration', async ({ page }) => {
  await page.addInitScript(() => {
    const native = window.matchMedia.bind(window)
    let light = true
    window.matchMedia = (query) => {
      if (!query.includes('prefers-color-scheme')) return native(query)
      return {
        get matches() {
          return light
        },
        addEventListener() {
          // The change happened before a listener was present, so there is no event.
          light = false
        },
        removeEventListener() {},
      }
    }
  })
  await page.reload()
  await expect(page.locator('.app')).toHaveAttribute('data-theme', 'dark')
})

test('palette changes reach xterm without restarting an open shell', async ({ page }) => {
  const app = page.locator('.app')
  await page.emulateMedia({ colorScheme: 'dark' })
  await expect(app).toHaveAttribute('data-theme', 'dark')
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
    Fjord: 'fjord',
    Rose: 'rose',
    Kontrast: 'contrast',
    Eis: 'frost',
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

test.describe('import preview', () => {
  test.use({ seedGerman: false })
  const upload = async (page, preview) => {
    await page.evaluate((rows) => {
      const api = window.__TAURI_INTERNALS__
      const invoke = api.invoke
      api.invoke = async (cmd, args) => {
        if (cmd === 'import_sessions') return rows
        if (cmd === 'session_import_add') {
          window.imported = args.imported
          return args.imported.length
        }
        return invoke(cmd, args)
      }
    }, preview)
    await page.locator('dialog input[type=file]').setInputFiles({
      name: 'bookmarks.mxtsessions',
      mimeType: 'text/plain',
      buffer: Buffer.from('[Bookmarks]'),
    })
    await expect(page.locator('.import-rows li')).toHaveCount(preview.length)
  }
  const ssh = { name: 'Staging', icon_nr: 109, kind: { type: 'ssh', host: 'staging.example.org', port: 22 } }
  const skipped = {
    name: 'Unsupported',
    icon_nr: 0,
    kind: { type: 'unknown' },
    warnings: ['unsupported_protocol'],
  }
  const warning = {
    name: 'Bastion',
    folder: 'Infra',
    icon_nr: 109,
    kind: { type: 'ssh', username: 'alice', host: '2001:db8::1', port: 2222 },
    warnings: ['gateway', 'startup_command', 'identity_file'],
  }
  test('select all skips unsupported sessions and requires individual consent for omitted settings', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 900, height: 610 })
    await page.getByTitle('Import sessions').click()
    const dialog = page.getByRole('dialog')
    const submit = dialog.getByRole('button', { name: 'Import', exact: true })
    const rows = [
      ssh,
      warning,
      skipped,
      {
        name: 'Desktop',
        icon_nr: 0,
        kind: { type: 'vnc', host: 'desktop.example.org', port: 5900 },
        warnings: ['proxy', 'tls_tunnel'],
      },
      { ...ssh, name: 'Test', warnings: [] },
    ]
    await upload(page, rows)
    const selectAll = dialog.getByRole('checkbox', { name: 'Select all without warnings' })
    const session = (name) => dialog.getByRole('checkbox', { name })
    await expect(dialog.getByRole('status')).toContainText('2/4 selected')
    await expect(dialog.getByRole('status')).toContainText('1 skipped')
    await expect(
      dialog.getByRole('listitem').filter({ hasText: 'Unsupported protocol' }).getByRole('checkbox'),
    ).toHaveCount(0)
    await expect(dialog).toContainText('alice@[2001:db8::1]:2222')
    await expect(dialog).toContainText('connect directly without a gateway')
    await expect(dialog).toContainText('startup command')
    await expect(dialog).toContainText('key path')
    await expect(dialog).toContainText('proxy or TLS tunnel')
    await expect(selectAll).toBeChecked()
    await expect(session(/Bastion/)).not.toBeChecked()
    await expect(session(/Desktop/)).not.toBeChecked()
    await session(/Staging/).uncheck()
    await expect(selectAll).toHaveJSProperty('indeterminate', true)
    await dialog.getByRole('button', { name: 'Clear selection' }).click()
    await expect(submit).toBeDisabled()
    await selectAll.check()
    await expect(session(/Bastion/)).not.toBeChecked()
    await expect(session(/Desktop/)).not.toBeChecked()
    await session(/Bastion/).check()
    await selectAll.uncheck()
    await expect(session(/Bastion/)).toBeChecked()
    await session(/Staging/).check()
    await submit.click()
    await expect(dialog).toHaveCount(0)
    expect(await page.evaluate(() => window.imported)).toEqual([ssh, warning])
  })

  test('replacing the file clears earlier consent and unsupported records cannot be saved', async ({
    page,
  }) => {
    await page.locator('header select[data-language]').selectOption('de')
    await page.getByTitle('Sitzungen importieren').click()
    const dialog = page.getByRole('dialog')
    const submit = dialog.getByRole('button', { name: 'Importieren', exact: true })
    await upload(page, [warning])
    await expect(dialog).toContainText('Direktverbindung ohne Gateway')
    await expect(submit).toBeDisabled()
    await dialog.getByRole('checkbox', { name: /Bastion/ }).check()
    await expect(submit).toBeEnabled()
    await upload(page, [skipped])
    await expect(dialog).toContainText('Dieses Protokoll wird nicht unterstützt.')
    await expect(dialog.getByRole('checkbox')).toHaveCount(0)
    await expect(submit).toBeDisabled()
    await dialog.getByRole('button', { name: 'Abbrechen' }).click()
    await expect(dialog).toHaveCount(0)
    await page.getByTitle('Sitzungen importieren').click()
    await expect(dialog.locator('.import-preview')).toHaveCount(0)
    await expect(submit).toBeDisabled()
    expect(await page.evaluate(() => window.imported)).toBeUndefined()
  })
})

test('quick connect keeps the invalid target and translates the alert immediately', async ({ page }) => {
  const address = page.getByLabel('Verbindungsziel')
  await address.fill('host.test:65536')
  await address.press('Enter')
  await expect(page.getByRole('alert')).toContainText('Der Port')
  await page.locator('header select[data-language]').selectOption('en')
  await expect(page.getByRole('alert')).toContainText('Port must be between')
  const target = page.getByLabel('Connection target')
  await expect(target).toHaveValue('host.test:65536')
  await target.fill('host.test:22')
  await expect(page.getByRole('alert')).toHaveCount(0)
})

test('switching languages updates split titles, local history and inline validation', async ({ page }) => {
  const switcher = page.locator('header select[data-language]')
  await page.keyboard.press('Meta+t')
  await page.keyboard.press('Meta+d')
  await expect(page.locator('.tabname')).toHaveCount(2)
  await switcher.selectOption('en')
  await expect(page.locator('html')).toHaveAttribute('lang', 'en')
  await expect(page.locator('.tabname').last()).toHaveText('Local terminal 2')
  await expect(page.getByTitle('Close tab · Local terminal 2')).toBeVisible()
  await expect(page.getByLabel('Terminal input', { exact: true })).toHaveCount(2)
  await page.locator('.navlink[aria-label="History"]').click()
  await expect(page.locator('.sessionrow').first()).toContainText('Local terminal')
  await page.locator('.navlink[aria-label="Network"]').click()
  const target = page.locator('.workspace input').first()
  await target.fill('two hosts')
  await target.press('Enter')
  await expect(page.getByRole('alert')).toContainText('single hostname')
  await switcher.selectOption('de')
  await expect(page.getByRole('alert')).toContainText('einzelnen Hostnamen')
  await expect(page.locator('html')).toHaveAttribute('lang', 'de')
  await expect(page.locator('.tabname').last()).toHaveText('Lokales Terminal 2')
  await expect(page.getByLabel('Terminaleingabe', { exact: true })).toHaveCount(2)
})

test('spelled-out Windows shortcuts fit the sidebar in both languages', async ({ page }) => {
  await page.addInitScript(() => Object.defineProperty(navigator, 'platform', { value: 'Win32' }))
  await page.reload()
  await page.evaluate(() => document.fonts.ready)
  for (const locale of ['de', 'en']) {
    await page.locator('header select[data-language]').selectOption(locale)
    const shortcut = page.locator('.newsession kbd')
    await expect(shortcut).toHaveText('Ctrl+N')
    for (const width of [900, 1011, 1151, 1320]) {
      await page.setViewportSize({ width, height: 610 })
      const inset = await shortcut.evaluate(
        (el) => el.parentElement.getBoundingClientRect().right - el.getBoundingClientRect().right,
      )
      expect(inset, locale + ' at ' + width).toBeGreaterThanOrEqual(5)
    }
    await page.keyboard.press('Control+l')
    await expect(page.locator('#quick')).toBeFocused()
  }
})

test.describe('Alpine Ty keyboard workflows', () => {
  test.use({ seedGerman: false })
  test('brand, shortcut finder, palette navigation and new SSH session', async ({ page }) => {
    await expect(page).toHaveTitle('Alpine Ty')
    await expect(page.locator('.logo')).toHaveText('Alpine Ty')
    expect(await page.locator('.logo img').evaluate((el) => el.complete && el.naturalWidth > 0)).toBeTruthy()
    await page.keyboard.press('Meta+Shift+h')
    const dialog = page.getByRole('dialog')
    await expect(dialog).toHaveAccessibleName('Keyboard shortcuts')
    const filter = dialog.getByRole('searchbox')
    await expect(filter).toBeFocused()
    await filter.fill('Cmd+Shift+J')
    await expect(dialog.locator('.key-row')).toHaveText('New SSH session⌘⇧J')
    await filter.fill('Ctrl+Tab')
    await expect(dialog.locator('.key-row')).toHaveText('Next tab⌃Tab')
    await filter.fill('sftp')
    await expect(dialog.locator('.key-row')).toHaveCount(1)
    await expect(dialog.locator('kbd')).toHaveText('⌘⇧E')
    await page.keyboard.press('Meta+t')
    expect(await page.locator('.tabname').count()).toBe(0)
    await page.keyboard.press('Escape')
    await page.keyboard.press('Meta+k')
    const combo = dialog.getByRole('combobox')
    await expect(combo).toBeFocused()
    await combo.press('ArrowDown')
    await expect(combo).toHaveAttribute('aria-activedescendant', 'choice-1')
    await expect(dialog.getByRole('option').nth(1)).toHaveAttribute('aria-selected', 'true')
    await combo.fill('new ssh')
    await combo.press('Enter')
    await expect(dialog.getByLabel('Host or IP address')).toBeFocused()
    await page.keyboard.press('Escape')
    await page.keyboard.press('Meta+Shift+j')
    await expect(dialog.getByLabel('Host or IP address')).toBeFocused()
  })
  test('tab navigation, rename, repeated search and terminal controls', async ({ page }) => {
    await page.keyboard.press('Meta+t')
    await expect(page.getByLabel('Terminal input')).toBeFocused()
    await page.keyboard.press('Meta+Shift+r')
    const rename = page.getByRole('dialog', { name: 'Rename tab' })
    await rename.locator('input').fill('Console A')
    await rename.locator('input').press('Enter')
    await expect(page.locator('.tabname')).toHaveText('Console A')
    await page.keyboard.press('Meta+t')
    await expect(page.locator('.tabname')).toHaveCount(2)
    await page.keyboard.press('Control+Tab')
    await expect(page.locator('.tabname[aria-current=page]')).toHaveText('Console A')
    await page.keyboard.press('Control+Shift+Tab')
    await expect(page.locator('.tabname[aria-current=page]')).toHaveText('Local terminal 2')
    await page.keyboard.press('Meta+1')
    await expect(page.locator('.tabname[aria-current=page]')).toHaveText('Console A')
    await page.keyboard.press('Meta+f')
    const find = page.locator('.find input')
    await find.fill('find me')
    await find.press('Meta+f')
    await expect.poll(() => find.evaluate((el) => el.selectionEnd - el.selectionStart)).toBe(7)
    await page.locator('.tabname').last().click()
    await page.locator('.tabname').first().click()
    await expect(find).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(page.locator('.pane:visible .xterm-helper-textarea')).toBeFocused()
    await page.keyboard.press('Meta+Shift+s')
    await expect(page.getByRole('dialog', { name: 'Split view' })).toBeVisible()
    await page.keyboard.press('Escape')
    await page.keyboard.press('Meta+Shift+m')
    await expect(page.getByRole('dialog', { name: 'Send to multiple terminals' })).toBeVisible()
    await page.keyboard.press('Escape')
    await page.keyboard.press('Meta+Shift+o')
    await expect(page.getByRole('dialog', { name: 'Paste into terminal' })).toBeVisible()
    expect(await page.evaluate(() => window.calls.filter((c) => c[0] === 'pty_write'))).toHaveLength(0)
  })
  test('Linux switches tabs with Ctrl+Shift+arrows and leaves text selection in the editor', async ({
    page,
  }) => {
    await page.addInitScript(() => Object.defineProperty(navigator, 'platform', { value: 'Linux x86_64' }))
    await page.reload()
    await expect(page.locator('footer')).toContainText('v0.8.1')
    await page.keyboard.press('Control+t')
    const shell = page.locator('.pane:visible .xterm-helper-textarea')
    await expect(shell).toBeFocused()
    await page.keyboard.press('Control+Shift+ArrowLeft')
    await page.keyboard.press('Control+Shift+ArrowRight')
    await page.keyboard.press('Control+Shift+t')
    const tabs = page.locator('.tabname')
    await expect(tabs.nth(1)).toHaveAttribute('aria-current', 'page')
    await expect(shell).toBeFocused()
    await page.keyboard.press('Control+Shift+t')
    await expect(tabs.nth(2)).toHaveAttribute('aria-current', 'page')
    await expect(shell).toBeFocused()
    await page.keyboard.press('Control+Shift+ArrowLeft')
    await expect(tabs.nth(1)).toHaveAttribute('aria-current', 'page')
    await page.keyboard.press('Control+Shift+ArrowRight')
    await expect(tabs.nth(2)).toHaveAttribute('aria-current', 'page')
    await page.keyboard.press('Control+Shift+f')
    const find = page.locator('.find input')
    await find.fill('one two')
    await find.press('End')
    await find.press('Control+Shift+ArrowLeft')
    await expect(find).toBeFocused()
    expect(await find.evaluate((el) => el.selectionEnd - el.selectionStart)).toBeGreaterThan(0)
    await expect(tabs.nth(2)).toHaveAttribute('aria-current', 'page')
    await find.press('Escape')
    await page.keyboard.press('Control+Shift+h')
    await page.getByLabel('Filter shortcuts').fill('Ctrl+Shift+Right')
    const row = page.locator('.key-row')
    await expect(row).toHaveCount(1)
    await expect(row).toContainText('Next tab')
    await expect(row.locator('kbd')).toHaveText(['Ctrl+Tab', 'Ctrl+Shift+→'])
    await page.keyboard.press('Escape')
    await page.keyboard.press('Control+Shift+l')
    const quick = page.locator('#quick')
    await expect(quick).toBeFocused()
    await quick.fill('one two')
    await quick.press('End')
    await quick.press('Control+Shift+ArrowLeft')
    await expect(quick).toBeFocused()
    expect(await quick.evaluate((el) => el.selectionEnd - el.selectionStart)).toBeGreaterThan(0)
    expect(await page.evaluate(() => window.calls.filter(([name]) => name === 'pty_write'))).toEqual([])
  })
  test('Windows keeps shell control sequences, guards composition, and uses Shift for shortcuts', async ({
    page,
  }) => {
    await page.addInitScript(() => Object.defineProperty(navigator, 'platform', { value: 'Win32' }))
    await page.reload()
    // The load event can precede React's mount effects (including keyboard bindings).
    await expect(page.locator('footer')).toContainText('v0.8.1')
    await page.keyboard.press('Control+t')
    const shell = page.locator('.xterm-helper-textarea')
    await expect(shell).toBeFocused()
    for (const k of ['l', 'b', 'k', 't', 'd', 'w']) await shell.press('Control+' + k)
    await expect
      .poll(() =>
        page.evaluate(() =>
          window.calls
            .filter(([c]) => c === 'pty_write')
            .map((c) => c[1].data)
            .join(''),
        ),
      )
      .toBe('\x0c\x02\x0b\x14\x04\x17')
    await shell.evaluate((el) => {
      for (const opts of [{ isComposing: true }, { repeat: true }, { altKey: true }]) {
        el.dispatchEvent(
          new KeyboardEvent('keydown', {
            key: 'T',
            code: 'KeyT',
            ctrlKey: true,
            shiftKey: true,
            bubbles: true,
            cancelable: true,
            ...opts,
          }),
        )
      }
    })
    await expect(page.locator('.tabname')).toHaveCount(1)
    await page.keyboard.press('Control+Shift+h')
    await expect(page.getByRole('dialog').getByText('Ctrl+Shift+T', { exact: true })).toBeVisible()
    await page.keyboard.press('Escape')
    await page.keyboard.press('Control+Shift+d')
    await expect(page.locator('.pane:visible')).toHaveCount(2)
    await page.keyboard.press('Control+Shift+1')
    await expect(page.locator('.tabname').first()).toHaveAttribute('aria-current', 'page')
    await page.keyboard.press('Control+Shift+l')
    await expect(page.locator('#quick')).toBeFocused()
  })
  test('keyboard actions leave SSH challenges in control and toggle files after sign-in', async ({
    page,
  }) => {
    await page.getByLabel('Connection target').fill('alex@test.example')
    await page.getByLabel('Connection target').press('Enter')
    await page.getByLabel('Authentication').selectOption('interactive')
    await page.locator('dialog button[type=submit]').click()
    await page.getByText('Trust and connect').click()
    const answer = page.getByLabel('Testcode')
    await expect(answer).toBeFocused()
    await answer.press('Meta+t')
    await expect(page.locator('.tabname')).toHaveCount(1)
    await page.getByRole('button', { name: 'Open local terminal', exact: true }).click()
    await page.locator('.tabname').first().click()
    await expect(answer).toBeFocused()
    await answer.fill('test-token')
    await answer.press('Enter')
    await expect(page.locator('.files')).toBeVisible()
    await page.keyboard.press('Meta+Shift+e')
    await expect(page.locator('.files')).toHaveCount(0)
    await page.keyboard.press('Meta+Shift+e')
    await expect(page.locator('.files')).toBeVisible()
  })
  test('title bar remains disjoint with long German labels at intermediate widths', async ({ page }) => {
    await page.locator('header select[data-language]').selectOption('de')
    await page.locator('.theme-switch:not(.language-switch) select').selectOption('dark')
    for (const width of [900, 1011, 1141, 1151, 1320]) {
      await page.setViewportSize({ width, height: 610 })
      expect(
        await page.locator('header').evaluate((el) => {
          const items = [...el.children].map((c) => c.getBoundingClientRect())
          return items.every((b, i) => b.right <= innerWidth + 1 && (i === 0 || items[i - 1].right <= b.left))
        }),
        String(width),
      ).toBe(true)
    }
  })
})

test.describe('Workspace protection and identity', () => {
  test.use({ seedGerman: false })
  const paste = (page, text) =>
    page.locator('.pane:visible .xterm-helper-textarea').evaluate((el, value) => {
      const clipboardData = new DataTransfer()
      clipboardData.setData('text/plain', value)
      el.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }))
    }, text)
  const writes = (page) =>
    page.evaluate(() =>
      window.calls
        .filter(([cmd]) => cmd === 'pty_write' || cmd === 'macro_write')
        .map(([, args]) => args.data),
    )
  test('single-line text pastes normally, hidden characters and trailing newlines need an explicit decision', async ({
    page,
  }) => {
    await page.keyboard.press('Meta+t')
    await expect(page.getByLabel('Terminal input')).toBeFocused()
    await paste(page, 'hello')
    await expect.poll(() => writes(page)).toEqual(['hello'])
    await paste(page, 'one\ntwo\n')
    const review = page.getByRole('dialog', { name: 'Review paste' })
    await expect(review.getByRole('button', { name: 'Cancel' })).toBeFocused()
    await expect(review.locator('pre')).toContainText('one↵')
    await page.keyboard.press('Enter')
    await expect(review).toHaveCount(0)
    await paste(page, 'abc\u202e\u001b')
    await expect(review.locator('pre')).toContainText('⟨U+202E⟩⟨U+001B⟩')
    await page.keyboard.press('Escape')
    expect(await writes(page)).toEqual(['hello'])
    await paste(page, 'echo test\n')
    await review.getByRole('button', { name: 'Paste', exact: true }).click()
    await expect.poll(() => writes(page)).toEqual(['hello', 'echo test\r'])
    await paste(page, 'stale\n')
    await expect(review).toBeVisible()
    await page.evaluate(() =>
      window.calls
        .find(([cmd]) => cmd === 'pty_spawn')[1]
        .onEvent.onmessage({ event: 'exit', data: { code: 0 } }),
    )
    await expect(review).toHaveCount(0)
    expect(await writes(page)).toEqual(['hello', 'echo test\r'])
    expect(await page.evaluate(() => JSON.stringify(localStorage))).not.toContain('echo test')
  })
  test('duplicate opens a fresh tab, activity clears on viewing, and sending shows actual targets', async ({
    page,
  }) => {
    await page.keyboard.press('Meta+t')
    await expect(page.getByLabel('Terminal input')).toBeFocused()
    await page.keyboard.press('Meta+Shift+u')
    await expect(page.locator('.tabname')).toHaveCount(2)
    await page.evaluate(() =>
      window.calls
        .find(([cmd]) => cmd === 'pty_spawn')[1]
        .onEvent.onmessage({ event: 'data', data: { data: 'updated' } }),
    )
    const indicator = page.getByLabel('New output', { exact: true })
    await expect(indicator).toBeVisible()
    await page.locator('.tabname').first().click()
    await expect(indicator).toHaveCount(0)
    await page.keyboard.press('Meta+Shift+m')
    const dialog = page.getByRole('dialog')
    for (const input of await dialog.locator('.picklist input').all()) await input.check()
    await dialog.getByRole('textbox').fill('example')
    await dialog.getByLabel('Press Enter after sending').check()
    await dialog.getByText('Review input').click()
    await expect(dialog.getByRole('listitem')).toHaveCount(2)
    await expect(dialog.locator('pre')).toHaveText('example↵')
    expect(await writes(page)).toEqual([])
    await dialog.getByRole('button', { name: 'Send to 2 terminals' }).click()
    await expect.poll(() => writes(page)).toEqual(['example\r', 'example\r'])
  })
  test('all header marks render, persist across language changes and restore to original', async ({
    page,
  }) => {
    await page.keyboard.press('Meta+,')
    const marks = page.getByRole('group', { name: 'Header logo' })
    await expect(marks.getByRole('radio')).toHaveCount(6)
    for (const name of ['Ascent', 'Glacier', 'Signal', 'Dusk', 'Traverse']) {
      await marks.getByText(name, { exact: true }).click()
      await expect(marks.getByRole('radio', { name })).toBeChecked()
      await expect(marks.locator('label svg')).toHaveCount(1)
      await expect(marks.locator('label:has(:checked) svg')).toBeVisible()
      await expect(page.locator('.logo img')).toHaveAttribute('src', '/marks/' + name.toLowerCase() + '.svg')
      await page.locator('.logo img').evaluate((el) => el.decode())
    }
    await page.reload()
    await expect(page.locator('.logo img')).toHaveAttribute('src', '/marks/traverse.svg')
    await page.locator('header select[data-language]').selectOption('de')
    await page.keyboard.press('Meta+,')
    await page.getByRole('group', { name: 'Logo in der Kopfleiste' }).getByText('Original').click()
    await expect(page.locator('.logo img')).toHaveAttribute('src', '/mark.svg')
  })
})

test.describe('Interrupted multi-session input', () => {
  test.use({ seedGerman: false })
  test('a later write failure leaves only unattempted targets selected', async ({ page }) => {
    await page.evaluate(() => {
      const invoke = window.__TAURI_INTERNALS__.invoke
      let writes = 0
      window.__TAURI_INTERNALS__.invoke = async (cmd, ...args) => {
        if (cmd === 'macro_write' && ++writes === 2) throw 'write failed'
        return invoke(cmd, ...args)
      }
    })
    for (let n = 1; n <= 3; n++) {
      await page.keyboard.press('Meta+t')
      await expect(page.locator('.panehead .connected')).toHaveCount(n)
    }
    await page.keyboard.press('Meta+Shift+m')
    const dialog = page.getByRole('dialog')
    for (const input of await dialog.locator('.picklist input').all()) await input.check()
    await dialog.getByRole('textbox').fill('example')
    await dialog.getByText('Review input').click()
    await dialog.getByRole('button', { name: 'Send to 3 terminals' }).click()
    await expect(dialog.getByRole('alert')).toContainText('Sent to 1 of 3')
    const status = dialog.getByRole('listitem')
    await expect(status.nth(0)).toContainText('Sent')
    await expect(status.nth(1)).toContainText('Unconfirmed')
    await expect(status.nth(2)).toContainText('Not sent')
    await expect(dialog.locator('.picklist input:checked')).toHaveCount(1)
    await dialog.getByText('Review input').click()
    await expect(dialog.getByRole('listitem')).toContainText('Local terminal 3')
    await dialog.getByRole('button', { name: 'Send to 1 terminal' }).click()
    await expect(dialog).toHaveCount(0)
    expect(
      await page.evaluate(
        () => new Set(window.calls.filter(([name]) => name === 'macro_write').map(([, a]) => a.id)).size,
      ),
    ).toBe(2)
  })
})

test.describe('Saved workspace', () => {
  test.use({ seedGerman: false })
  test('restores only offline tabs and keeps the selected layout, label and order', async ({ page }) => {
    await page.locator('nav [aria-label=Settings],aside [aria-label=Settings]').first().click()
    await page.getByLabel('Restore tabs and layout on startup', { exact: false }).check()
    await page.getByRole('heading', { name: 'Settings' }).click()
    await page.keyboard.press('Meta+t')
    await page.keyboard.press('Meta+d')
    const tabs = page.locator('.tabname')
    await expect(tabs).toHaveCount(2)
    await tabs.last().click({ button: 'right' })
    await page.getByRole('button', { name: 'Blue', exact: true }).click()
    await tabs.last().press('Shift+F10')
    await page.getByRole('button', { name: 'Move left' }).click()
    await expect(tabs.first()).toContainText('Local terminal 2')
    await page.keyboard.press('Meta+Shift+s')
    await page.getByRole('button', { name: 'Stacked' }).click()
    await page.getByRole('button', { name: 'Apply' }).click()
    await expect
      .poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('alpty.workspace')).layout))
      .toBe('stack')
    await page.reload()
    await expect(tabs).toHaveCount(2)
    expect(
      await page.evaluate(() =>
        window.calls.filter(([cmd]) =>
          ['pty_spawn', 'ssh_connect_cmd', 'rdp_open', 'serial_open'].includes(cmd),
        ),
      ),
    ).toEqual([])
    await tabs.first().click()
    await expect(tabs.first().locator('.tab-label')).toBeVisible()
    await expect(page.locator('.restored')).toHaveCount(2)
    const [a, b] = await page
      .locator('.restored')
      .evaluateAll((nodes) => nodes.map((el) => el.getBoundingClientRect().top))
    expect(b).toBeGreaterThan(a)
    await page.locator('.restored button').first().click()
    await expect(page.locator('.pane .xterm-helper-textarea')).toHaveCount(1)
    await expect(page.locator('.restored')).toHaveCount(1)
    await expect(tabs.first()).toContainText('Local terminal 2')
    expect(await page.evaluate(() => JSON.stringify(localStorage.getItem('alpty.workspace')))).not.toMatch(
      /credentials|backendId|password|host|username|vault/,
    )
  })
})

test.describe('Reviewed actions', () => {
  test.use({ seedGerman: false })
  test('serial settings go to the native port and Break needs explicit confirmation', async ({ page }) => {
    await page.getByTitle('New SSH session').click()
    const dialog = page.locator('dialog')
    await dialog.getByRole('button', { name: 'Serial', exact: true }).click()
    await dialog.getByLabel('Device').fill('COM5')
    await dialog.getByLabel('Send Enter as').selectOption('crlf')
    await dialog.locator('button[type=submit]').click()
    await page.getByTitle('Send break').click()
    expect(await page.evaluate(() => window.calls.find(([c]) => c === 'serial_open')[1].config.eol)).toBe(
      'crlf',
    )
    expect(await page.evaluate(() => window.calls.some(([c]) => c === 'serial_break'))).toBe(false)
    await dialog.getByRole('button', { name: 'Send break' }).click()
    await expect
      .poll(() => page.evaluate(() => window.calls.find(([c]) => c === 'serial_break')?.[1]?.id))
      .toBe('port-1')
  })
  test('offline tabs use edited profiles and disappear after deletion', async ({ page }) => {
    await page.evaluate(() => {
      sessionStorage.setItem(
        'test-profiles',
        JSON.stringify([
          {
            id: 'r1',
            name: 'Lab',
            tags: [],
            icon_nr: 0,
            session: { type: 'ssh', host: 'one.example', port: 22, username: 'alice', auth_kind: 'agent' },
          },
        ]),
      )
    })
    // Seed the new document before React starts. On the old page, restoration
    // is still disabled and its initial effects can clear an injected layout.
    await page.addInitScript(() => {
      localStorage.setItem(
        'alpty.settings',
        JSON.stringify({ ...JSON.parse(localStorage.getItem('alpty.settings')), restore: true }),
      )
      localStorage.setItem('alpty.workspace', JSON.stringify({ tabs: [{ profile: 'r1', active: true }] }))
    })
    await page.reload()
    await expect(page.locator('.tabname')).toHaveCount(1)
    const menu = async (name) => {
      await page.locator('.navlink[aria-label=Sessions]').click()
      await page.locator('.sessionmain').filter({ hasText: 'Lab' }).first().click({ button: 'right' })
      await page.getByRole('menuitem', { name, exact: true }).click()
    }
    await menu('Edit')
    await page.locator('dialog').getByLabel('Host or IP address').fill('two.example')
    await page.getByRole('button', { name: 'Save', exact: true }).click()
    await page.locator('.tabname').click()
    await expect(page.locator('.restored')).toContainText('two.example')
    await menu('Delete')
    await page.locator('dialog .redbtn').click()
    await expect(page.locator('.tabname')).toHaveCount(0)
    expect(await page.evaluate(() => window.calls.some(([c]) => c === 'ssh_connect_cmd'))).toBe(false)
  })
})

test('Snippet parameters use the reviewed text once without persistence', async ({ page }) => {
  await page.evaluate(() =>
    sessionStorage.setItem(
      'test-snippets',
      JSON.stringify([{ id: 's1', name: 'Project folder', folder: 'Quick', content: 'cd %project%' }]),
    ),
  )
  await page.reload()
  await expect(page.locator('footer')).toContainText('v0.8.1')
  await page.keyboard.press('Meta+t')
  await expect(page.locator('.xterm-helper-textarea')).toBeFocused()
  await page.keyboard.press('Meta+Shift+o')
  await page.getByTitle('In aktives Terminal einfügen').click()
  await page.getByLabel('%project%').fill('project-123')
  await expect(page.locator('.paste-preview')).toHaveText('cd project-123')
  await page.getByRole('dialog').getByRole('button', { name: 'Ins Terminal einfügen' }).click()
  await expect
    .poll(() =>
      page.evaluate(() =>
        window.calls
          .filter(([c]) => c === 'pty_write')
          .map(([, args]) => args.data)
          .join(''),
      ),
    )
    .toBe('cd project-123')
  expect(await page.evaluate(() => JSON.stringify(localStorage))).not.toContain('project-123')
})

test.describe('Reviewed broadcast', () => {
  test.use({ seedGerman: false, viewport: { width: 900, height: 610 } })
  test.beforeEach(async ({ page }) => {
    // The first render precedes the effect that installs keyboard shortcuts.
    await expect(page.locator('footer')).toContainText('v0.8.1')
  })
  const writes = (page) =>
    page.evaluate(() =>
      window.calls.filter(([cmd]) => cmd === 'macro_write' || cmd === 'pty_write').map(([, args]) => args),
    )
  const openTargets = async (page) => {
    await page.evaluate(() => {
      const invoke = window.__TAURI_INTERNALS__.invoke
      window.terminalIds = []
      window.__TAURI_INTERNALS__.invoke = async (cmd, ...args) => {
        const result = await invoke(cmd, ...args)
        if (cmd === 'pty_spawn') window.terminalIds.push(result)
        return result
      }
    })
    for (const [index, key] of ['Meta+t', 'Meta+t', 'Meta+d'].entries()) {
      await page.keyboard.press(key)
      await expect(page.locator('.panehead .connected')).toHaveCount(index + 1)
    }
    await page.keyboard.press('Meta+Shift+m')
    const dialog = page.getByRole('dialog')
    await expect(dialog.locator('.picklist input')).toHaveCount(3)
    return dialog
  }
  const button = (dialog, name) => dialog.getByRole('button', { name, exact: true })
  const disconnect = (page, index) =>
    page.evaluate((n) => {
      window.calls
        .filter(([cmd]) => cmd === 'pty_spawn')
        [n][1].onEvent.onmessage({ event: 'exit', data: { code: 0 } })
    }, index)

  test('a double click or held Enter cannot turn review into a send', async ({ page, browserName }) => {
    await page.keyboard.press('Meta+t')
    await expect(page.getByLabel('Terminal input')).toBeFocused()
    await page.keyboard.press('Meta+Shift+m')
    const dialog = page.getByRole('dialog')
    await button(dialog, 'All').click()
    await dialog.getByRole('textbox').fill('hostname')
    await dialog.getByLabel('Press Enter after sending').check()
    // At 900 × 610 the new confirmation button sits under the pointer.
    await button(dialog, 'Review input').dblclick({ delay: 20 })
    expect(await writes(page)).toEqual([])
    const send = button(dialog, 'Send to 1 terminal')
    await expect(send).toBeVisible()
    await button(dialog, 'Back').click()
    await dialog.getByRole('textbox').focus()
    await page.keyboard.down('Enter')
    await expect(button(dialog, 'Back')).toBeFocused()
    await page.keyboard.down('Enter')
    await expect(button(dialog, 'Back')).toBeFocused()
    // macOS WebKit uses Option+Tab to include buttons with standard keyboard navigation.
    await page.keyboard.press(browserName === 'webkit' ? 'Alt+Tab' : 'Tab')
    await expect(send).toBeFocused()
    await page.keyboard.down('Enter')
    await page.keyboard.up('Enter')
    expect(await writes(page)).toEqual([])
    await page.keyboard.press('Enter')
    await expect(dialog).toHaveCount(0)
    expect((await writes(page)).map((w) => w.data)).toEqual(['hostname\r'])
  })

  test('visible targets receive the exact text once, keeping them resets Enter and requires new review', async ({
    page,
  }) => {
    const dialog = await openTargets(page)
    const ids = await page.evaluate(() => window.terminalIds)
    await expect(dialog.getByText('Background', { exact: true })).toHaveCount(1)
    await button(dialog, 'All').click()
    await expect(dialog.locator('.picklist input:checked')).toHaveCount(3)
    await button(dialog, 'None').click()
    await expect(dialog.locator('.picklist input:checked')).toHaveCount(0)
    await button(dialog, 'Visible').click()
    await expect(dialog.locator('.picklist input:checked')).toHaveCount(2)
    const field = dialog.getByRole('textbox')
    await field.fill('echo ä  1')
    await dialog.getByLabel('Press Enter after sending').check()
    await dialog.getByLabel('Keep targets').check()
    await button(dialog, 'Review input').click()
    await expect(dialog.getByRole('listitem')).toHaveCount(2)
    await expect(dialog.getByText('Background')).toHaveCount(0)
    expect(await writes(page)).toEqual([])
    await button(dialog, 'Send to 2 terminals').click()
    await expect(field).toBeFocused()
    await expect(field).toHaveValue('')
    await expect(dialog.locator('.picklist input:checked')).toHaveCount(2)
    await expect(dialog.getByLabel('Press Enter after sending')).not.toBeChecked()
    const first = await writes(page)
    expect(first.map((w) => [w.id, w.data])).toEqual([
      [ids[1], 'echo ä  1\r'],
      [ids[2], 'echo ä  1\r'],
    ])
    expect(new Set(first.map((w) => w.ticket)).size).toBe(2)
    await field.fill('hostname')
    await field.press('Enter')
    expect(await writes(page)).toHaveLength(2)
    await button(dialog, 'Send to 2 terminals').click()
    await expect(field).toHaveValue('')
    expect((await writes(page)).slice(2).map((w) => [w.id, w.data])).toEqual([
      [ids[1], 'hostname'],
      [ids[2], 'hostname'],
    ])
    await page.keyboard.press('Escape')
    await expect(dialog).toHaveCount(0)
    expect(await page.evaluate(() => JSON.stringify(localStorage))).not.toContain('echo ä')
  })

  test('paste and drop reject hidden input before normalization, only safe snippets are offered', async ({
    page,
  }) => {
    await page.evaluate(() =>
      sessionStorage.setItem(
        'test-snippets',
        JSON.stringify([
          { id: 'a', name: 'Location', content: 'pwd' },
          { id: 'b', name: 'More lines', content: 'echo a\necho b' },
          { id: 'c', name: 'Template', content: 'echo %user%' },
        ]),
      ),
    )
    await page.reload()
    await expect(page.getByRole('heading', { name: 'Quick connect' })).toBeVisible()
    const dialog = await openTargets(page)
    await button(dialog, 'All').click()
    const field = dialog.getByRole('textbox')
    for (const [event, value] of [
      ['paste', 'a\r\nb'],
      ['drop', 'x\u202ey'],
      ['paste', 'a\t'],
      ['drop', 'z\n'],
    ]) {
      await field.fill('safe')
      expect(
        await field.evaluate(
          (el, [event, value]) => {
            const data = new DataTransfer()
            data.setData('text/plain', value)
            const options = { bubbles: true, cancelable: true }
            return el.dispatchEvent(
              event === 'paste'
                ? new ClipboardEvent(event, { ...options, clipboardData: data })
                : new DragEvent(event, { ...options, dataTransfer: data }),
            )
          },
          [event, value],
        ),
      ).toBe(false)
      await expect(field).toHaveValue('safe')
      await expect(dialog.getByRole('alert')).toBeVisible()
      await expect(button(dialog, 'Review input')).toBeDisabled()
    }
    await field.fill('ä'.repeat(2049))
    await expect(button(dialog, 'Review input')).toBeDisabled()
    const snippets = dialog.getByRole('combobox')
    await expect(snippets.locator('option')).toHaveCount(2)
    await snippets.selectOption({ label: 'Location' })
    await expect(field).toHaveValue('pwd')
    await button(dialog, 'Review input').click()
    await expect(dialog.locator('pre')).toHaveText('pwd')
    expect(await writes(page)).toEqual([])
  })

  test('disconnect before and during review requires an explicit new choice', async ({ page }) => {
    const dialog = await openTargets(page)
    await button(dialog, 'All').click()
    await dialog.getByRole('textbox').fill('pwd')
    await disconnect(page, 2)
    await expect(dialog.getByRole('alert')).toContainText('Connection changed')
    await expect(button(dialog, 'Review input')).toBeDisabled()
    await button(dialog, 'Remove changed destinations').click()
    await button(dialog, 'Review input').click()
    await disconnect(page, 1)
    await expect(button(dialog, 'Send to 2 terminals')).toBeDisabled()
    await button(dialog, 'Back').click()
    await expect(button(dialog, 'Review input')).toBeDisabled()
    expect(await writes(page)).toEqual([])
  })

  for (const cause of ['Escape', 'blur', 'hidden', 'disconnect']) {
    test(
      cause + ' stops the in-flight ticket and prevents further sends after a late acknowledgement',
      async ({ page }) => {
        const dialog = await openTargets(page)
        await page.evaluate(() => {
          const invoke = window.__TAURI_INTERNALS__.invoke
          window.__TAURI_INTERNALS__.invoke = async (cmd, ...args) => {
            const result = await invoke(cmd, ...args)
            if (cmd === 'macro_write')
              return new Promise((resolve) => {
                window.completeWrite = resolve
              })
            return result
          }
        })
        await button(dialog, 'All').click()
        await dialog.getByRole('textbox').fill('hostname')
        await button(dialog, 'Review input').click()
        await button(dialog, 'Send to 3 terminals').evaluate((button) => {
          button.click()
          button.click()
        })
        await expect(dialog.getByRole('button', { name: /Stop/ })).toBeFocused()
        if (cause === 'Escape') await page.keyboard.press('Escape')
        if (cause === 'blur') await page.evaluate(() => window.dispatchEvent(new Event('blur')))
        if (cause === 'hidden')
          await page.evaluate(() => {
            Object.defineProperty(document, 'hidden', { value: true, configurable: true })
            document.dispatchEvent(new Event('visibilitychange'))
            delete document.hidden
          })
        if (cause === 'disconnect') await disconnect(page, 2)
        await expect(dialog.getByText('Unconfirmed', { exact: true })).toBeVisible()
        await expect(button(dialog, 'Review input')).toBeInViewport({ ratio: 1 })
        const [sent] = await writes(page)
        expect(
          await page.evaluate(() =>
            window.calls.filter(([cmd]) => cmd === 'macro_cancel').map(([, a]) => a.ticket),
          ),
        ).toEqual([sent.ticket])
        await page.evaluate(async () => {
          window.completeWrite()
          await new Promise(requestAnimationFrame)
        })
        expect(await writes(page)).toHaveLength(1)
        await expect(dialog.locator('.picklist input').first()).not.toBeChecked()
      },
    )
  }

  test('a late failure stays visible in an eight-target receipt', async ({ page }) => {
    for (let i = 0; i < 8; i++) {
      await page.keyboard.press('Meta+t')
      await expect(page.locator('.panehead .connected')).toHaveCount(i + 1)
    }
    await page.evaluate(() => {
      const invoke = window.__TAURI_INTERNALS__.invoke
      let attempts = 0
      window.__TAURI_INTERNALS__.invoke = async (cmd, ...args) => {
        if (cmd === 'macro_write' && ++attempts === 7) throw 'write failed'
        return invoke(cmd, ...args)
      }
    })
    await page.keyboard.press('Meta+Shift+m')
    const dialog = page.getByRole('dialog')
    await button(dialog, 'All').click()
    await dialog.getByRole('textbox').fill('hostname')
    await button(dialog, 'Review input').click()
    await button(dialog, 'Send to 8 terminals').click()
    await expect(dialog.getByRole('alert')).toContainText('Local terminal 7')
    const failed = dialog.getByRole('listitem').nth(6)
    await expect(failed).toContainText('Unconfirmed')
    await expect(failed).toBeInViewport({ ratio: 1 })
    await expect(button(dialog, 'Review input')).toBeInViewport({ ratio: 1 })
    await expect(dialog.locator('.picklist input:checked')).toHaveCount(1)
    expect(await writes(page)).toHaveLength(6)
  })

  test('German labels fit at the minimum size and keyboard review leaves the send action unselected', async ({
    page,
  }) => {
    await page.locator('header select[data-language]').selectOption('de')
    const dialog = await openTargets(page)
    await button(dialog, 'Sichtbare').click()
    await dialog.getByRole('textbox').fill('uptime')
    expect(
      await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight),
    ).toBe(true)
    await dialog.getByRole('textbox').press('Enter')
    await expect(button(dialog, 'Zurück')).toBeFocused()
    await page.keyboard.press('Enter')
    await expect(button(dialog, 'Eingabe prüfen')).toBeVisible()
    expect(await writes(page)).toEqual([])
  })
})
