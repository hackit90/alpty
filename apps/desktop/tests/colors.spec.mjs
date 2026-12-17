import { test, expect } from '@playwright/test'

const shades = ['black', 'red', 'green', 'yellow', 'blue', 'purple', 'cyan', 'white']
const scheme = {
  name: 'Test',
  foreground: '#fff',
  background: '#123456',
  ...Object.fromEntries(
    shades.flatMap((key, i) => [
      [key, '#00' + i],
      ['bright' + key[0].toUpperCase() + key.slice(1), '#ef' + i],
    ]),
  ),
}
const dialog = (page) => page.getByRole('dialog')
const upload = (page, name, data) =>
  dialog(page)
    .locator('input[type=file]')
    .setInputFiles({ name, mimeType: 'text/plain', buffer: Buffer.from(data) })
const stored = (page) =>
  page.evaluate(() => JSON.parse(localStorage.getItem('alpty.settings')).terminalColors)
const configure = async (page) => {
  await page.locator('.navlink[aria-label="Settings"]').click()
  await page.getByRole('button', { name: 'Customize colors' }).click()
}
const apply = (page) => dialog(page).getByRole('button', { name: 'Apply colors' })
const xmlColor = (key, r, g, b) =>
  '<key>' +
  key +
  ' Color</key><dict><key>Color Space</key><string>sRGB</string><key>Red Component</key><real>' +
  r +
  '</real><key>Green Component</key><real>' +
  g +
  '</real><key>Blue Component</key><real>' +
  b +
  '</real></dict>'
const xml =
  '<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0"><dict>' +
  xmlColor('Foreground', 1, 1, 1) +
  xmlColor('Background', 0, 0.125, 0.25) +
  Array.from({ length: 16 }, (_, i) => xmlColor('Ansi ' + i, 0.5, 0, i / 16)).join('') +
  '</dict></plist>'
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    window.isTauri = true
    window.spawns = 0
    let n = 0
    window.__TAURI_INTERNALS__ = {
      metadata: { currentWindow: { label: 'main' } },
      transformCallback: () => ++n,
      invoke: async (cmd) => {
        if (['session_list', 'snippet_list', 'tunnel_list'].includes(cmd)) return []
        if (cmd === 'local_info') return { os: 'macOS', shell: 'zsh', hostname: 'localhost' }
        if (cmd === 'pty_spawn') return 'local-' + ++window.spawns
        return null
      },
    }
  })
  await page.goto('/')
  await page.locator('.local-start').click()
  await expect(page.getByLabel('Terminal input')).toBeFocused()
  await configure(page)
})

test('Windows Terminal selection applies to open terminals and recordings, independently of app theme', async ({
  page,
}) => {
  const theme = await page.locator('.app').getAttribute('data-theme')
  await upload(
    page,
    'settings.json',
    JSON.stringify({
      schemes: [{ ...scheme, name: 'First', background: '#111' }, scheme],
      commandline: 'omit me',
    }),
  )
  await dialog(page).getByLabel('Imported scheme').selectOption({ label: 'Test' })
  await expect(dialog(page).getByLabel('Bright Magenta')).toHaveValue('#eeff55')
  await expect(dialog(page).locator('.color-preview')).toHaveCSS('background-color', 'rgb(18, 52, 86)')
  expect(await stored(page)).toBeUndefined()
  await apply(page).click()
  await expect(page.locator('.app')).toHaveAttribute('data-theme', theme)
  expect(await stored(page)).toMatchObject({
    foreground: '#ffffff',
    background: '#123456',
    magenta: '#000055',
    brightMagenta: '#eeff55',
  })
  expect(await page.evaluate(() => localStorage.getItem('alpty.settings'))).not.toContain('omit me')
  await page.locator('.tabname').click()
  await expect(page.locator('.termwrap')).toHaveCSS('background-color', 'rgb(18, 52, 86)')
  await page.getByLabel('Change color scheme').selectOption('neon')
  await expect(page.locator('.termwrap .xterm-viewport')).toHaveCSS('background-color', 'rgb(18, 52, 86)')
  expect(await page.evaluate(() => window.spawns)).toBe(1)
  await page.reload()
  await page.locator('.navlink[aria-label="Recordings"]').click()
  await page.locator('input[type=file]').setInputFiles({
    name: 'a.cast',
    mimeType: 'text/plain',
    buffer: Buffer.from('{"version":2,"width":80,"height":24}\n[0.1,"o","OK"]\n'),
  })
  await expect(page.locator('.cast-screen .xterm-viewport')).toHaveCSS('background-color', 'rgb(18, 52, 86)')
  await page.locator('.navlink[aria-label="Settings"]').click()
  await page.locator('.terminal-colors').getByRole('button', { name: 'Reset' }).click()
  await expect.poll(() => stored(page)).toBeUndefined()
})

test('iTerm2 RGB channels, manual edits, contrast guard and compact German controls', async ({ page }) => {
  await page.setViewportSize({ width: 900, height: 610 })
  await upload(page, 'night.itermcolors', xml)
  await expect(dialog(page).getByLabel('Background')).toHaveValue('#002040')
  await expect(dialog(page).getByLabel('Bright white')).toHaveValue('#8000ef')
  await dialog(page).getByLabel('Foreground').fill('#002041')
  await expect(apply(page)).toBeDisabled()
  await dialog(page).getByLabel('Foreground').fill('#ffeeff')
  await apply(page).click()
  await page.locator('header select[data-language]').selectOption('de')
  await page.getByRole('button', { name: 'Farben anpassen' }).click()
  await expect(dialog(page).getByLabel('Textfarbe')).toHaveValue('#ffeeff')
  await expect(dialog(page).getByLabel('Hintergrund')).toHaveValue('#002040')
  expect(
    await dialog(page).evaluate(
      (el) => el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight,
    ),
  ).toBe(true)
  await dialog(page).getByLabel('Textfarbe').fill('#ffffff')
  await page.keyboard.press('Escape')
  expect(await stored(page)).toMatchObject({ foreground: '#ffeeff' })
})

test('invalid files, unsafe values, XML references and oversized input never overwrite colors', async ({
  page,
}) => {
  for (const [name, body] of [
    ['test.json', JSON.stringify({ ...scheme, foreground: 'url(https://invalid.example)' })],
    ['test.json', JSON.stringify({ ...scheme, purple: undefined })],
    ['test.itermcolors', xml.replace('<real>1</real>', '<real>1.1</real>')],
    [
      'test.itermcolors',
      xml.replace('<plist', '<!DOCTYPE plist [<!ENTITY expanded SYSTEM "https://invalid.example/">]><plist'),
    ],
    ['test.itermcolors', xml.replace('Ansi 1 Color', 'Ansi 0 Color')],
    ['test.json', ' '.repeat(256 * 1024 + 1)],
  ]) {
    await upload(page, name, body)
    await expect(dialog(page).getByRole('alert')).toBeVisible()
    await expect(apply(page)).toBeDisabled()
    expect(await stored(page)).toBeUndefined()
    await upload(page, 'valid.json', JSON.stringify(scheme))
    await expect(dialog(page).getByRole('alert')).toHaveCount(0)
  }
})

test('an invalid stored palette falls back without applying unchecked values', async ({ page }) => {
  await upload(page, 'scheme.json', JSON.stringify(scheme))
  await expect(dialog(page).getByLabel('Background')).toHaveValue('#123456')
  await apply(page).click()
  await page.evaluate(() => {
    const settings = JSON.parse(localStorage.getItem('alpty.settings'))
    settings.theme = 'dark'
    settings.terminalColors.blue = 'url(https://example.invalid)'
    localStorage.setItem('alpty.settings', JSON.stringify(settings))
  })
  await page.reload()
  await page.locator('.local-start').click()
  const fallback = await page
    .locator('.app')
    .evaluate((el) => getComputedStyle(el).getPropertyValue('--term-bg'))
  expect(fallback).not.toBe('#123456')
  await expect(page.locator('.termwrap .xterm-viewport')).toHaveCSS('background-color', 'rgb(18, 20, 24)')
})
