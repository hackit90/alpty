import { test, expect } from '@playwright/test'

const input = (page) => page.getByLabel('Macro command')
const dialog = (page) => page.getByRole('dialog')
const button = (page, name) => page.getByRole('button', { name, exact: true })
const library = (page) => page.locator('nav [aria-label=Macros]').click()
const uploads = (page, name, s) =>
  page
    .locator('.macro-library input[type=file]')
    .setInputFiles({ name, mimeType: 'text/plain', buffer: Buffer.from(s) })
const writes = (page) => page.evaluate(() => window.writes)
const sample = {
  id: 'b4c9cfe4-ac75-4178-89e3-b87c0be3b86b',
  name: 'Workspace',
  steps: [
    { text: 'pwd', enter: true, delayMs: 0 },
    { text: 'ls', enter: true, delayMs: 500 },
  ],
}
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    let serial = 0
    window.store = []
    window.writes = []
    window.channels = []
    window.isTauri = true
    window.__TAURI_INTERNALS__ = {
      metadata: { currentWindow: { label: 'main' } },
      transformCallback: () => ++serial,
      invoke: async (cmd, args) => {
        switch (cmd) {
          case 'plugin:event|listen':
            return 1
          case 'session_list':
          case 'snippet_list':
          case 'serial_list_ports':
          case 'tunnel_list':
            return []
          case 'local_info':
            return {
              os: 'macOS',
              arch: 'aarch64',
              shell: 'zsh',
              username: 'alice',
              hostname: 'test',
              home: '/Users/alice',
            }
          case 'app_version':
            return '0.7.0'
          case 'pty_spawn':
            window.channels.push(args.onEvent)
            return 'shell-' + window.channels.length
          case 'macro_write':
            window.lastTicket = args.ticket
            if (window.delayWrite) return new Promise((resolve) => (window.releaseWrite = resolve))
            window.writes.push({ id: args.id, data: args.data })
            return
          case 'macro_cancel':
            window.cancelled = args.ticket
            return
          case 'pty_write':
            window.writes.push({ ...args })
            return
          case 'macro_list':
            return structuredClone(window.store)
          case 'macro_commit': {
            window.store = window.store
              .filter((item) => item.id !== args.previous?.id)
              .concat(structuredClone(args.additions))
            return structuredClone(window.store)
          }
          case 'macro_export':
            window.exported = structuredClone(args.items)
            return true
          default:
            return null
        }
      },
    }
  })
  await page.goto('/')
  await expect(page.locator('footer')).toContainText('v0.7.0')
})
async function terminal(page) {
  await page.keyboard.press('Meta+t')
  await expect(page.locator('.pane:visible .xterm-helper-textarea')).toBeFocused()
}
async function prepare(page, manual = false) {
  await terminal(page)
  await page.evaluate((item) => (window.store = [item]), sample)
  await library(page)
  await button(page, 'Run').click()
  await expect(dialog(page)).toContainText('Workspace')
  await expect(dialog(page)).toContainText('localhost')
  if (!manual) await dialog(page).getByRole('checkbox').uncheck()
}
test('only an explicitly submitted command is recorded, edited and exported', async ({ page }) => {
  await terminal(page)
  await page.keyboard.press('Meta+Shift+g')
  await expect(input(page)).toBeFocused()
  await input(page).fill('pwd')
  await input(page).press('Enter')
  await expect.poll(() => writes(page)).toEqual([{ id: 'shell-1', data: 'pwd\r' }])
  await button(page, 'Pause').click()
  await expect(input(page)).toHaveCount(0)
  await page.locator('.xterm-helper-textarea').press('x')
  await button(page, 'Resume').click()
  await input(page).fill('ls')
  await button(page, 'Send & record').click()
  await button(page, 'Stop recording').click()
  await expect(dialog(page)).toHaveAccessibleName('Review recording')
  expect(await page.evaluate(() => window.store)).toEqual([])
  await dialog(page).getByLabel('Macro name').fill('Daily review')
  await expect(dialog(page).getByLabel('Step 1', { exact: true })).toHaveValue('pwd')
  await expect(dialog(page).getByLabel('Step 2', { exact: true })).toHaveValue('ls')
  await dialog(page).getByLabel('Wait before step 2').fill('400')
  await button(dialog(page), 'Save macro').click()
  await page.keyboard.press('Meta+Shift+y')
  await expect(page.locator('.macro-entry')).toContainText('Daily review')
  await page.getByTitle('Export macro').click()
  const exported = await page.evaluate(() => window.exported)
  expect(exported[0].steps).toEqual([sample.steps[0], { ...sample.steps[1], delayMs: 400 }])
  expect(await page.evaluate(() => JSON.stringify(localStorage))).not.toContain('Daily review')
  await page.getByTitle('Delete macro').click()
  await button(dialog(page), 'Delete').click()
  await expect(page.locator('.macro-entry')).toHaveCount(0)
})
test('MobaXterm file picker and dropped JSON require review, unknown steps disabled, existing names preserved', async ({
  page,
}) => {
  await terminal(page)
  await library(page)
  await uploads(
    page,
    'MobaXterm.mxtmacros',
    '[Macros]\nCheck=258:112:1:p|258:119:1:w|258:100:1:d|258:13:1:RETURN|0:0:0:SLEEPEQUAL900|\nUnsafe=258:112:1:p|256:1:2:UNKNOWN|',
  )
  await expect(dialog(page).getByLabel('Unsafe')).toBeDisabled()
  await expect(dialog(page).getByLabel('Check', { exact: true })).not.toBeChecked()
  await dialog(page).locator('summary').click()
  await expect(dialog(page).locator('code').first()).toHaveText('pwd')
  await dialog(page).getByLabel('Select supported macros').check()
  await button(dialog(page), 'Import selected (1)').click()
  await expect(page.locator('.macro-entry')).toHaveCount(1)
  const data = await page.evaluateHandle((item) => {
    const transfer = new DataTransfer()
    transfer.items.add(
      new File(
        [
          JSON.stringify({
            format: 'alpine-ty/macros',
            version: 1,
            macros: [{ name: 'Check', steps: item.steps }],
          }),
        ],
        'test.json',
      ),
    )
    return transfer
  }, sample)
  await page.locator('.macro-library').dispatchEvent('drop', { dataTransfer: data })
  await dialog(page).getByLabel('Check (2)').check()
  await button(dialog(page), 'Import selected (1)').click()
  await expect(page.locator('.macro-entry')).toHaveCount(2)
  expect(await writes(page)).toEqual([])
  await uploads(page, 'test.json', '{"format":"unknown"}')
  await expect(page.getByRole('alert')).toContainText('Invalid')
  await expect(page.locator('.macro-entry')).toHaveCount(2)
})
test('step mode sends only on request and Escape cancels without terminal input', async ({ page }) => {
  await prepare(page, true)
  await button(dialog(page), 'Start step by step').click()
  await expect(button(page, 'Send step')).toBeVisible()
  expect(await writes(page)).toHaveLength(0)
  await button(page, 'Send step').click()
  await expect(page.locator('.macro-dock code')).toHaveText('ls')
  await page.keyboard.press('Escape')
  await expect(page.locator('.macro-dock')).toHaveCount(0)
  expect(await writes(page)).toEqual([{ id: 'shell-1', data: 'pwd\r' }])
})
for (const what of ['stop', 'tab switch', 'disconnect', 'completion']) {
  test('timed playback binds to one session · ' + what, async ({ page }) => {
    await prepare(page)
    await button(dialog(page), 'Run timed macro').click()
    await expect(page.locator('.macro-dock code')).toHaveText('ls')
    if (what === 'stop') await button(page, 'Stop · Esc').click()
    if (what === 'tab switch') await page.keyboard.press('Meta+t')
    if (what === 'disconnect')
      await page.evaluate(() => window.channels[0].onmessage({ event: 'exit', data: { code: 0 } }))
    await expect(page.locator('.macro-dock')).toHaveCount(0)
    if (what !== 'completion') await page.waitForTimeout(600)
    expect(await writes(page)).toEqual(
      what === 'completion'
        ? [
            { id: 'shell-1', data: 'pwd\r' },
            { id: 'shell-1', data: 'ls\r' },
          ]
        : [{ id: 'shell-1', data: 'pwd\r' }],
    )
  })
}
test('manual editing works in German and cannot silently discard a draft', async ({ page }) => {
  await page.locator('header select[data-language]').selectOption('de')
  await page.locator('nav [aria-label=Makros]').click()
  await button(page, 'Neues Makro').click()
  await dialog(page).getByLabel('Makroname').fill('Kontrolle')
  await dialog(page).getByLabel('Schritt 1', { exact: true }).fill('pwd')
  await page.keyboard.press('Escape')
  await button(dialog(page), 'Weiter bearbeiten').click()
  await button(dialog(page), 'Makro speichern').click()
  await expect(page.locator('.macro-entry')).toContainText('Kontrolle')
  expect(await writes(page)).toHaveLength(0)
})
test('stop cancels an outstanding native ticket and preserves previously acknowledged recording steps', async ({
  page,
}) => {
  await terminal(page)
  await page.keyboard.press('Meta+Shift+g')
  await input(page).fill('pwd')
  await input(page).press('Enter')
  await expect.poll(() => writes(page)).toHaveLength(1)
  await page.evaluate(() => (window.delayWrite = true))
  await input(page).fill('ls')
  await input(page).press('Enter')
  await page.waitForFunction(() => window.releaseWrite)
  await button(page, 'Stop recording').click()
  await expect(dialog(page)).toHaveAccessibleName('Review recording')
  await expect.poll(() => page.evaluate(() => window.cancelled === window.lastTicket)).toBeTruthy()
  await page.evaluate(() => window.releaseWrite())
  await expect(dialog(page).locator('.macro-text')).toHaveCount(1)
  await expect(dialog(page).locator('.macro-text')).toHaveValue('pwd')
})

test('parameters are reviewed without writing, saved values or hidden line breaks', async ({ page }) => {
  await terminal(page)
  await page.evaluate((item) => {
    window.store = [{ ...item, steps: [{ text: 'echo %folder%/%folder%', enter: true, delayMs: 0 }] }]
  }, sample)
  await library(page)
  await button(page, 'Run').click()
  const field = dialog(page).getByLabel('%folder%')
  await field.fill('x;echo')
  await expect(button(dialog(page), 'Review macro')).toBeDisabled()
  await field.evaluate((el) => {
    const data = new DataTransfer()
    data.setData('text/plain', 'foo\nbar')
    el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }))
  })
  await expect(button(dialog(page), 'Review macro')).toBeDisabled()
  await field.fill('docs')
  await button(dialog(page), 'Review macro').click()
  await expect(dialog(page)).toContainText('echo docs/docs')
  expect(await writes(page)).toEqual([])
  await button(dialog(page), 'Start step by step').click()
  await button(page, 'Send step').click()
  await expect.poll(() => writes(page)).toEqual([{ id: 'shell-1', data: 'echo docs/docs\r' }])
  expect(await page.evaluate(() => window.store[0].steps[0].text)).toBe('echo %folder%/%folder%')
})

for (const cancel of [true, false]) {
  test(
    'wait for new output across chunks ' + (cancel ? 'honors Escape' : 'before continuing'),
    async ({ page }) => {
      await terminal(page)
      await page.evaluate((item) => {
        item.steps[0].waitFor = 'READY.'
        item.steps[1].delayMs = 0
        window.store = [item]
      }, sample)
      const output = (data) =>
        page.evaluate((data) => window.channels[0].onmessage({ event: 'data', data: { data } }), data)
      await output('READY.')
      await library(page)
      await button(page, 'Run').click()
      await expect(dialog(page)).toContainText('Then wait for READY.')
      await dialog(page).getByRole('checkbox').uncheck()
      await button(dialog(page), 'Run timed macro').click()
      await expect.poll(() => writes(page)).toHaveLength(1)
      await output('READYa')
      await output('RE')
      await expect(page.locator('.macro-dock')).toContainText('Waiting for READY.')
      if (cancel) await page.keyboard.press('Escape')
      await output('ADY.')
      await expect(page.locator('.macro-dock')).toHaveCount(0)
      expect(await writes(page)).toHaveLength(cancel ? 1 : 2)
    },
  )
}
