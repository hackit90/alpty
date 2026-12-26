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
const transfer = (field, type, text) =>
  field.evaluate(
    (el, { type, text }) => {
      const data = new DataTransfer()
      data.setData('text/plain', text)
      const options = { bubbles: true, cancelable: true }
      el.dispatchEvent(
        type === 'paste'
          ? new ClipboardEvent(type, { ...options, clipboardData: data })
          : new DragEvent(type, { ...options, dataTransfer: data }),
      )
    },
    { type, text },
  )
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
          case 'sftp_list':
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
            return '0.8.1'
          case 'pty_spawn':
            window.channels.push(args.onEvent)
            return 'shell-' + window.channels.length
          case 'sftp_home':
            return '/'
          case 'ssh_connect_cmd':
            window.channels.push(args.onEvent)
            return { id: 'ssh-' + window.channels.length, host_key_status: 'KnownOk' }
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
  await expect(page.locator('footer')).toContainText('v0.8.1')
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
  await expect(dialog(page).getByRole('alert')).toContainText('Check the terminal before resending')
  await expect.poll(() => page.evaluate(() => window.cancelled === window.lastTicket)).toBeTruthy()
  await page.evaluate(() => window.releaseWrite())
  await expect(dialog(page).locator('.macro-text')).toHaveCount(1)
  await expect(dialog(page).locator('.macro-text')).toHaveValue('pwd')
})

test('stopping the first pending recording shows uncertain delivery without a draft', async ({ page }) => {
  await terminal(page)
  await page.keyboard.press('Meta+Shift+g')
  await page.evaluate(() => (window.delayWrite = true))
  await input(page).fill('pwd')
  await input(page).press('Enter')
  await page.waitForFunction(() => window.releaseWrite)
  await button(page, 'Stop recording').click()
  await expect(page.getByText('Check the terminal before resending', { exact: false })).toBeVisible()
  await expect(dialog(page)).toHaveCount(0)
  await expect.poll(() => page.evaluate(() => window.cancelled === window.lastTicket)).toBeTruthy()
  await page.evaluate(() => window.releaseWrite())
  expect(await page.evaluate(() => window.store)).toEqual([])
})

test('recording rejects transferred control characters before a command can be sent', async ({ page }) => {
  await terminal(page)
  await page.keyboard.press('Meta+Shift+g')
  const field = input(page)
  for (const [type, text] of [
    ['paste', 'first\nsecond'],
    ['drop', 'echo sample\u202e'],
  ]) {
    await field.fill('echo previous')
    await transfer(field, type, text)
    await expect(page.getByRole('alert')).toContainText('one line without control characters')
    await expect(field).toHaveValue('echo previous')
    await expect(button(page, 'Send & record')).toBeDisabled()
    await field.press('Enter')
    expect(await writes(page)).toEqual([])
    await field.fill('')
  }
  await field.fill('echo reviewed')
  await field.press('Enter')
  await expect.poll(() => writes(page)).toEqual([{ id: 'shell-1', data: 'echo reviewed\r' }])
})

test('editing a macro step rejects hidden paste and drop contents', async ({ page }) => {
  await library(page)
  await button(page, 'New macro').click()
  const editor = dialog(page)
  const field = editor.getByLabel('Step 1', { exact: true })
  await field.fill('echo retained')
  for (const type of ['paste', 'drop']) {
    await transfer(field, type, 'a\u2028b')
    await expect(editor.getByRole('alert')).toContainText('one line without control characters')
    await expect(field).toHaveValue('echo retained')
  }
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
  await transfer(field, 'paste', 'foo\nbar')
  await expect(button(dialog(page), 'Review macro')).toBeDisabled()
  await field.fill('previous')
  await transfer(field, 'drop', 'foo\rbar')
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

test('a clipboard paste interrupts playback without reaching the terminal or opening paste review', async ({
  page,
}) => {
  await prepare(page, true)
  await button(dialog(page), 'Start step by step').click()
  await expect(button(page, 'Send step')).toBeFocused()
  await transfer(page.getByLabel('Terminal input'), 'paste', 'echo accidental\n')
  await expect(page.locator('.macro-dock')).toHaveCount(0)
  await expect(dialog(page)).toHaveCount(0)
  expect(await writes(page)).toEqual([])
})

test('broadcast stops before another write if a destination exits before the current acknowledgement', async ({
  page,
}) => {
  for (let n = 0; n < 3; n++) await terminal(page)
  await page.evaluate(() => (window.delayWrite = true))
  await button(page, 'Send to multiple terminals').click()
  const broadcast = dialog(page)
  await button(broadcast, 'All').click()
  await broadcast.getByRole('textbox', { name: 'Command' }).fill('echo prepared')
  await button(broadcast, 'Review input').click()
  await button(broadcast, 'Send to 3 terminals').click()
  await page.waitForFunction(() => window.releaseWrite)
  const first = await page.evaluate(() => {
    window.channels[2].onmessage({ event: 'exit', data: { code: 0 } })
    window.releaseWrite()
    return window.lastTicket
  })
  await expect(broadcast).toContainText('A session changed.')
  await expect(broadcast.locator('.broadcast-list strong')).toHaveText(['Sent', 'Not sent', 'Not sent'])
  expect(await page.evaluate(() => window.lastTicket)).toBe(first)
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

test('a duplicate is an editable, unsaved draft with its own name and id', async ({ page }) => {
  const original = {
    ...sample,
    steps: [{ ...sample.steps[0], waitFor: 'READY.' }, sample.steps[1]],
  }
  const existing = [
    original,
    { ...sample, name: 'workspace (2)', id: 'b4c9cfe4-ac75-4178-89e3-b87c0be3b86c' },
  ]
  await page.evaluate((items) => (window.store = items), existing)
  await library(page)
  const duplicate = page.locator('.macro-entry').first().getByTitle('Duplicate macro')
  await duplicate.click()
  await expect(dialog(page)).toHaveAccessibleName('New macro')
  await expect(dialog(page).getByLabel('Macro name')).toHaveValue('Workspace (3)')
  await page.keyboard.press('Escape')
  await button(dialog(page), 'Discard').click()
  expect(await page.evaluate(() => window.store)).toEqual(existing)
  await duplicate.click()
  await dialog(page).getByLabel('Step 2', { exact: true }).fill('ls docs')
  await button(dialog(page), 'Save macro').click()
  await expect(page.locator('.macro-entry')).toHaveCount(3)
  const saved = await page.evaluate(() => window.store)
  expect(saved.slice(0, 2)).toEqual(existing)
  expect(saved[2].name).toBe('Workspace (3)')
  expect(saved[2].steps).toEqual([original.steps[0], { ...sample.steps[1], text: 'ls docs' }])
  expect(new Set(saved.map((item) => item.id)).size).toBe(3)
  expect(await writes(page)).toEqual([])
})

test('one parameter review feeds the two visible terminals and leaves the background alone', async ({
  page,
}) => {
  await page.setViewportSize({ width: 900, height: 610 })
  await terminal(page)
  await terminal(page)
  await page.keyboard.press('Meta+d')
  await expect(page.locator('.pane:visible .xterm-helper-textarea')).toHaveCount(2)
  const item = {
    ...sample,
    steps: [
      { ...sample.steps[0], text: 'echo %dir%/%dir%' },
      { ...sample.steps[1], text: 'ls %dir%' },
    ],
  }
  await page.evaluate((item) => (window.store = [item]), item)
  await library(page)
  await button(page, 'Run on multiple terminals').press('Enter')
  const picker = dialog(page).locator('.picklist')
  await expect(picker.getByRole('checkbox')).toHaveCount(3)
  await expect(picker.getByText('Background')).toHaveCount(1)
  await expect(button(dialog(page), 'Fill parameters')).toBeDisabled()
  await picker.getByRole('checkbox').first().check()
  await expect(button(dialog(page), 'Fill parameters')).toBeDisabled()
  await button(dialog(page), 'Visible').click()
  await expect(picker.getByRole('checkbox').first()).not.toBeChecked()
  await button(dialog(page), 'Fill parameters').click()
  await expect(dialog(page).getByLabel('%dir%')).toHaveCount(1)
  await dialog(page).getByLabel('%dir%').fill('docs')
  await button(dialog(page), 'Review macro').dblclick({ delay: 20 })
  await expect(dialog(page).locator('.macro-targets li')).toHaveText([
    /Local terminal 2 .*localhost/,
    /Local terminal 3 .*localhost/,
  ])
  await expect(dialog(page).locator('code')).toHaveText(['echo docs/docs', 'ls docs'])
  await expect(dialog(page)).toContainText('500 ms')
  await expect(dialog(page).getByLabel('Confirm each step')).toBeChecked()
  await dialog(page).getByLabel('Confirm each step').uncheck()
  await expect(button(dialog(page), 'Run timed macro')).toBeEnabled()
  await button(dialog(page), 'Change terminals').click()
  await button(dialog(page), 'Review macro').click()
  await expect(dialog(page).getByLabel('Confirm each step')).toBeChecked()
  await expect(dialog(page).locator('code')).toHaveText(['echo docs/docs', 'ls docs'])
  await button(dialog(page), 'Start step by step').click()
  expect(await writes(page)).toEqual([])
  await button(page, 'Send step').click()
  await expect
    .poll(() => writes(page))
    .toEqual([
      { id: 'shell-2', data: 'echo docs/docs\r' },
      { id: 'shell-3', data: 'echo docs/docs\r' },
    ])
  await page.keyboard.press('Escape')
  expect(await page.evaluate(() => window.store)).toEqual([item])
})

test('a same-tab SSH reconnect invalidates both the chosen single terminal and group review', async ({
  page,
}) => {
  await page.getByLabel('Protocol', { exact: true }).selectOption('ssh')
  const target = page.getByLabel('Connection target')
  await target.fill('user@target.example')
  await target.press('Enter')
  const form = dialog(page)
  await form.getByRole('combobox', { name: 'Authentication', exact: true }).selectOption('agent')
  await form.getByLabel('Use an SSH jump host').check()
  await form.getByLabel('Jump Host', { exact: true }).fill('edge.example')
  await form.getByLabel('Reconnect automatically').check()
  await form.getByLabel('First retry (s)').fill('1')
  await form.locator('button[type=submit]').click()
  await expect(page.locator('.panehead .connected')).toBeVisible()
  await terminal(page)
  await page.evaluate((item) => (window.store = [item]), sample)
  await library(page)
  const single = page.getByLabel('Target terminal', { exact: true })
  const original = await single.selectOption({ index: 1 })
  await button(page, 'Run on multiple terminals').click()
  await button(dialog(page), 'All').click()
  await button(dialog(page), 'Review macro').click()
  await expect(dialog(page).locator('.macro-targets li').first()).toContainText(
    /user@target.example via .*edge.example/,
  )
  await page.evaluate(() =>
    window.channels[0].onmessage({ event: 'error', data: { message: 'SSH transport: disconnected' } }),
  )
  await expect(button(dialog(page), 'Start step by step')).toBeDisabled()
  await expect.poll(() => page.evaluate(() => window.channels.length)).toBe(3)
  await expect(single.locator('option')).toHaveCount(3)
  await expect(single).toHaveValue('')
  await expect(button(dialog(page), 'Start step by step')).toBeDisabled()
  await button(dialog(page), 'Change terminals').click()
  await expect(button(dialog(page), 'Review macro')).toBeDisabled()
  await dialog(page)
    .getByRole('checkbox', { name: /edge.example/ })
    .check()
  await expect(button(dialog(page), 'Review macro')).toBeEnabled()
  await page.keyboard.press('Escape')
  await expect(button(page, 'Run')).toBeDisabled()
  await expect(button(page, 'Record macro')).toBeDisabled()
  await single.selectOption(original)
  await expect(button(page, 'Run')).toBeEnabled()
  await expect(button(page, 'Record macro')).toBeEnabled()
  expect(await writes(page)).toEqual([])
})

test('German keyboard selection caps playback at eight terminals at 900 × 610', async ({ page }) => {
  await page.setViewportSize({ width: 900, height: 610 })
  await page.locator('header select[data-language]').selectOption('de')
  for (let i = 0; i < 9; i++) await terminal(page)
  await page.evaluate((item) => (window.store = [item]), sample)
  await page.locator('nav [aria-label=Makros]').click()
  await button(page, 'Auf mehreren Terminals starten').press('Enter')
  await expect(button(dialog(page), 'Alle')).toBeDisabled()
  const options = dialog(page).getByRole('checkbox')
  for (let i = 0; i < 8; i++) await options.nth(i).press('Space')
  await expect(options.last()).toBeDisabled()
  await button(dialog(page), 'Makro prüfen').press('Enter')
  await expect(dialog(page).locator('.macro-targets li')).toHaveCount(8)
  await expect(dialog(page).getByLabel('Jeden Schritt bestätigen')).toBeChecked()
  await expect(button(dialog(page), 'Schrittweise starten')).toBeInViewport()
  expect(await dialog(page).evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
  await page.keyboard.press('Escape')
  await expect(dialog(page)).toHaveCount(0)
  expect(await writes(page)).toEqual([])
})

async function prepareGroup(page, count = 2) {
  for (let i = 0; i < count; i++) await terminal(page)
  await page.evaluate((sample) => {
    window.store = [
      {
        ...sample,
        steps: [
          { text: 'check', enter: true, delayMs: 0, waitFor: 'READY.' },
          { text: 'next', enter: false, delayMs: 0 },
        ],
      },
    ]
  }, sample)
  await library(page)
  await button(page, 'Run on multiple terminals').click()
  await button(dialog(page), 'All').click()
  await button(dialog(page), 'Review macro').click()
  await dialog(page).getByLabel('Confirm each step').uncheck()
  expect(await writes(page)).toEqual([])
  await button(dialog(page), 'Run timed macro').click()
  await expect.poll(() => writes(page)).toHaveLength(count)
}

const output = (page, i, data) =>
  page.evaluate(
    ([i, data]) => {
      window.channels[i].onmessage({ event: 'data', data: { data } })
    },
    [i, data],
  )

test('group playback waits for eight independent outputs and ignores repeated matches', async ({ page }) => {
  await page.setViewportSize({ width: 900, height: 610 })
  await prepareGroup(page, 8)
  await expect(page.locator('.pane:visible')).toHaveCount(8)
  await expect(page.locator('.pane:visible .macro-number')).toHaveText(
    Array.from({ length: 8 }, (_, i) => '#' + (i + 1)),
  )
  for (let n = 0; n < 7; n++) await output(page, n, 'READY.READY.')
  await output(page, 7, 'REA')
  await expect(page.locator('.macro-progress small')).toHaveText([
    ...Array(7).fill('Sent'),
    'Waiting for output',
  ])
  await expect(button(page, 'Stop · Esc')).toBeInViewport()
  expect(await writes(page)).toHaveLength(8)
  await output(page, 7, 'DY.')
  await expect(page.locator('.macro-summary')).toContainText('All steps sent')
  const delivered = await writes(page)
  expect(delivered).toHaveLength(16)
  for (let i = 1; i <= 8; i++)
    expect(delivered.filter((row) => row.id === 'shell-' + i).map((row) => row.data)).toEqual([
      'check\r',
      'next',
    ])
  await button(page, 'Dismiss').click()
  await expect(page.locator('.macro-summary')).toHaveCount(0)
})
for (const reason of ['escape', 'disconnect', 'blur', 'timeout']) {
  test('group playback stops without replay after ' + reason, async ({ page }) => {
    if (reason === 'timeout') await page.clock.install()
    await prepareGroup(page)
    await output(page, 0, 'READY.')
    const state = page.locator('.macro-progress small')
    await expect(state).toHaveText(['Sent', 'Waiting for output'])
    if (reason === 'escape') await page.keyboard.press('Escape')
    if (reason === 'blur') await page.evaluate(() => window.dispatchEvent(new Event('blur')))
    if (reason === 'disconnect')
      await page.evaluate(() => window.channels[1].onmessage({ event: 'exit', data: { code: 1 } }))
    if (reason === 'timeout') await page.clock.fastForward(31000)
    await expect(page.locator('.macro-summary')).toContainText('Stopped')
    if (reason === 'timeout') await expect(page.getByRole('alert')).toContainText('30 seconds')
    await output(page, 1, 'READY.')
    await expect(state).toHaveText(['Sent', 'Sent · match unconfirmed'])
    expect(await writes(page)).toHaveLength(2)
    expect(await page.evaluate(() => JSON.stringify(localStorage))).not.toContain('READY.')
  })
}

test('group write failure cancels other pending tickets without retrying or claiming delivery', async ({
  page,
}) => {
  await page.evaluate(() => {
    const invoke = window.__TAURI_INTERNALS__.invoke
    window.__TAURI_INTERNALS__.invoke = async (cmd, args) => {
      if (cmd === 'macro_write') {
        window.writes.push({ id: args.id, data: args.data })
        if (args.id === 'shell-2') throw Error('test interruption')
        window.pendingTicket = args.ticket
        return new Promise((resolve) => {
          window.releaseWrite = resolve
        })
      }
      return invoke(cmd, args)
    }
  })
  await prepareGroup(page)
  await expect(page.locator('.macro-summary')).toContainText('#2 · test interruption')
  await expect(page.locator('.macro-progress small')).toHaveText(['Delivery uncertain', 'Delivery uncertain'])
  expect(await page.evaluate(() => !!window.pendingTicket && window.pendingTicket === window.cancelled)).toBe(
    true,
  )
  await page.evaluate(() => window.releaseWrite())
  await output(page, 0, 'READY.')
  expect(await writes(page)).toHaveLength(2)
})

test('group receipt separates completed steps from the unsubmitted next step', async ({ page }) => {
  await terminal(page)
  await terminal(page)
  await page.evaluate((sample) => {
    window.store = [sample]
  }, sample)
  await library(page)
  await button(page, 'Run on multiple terminals').click()
  await button(dialog(page), 'All').click()
  await button(dialog(page), 'Review macro').click()
  await button(dialog(page), 'Start step by step').click()
  await button(page, 'Send step').dblclick({ delay: 20 })
  await expect(page.locator('.macro-dock code')).toHaveText('ls')
  await page.keyboard.press('Escape')
  await expect(page.locator('.macro-summary')).toContainText('Stopped at step 2 · 1 of 2 completed')
  await expect(page.locator('.macro-progress small')).toHaveText(['Not sent', 'Not sent'])
  expect(await writes(page)).toEqual([
    { id: 'shell-1', data: 'pwd\r' },
    { id: 'shell-2', data: 'pwd\r' },
  ])
})

test('a held Enter never activates Stop or submits a newline after a group failure', async ({ page }) => {
  await terminal(page)
  await terminal(page)
  await page.evaluate((sample) => {
    window.store = [sample]
    const invoke = window.__TAURI_INTERNALS__.invoke
    window.__TAURI_INTERNALS__.invoke = (cmd, args) => {
      if (cmd === 'macro_write' && args.id === 'shell-2')
        return new Promise((_, reject) => {
          window.failWrite = () => reject(new Error('offline'))
        })
      return invoke(cmd, args)
    }
  }, sample)
  await library(page)
  await button(page, 'Run on multiple terminals').click()
  await button(dialog(page), 'All').click()
  await button(dialog(page), 'Review macro').click()
  await button(dialog(page), 'Start step by step').click()
  await expect(button(page, 'Send step')).toBeFocused()
  await page.keyboard.down('Enter')
  await expect(button(page, 'Stop · Esc')).toBeFocused()
  await page.keyboard.down('Enter')
  await expect(button(page, 'Stop · Esc')).toBeFocused()
  await page.evaluate(() => window.failWrite())
  await expect(page.locator('.macro-summary')).toBeFocused()
  await page.keyboard.down('Enter')
  await page.keyboard.up('Enter')
  await button(page, 'Dismiss').click()
  await expect(page.locator('.focused .xterm-helper-textarea')).toBeFocused()
  expect(await writes(page)).toEqual([{ id: 'shell-1', data: 'pwd\r' }])
})

for (const timed of [true, false]) {
  test(
    'double-clicking final start keeps the reviewed group running · ' + (timed ? 'timed' : 'manual'),
    async ({ page }) => {
      await terminal(page)
      await terminal(page)
      await page.evaluate((sample) => {
        sample.steps[1].delayMs = 60000
        window.store = [sample]
      }, sample)
      await library(page)
      await button(page, 'Run on multiple terminals').click()
      await button(dialog(page), 'All').click()
      await button(dialog(page), 'Review macro').click()
      if (timed) await dialog(page).getByLabel('Confirm each step').uncheck()
      await button(dialog(page), timed ? 'Run timed macro' : 'Start step by step').dblclick({ delay: 30 })
      await expect(page.locator('.macro-dock code')).toHaveText(timed ? 'ls' : 'pwd', { timeout: 1500 })
      await page.locator('.panehead').first().click()
      await expect(page.locator('.macro-summary')).toContainText('Stopped')
      expect(await writes(page)).toHaveLength(timed ? 2 : 0)
    },
  )
}
