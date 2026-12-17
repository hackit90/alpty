import { expect, test } from '@playwright/test'

// Drive the real xterm instance through its native PTY channel.
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    window.isTauri = true
    window.writes = []
    window.shells = 0
    let callback = 0
    window.__TAURI_INTERNALS__ = {
      metadata: { currentWindow: { label: 'main' } },
      transformCallback: () => ++callback,
      invoke: async (cmd, args) => {
        if (cmd === 'session_list' || cmd === 'snippet_list') return []
        if (cmd === 'local_info') return { os: 'macOS', shell: 'zsh', hostname: 'localhost' }
        if (cmd === 'pty_spawn') {
          window.output = (data) => args.onEvent.onmessage({ event: 'data', data: { data } })
          window.cols = args.cols
          return 'shell-' + ++window.shells
        }
        if (cmd === 'pty_resize') window.cols = args.cols
        if (cmd === 'pty_write') window.writes.push(args.data)
        return null
      },
    }
  })
  await page.emulateMedia({ colorScheme: 'dark' })
  await page.goto('/')
  await page.locator('.local-start').click()
  await expect(page.getByLabel('Terminal input')).toBeFocused()
})

const settings = (page) => page.locator('.navlink[aria-label="Settings"]').click()
const toggle = (page) => page.getByRole('switch', { name: 'Highlight keywords' })

test('highlighting is opt-in and updates an existing shell without changing its input or output', async ({
  page,
}) => {
  const marks = page.locator('.keyword-mark')
  const screen = page.locator('.xterm-rows')
  const line = 'ERROR [warn] Successful SUCCESS error_code'
  await page.evaluate((text) => window.output(text), line)
  await expect(screen).toContainText(line)
  await expect(marks).toHaveCount(0)
  await settings(page)
  await expect(toggle(page)).not.toBeChecked()
  await toggle(page).check()
  await page.locator('.tabname').click()
  await expect(marks).toHaveCount(3)
  await expect(screen).toContainText(line)
  const colors = () =>
    marks.evaluateAll((nodes) => nodes.map((el) => el.style.getPropertyValue('--keyword-color')).sort())
  const original = await colors()
  expect(new Set(original).size).toBe(3)
  await page.locator('header .theme-switch:not(.language-switch) select').selectOption('light')
  const light = await page
    .locator('.app')
    .evaluate((app) =>
      ['--danger', '--yellow', '--good'].map((name) => getComputedStyle(app).getPropertyValue(name)).sort(),
    )
  expect(light).not.toEqual(original)
  await expect.poll(colors).toEqual(light)
  const copyKey = await page.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: async (text) => (window.copied = text) },
    })
    return navigator.platform.includes('Mac') ? 'Meta+c' : 'Control+Shift+c'
  })
  await page.getByRole('button', { name: 'Find in terminal' }).click()
  await page.locator('.find input').fill('ERROR [warn]')
  await page.keyboard.press('Escape')
  await expect(page.getByLabel('Terminal input')).toBeFocused()
  await page.keyboard.press(copyKey)
  expect(await page.evaluate(() => window.copied)).toBe('ERROR [warn]')
  await page.evaluate(() => window.output('\r\nfailed\r\n\x1b[8merror\x1b[0m'))
  await expect(marks).toHaveCount(4)
  await settings(page)
  await toggle(page).uncheck()
  await page.locator('.tabname').click()
  await expect(marks).toHaveCount(0)
  await expect(screen).toContainText(line)
  await page.getByLabel('Terminal input').pressSequentially('echo')
  expect(await page.evaluate(() => [window.shells, window.writes.join('')])).toEqual([1, 'echo'])
})

test('literal phrases persist, track wide cells, and disappear on overwrite or alternate screens', async ({
  page,
}) => {
  await settings(page)
  await toggle(page).check()
  await page.getByRole('textbox', { name: 'Errors' }).fill('a.b, build failed, [x], .*')
  await page.reload()
  await settings(page)
  await expect(toggle(page)).toBeChecked()
  await page.locator('header select[data-language]').selectOption('de')
  await expect(page.getByRole('textbox', { name: 'Fehler' })).toHaveValue('a.b, build failed, [x], .*')
  await page.locator('header select[data-language]').selectOption('en')
  await page.locator('.navlink[aria-label="Overview"]').click()
  await page.locator('.local-start').click()
  await expect(page.getByLabel('Terminal input')).toBeFocused()
  const marks = page.locator('.keyword-mark')
  await page.evaluate(() => window.output('界 e\u0301 errOr A0B a.b Build Failed [x] .*'))
  await expect(marks).toHaveCount(4)
  await page.evaluate(() => window.output('\r\x1b[2K界 e\u0301 a.b'))
  await expect(marks).toHaveCount(1)
  const offset = await marks.evaluate((el) => parseFloat(el.style.left) / parseFloat(el.style.width))
  expect(offset).toBeCloseTo(5 / 3, 1)
  await page.evaluate(() => window.output('\x1b[?1049hWARN'))
  await expect(marks).toHaveCount(0)
  await page.evaluate(() => window.output('\x1b[?1049l'))
  await expect(marks).toHaveCount(1)
  await page.evaluate(() => window.output('\r\n' + ' '.repeat(window.cols - 2) + 'warn'))
  await expect(marks).toHaveCount(3)
  await page.evaluate(() => window.output(('warn '.repeat(10) + '\r\n').repeat(2000)))
  await expect(marks).toHaveCount(160)
  await page.getByRole('button', { name: 'Clear terminal' }).click()
  await expect(marks).toHaveCount(0)
})
