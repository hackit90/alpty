import { test, expect } from '@playwright/test'

// All native and clipboard access is intercepted. The canvas, keyboard and dialogs are real.
const epoch = '91a89878-1f88-44d7-a270-631a5f6ba1e2'
const event = (page, data) => page.evaluate((data) => window.session.onEvent.onmessage(data), data)
const tools = (page, overrides = {}) =>
  event(page, {
    type: 'tools',
    epoch,
    clipboard: true,
    resize: true,
    text: true,
    offered: false,
    reading: false,
    ...overrides,
  })
const input = (page) => page.evaluate(() => window.inputs.flat())
const actions = async (page) => (await input(page)).filter((e) => e.type === 'tool')
const dialog = (page) => page.getByRole('dialog')
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    let callback = 1
    window.isTauri = true
    window.inputs = []
    window.copied = []
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        readText: async () => {
          window.copied.push('automatic read')
          return 'secret'
        },
        writeText: async (value) => window.copied.push(value),
      },
    })
    window.__TAURI_INTERNALS__ = {
      metadata: { currentWindow: { label: 'main' } },
      transformCallback: () => ++callback,
      invoke: async (cmd, args) => {
        switch (cmd) {
          case 'local_info':
            return { username: 'alice', hostname: 'loopback', shell: 'zsh', os: 'macOS' }
          case 'session_list':
          case 'snippet_list':
          case 'tunnel_list':
          case 'macro_list':
            return []
          case 'plugin:event|listen':
            return 1
          case 'rdp_open':
            window.session = args
            return
          case 'rdp_input':
            window.inputs.push(args.events)
            return
          default:
            return null
        }
      },
    }
  })
  await page.goto('/')
  await page.getByLabel('Protocol', { exact: true }).selectOption('rdp')
  await page.getByLabel('Connection target').fill('alice@rdp.example')
  await page.getByLabel('Connection target').press('Enter')
  await dialog(page).getByLabel('Password', { exact: true }).fill('temporary')
  await dialog(page).getByLabel('Remote keyboard layout').selectOption({ label: 'German (Switzerland)' })
  await dialog(page).locator('button[type=submit]').click()
  await page.waitForFunction(() => window.session)
  await event(page, { type: 'ready', width: 1920, height: 1080 })
  await expect(page.locator('.panehead .connected')).toBeVisible()
})

test('Unicode sharing is explicit, bounded, single-use and cancelled when switching to view only', async ({
  page,
}) => {
  const clip = page.getByTitle('RDP clipboard')
  await clip.click()
  await expect(dialog(page)).toContainText('unavailable')
  await tools(page)
  const send = dialog(page).getByRole('button', { name: 'Share text' })
  const draft = dialog(page).getByLabel('To remote desktop')
  expect(await actions(page)).toEqual([])
  await draft.fill('é'.repeat(32769))
  await expect(send).toBeDisabled()
  await draft.fill('Zürich\nLuzern 🏔')
  await send.click()
  await expect
    .poll(() => actions(page))
    .toEqual([{ type: 'tool', epoch, action: { kind: 'offer', text: 'Zürich\nLuzern 🏔' } }])
  await tools(page, { offered: true, text: false })
  await expect(dialog(page).getByRole('button', { name: 'Revoke' })).toBeVisible()
  await expect(draft).toHaveValue('')
  await page.keyboard.press('Escape')
  await page.getByTitle('View only').click()
  await expect.poll(async () => (await actions(page)).at(-1)?.action.kind).toBe('clear')
  await expect(clip).toBeDisabled()
  await expect(page.getByTitle('Remote resolution')).toBeDisabled()
  await expect(page.getByTitle('Send keyboard shortcut')).toBeDisabled()
  expect(await page.evaluate(() => window.copied)).toEqual([])
  expect(await page.evaluate(() => JSON.stringify(localStorage))).not.toContain('Zürich')
})

test('incoming text requires a preview and a separate copy, stale or unsolicited data is ignored', async ({
  page,
}) => {
  await tools(page)
  await page.getByTitle('RDP clipboard').click()
  const received = dialog(page).getByLabel('From remote desktop')
  const deliver = (request, text) =>
    event(page, { type: 'clipboard', epoch, status: 'received', request, text })
  await deliver(1, 'unsolicited')
  await expect(received).toHaveValue('')
  await dialog(page).getByRole('button', { name: 'Read text' }).click()
  await expect.poll(async () => (await actions(page)).length).toBe(1)
  await deliver(2, 'stale')
  await expect(received).toHaveValue('')
  await deliver(1, 'Genève 🧑‍💻')
  await expect(received).toHaveValue('Genève 🧑‍💻')
  await deliver(1, 'replay')
  await expect(received).toHaveValue('Genève 🧑‍💻')
  expect(await page.evaluate(() => window.copied)).toEqual([])
  await dialog(page).getByRole('button', { name: 'Copy text' }).click()
  expect(await page.evaluate(() => window.copied)).toEqual(['Genève 🧑‍💻'])
  await event(page, { type: 'reconnecting', attempt: 1, seconds: 2 })
  await expect(dialog(page)).toHaveCount(0)
  await event(page, { type: 'ready', width: 1280, height: 720 })
  await page.getByTitle('RDP clipboard').click()
  await expect(dialog(page)).toContainText('unavailable')
  await tools(page, { epoch: epoch.replace('91a', '751') })
  await expect(dialog(page).getByLabel('From remote desktop')).toHaveValue('')
})

test('Swiss keyboard scancodes, shortcut release and pointer mapping with a scaled desktop', async ({
  page,
}) => {
  expect(await page.evaluate(() => window.session.keyboardLayout)).toBe(0x0807)
  await page.setViewportSize({ width: 900, height: 610 })
  const canvas = page.locator('.remote-screen canvas')
  await canvas.evaluate((el) => {
    for (const type of ['keydown', 'keyup'])
      el.dispatchEvent(new KeyboardEvent(type, { code: 'KeyY', key: 'z', bubbles: true }))
    const r = el.getBoundingClientRect()
    el.dispatchEvent(
      new PointerEvent('pointermove', { clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 }),
    )
  })
  await expect
    .poll(async () => (await input(page)).filter((v) => v.type === 'key'))
    .toEqual([
      { type: 'key', scancode: 0x15, down: true },
      { type: 'key', scancode: 0x15, down: false },
    ])
  await expect
    .poll(async () => (await input(page)).filter((v) => v.type === 'move'))
    .toContainEqual({ type: 'move', x: 960, y: 540 })
  await page.getByTitle('Send keyboard shortcut').click()
  await dialog(page).getByRole('button', { name: 'Ctrl+Shift+Esc' }).click()
  await expect
    .poll(async () =>
      (await input(page))
        .filter((v) => v.type === 'key')
        .slice(-6)
        .map((v) => (v.down ? v.scancode : -v.scancode)),
    )
    .toEqual([29, 42, 1, -1, -42, -29])
  await expect(canvas).toBeFocused()
})

test('resolution and DPI use Display Control only after negotiation and honor the reported size', async ({
  page,
}) => {
  await page.getByTitle('Remote resolution').click()
  await expect(dialog(page)).toContainText('no Display Control')
  await tools(page)
  await dialog(page).getByLabel('Desktop resolution').selectOption('1280x720')
  await dialog(page).getByLabel('Desktop scaling').selectOption('150')
  await dialog(page).getByRole('button', { name: 'Apply resolution' }).click()
  await expect
    .poll(() => actions(page))
    .toEqual([{ type: 'tool', epoch, action: { kind: 'resize', width: 1280, height: 720, scale: 150 } }])
  await expect(dialog(page)).toContainText('1920 × 1080')
  await event(page, { type: 'ready', width: 1280, height: 720 })
  await expect(dialog(page)).toContainText('1280 × 720')
  await expect(page.locator('canvas')).toHaveAttribute('width', '1280')
})
test('a failed clipboard IPC leaves the local draft available and does not close the desktop', async ({
  page,
}) => {
  await tools(page)
  await page.evaluate(() => {
    const invoke = window.__TAURI_INTERNALS__.invoke
    window.__TAURI_INTERNALS__.invoke = (cmd, args) =>
      cmd === 'rdp_input' && args.events[0]?.type === 'tool' ? Promise.reject('busy') : invoke(cmd, args)
  })
  await page.getByTitle('RDP clipboard').click()
  await dialog(page).getByLabel('To remote desktop').fill('temporary draft')
  await dialog(page).getByRole('button', { name: 'Share text' }).click()
  await expect(dialog(page).getByRole('status')).toContainText('Try again')
  await expect(dialog(page).getByLabel('To remote desktop')).toHaveValue('temporary draft')
  await page.keyboard.press('Escape')
  await expect(page.locator('.panehead .connected')).toBeVisible()
})

for (const result of ['acknowledged', 'rejected']) {
  test(`a delayed ${result} share cannot change a reopened clipboard dialog`, async ({ page }) => {
    await tools(page)
    await page.evaluate((result) => {
      const invoke = window.__TAURI_INTERNALS__.invoke
      window.__TAURI_INTERNALS__.invoke = (cmd, args) => {
        if (cmd === 'rdp_input' && args.events[0]?.action?.kind === 'offer') {
          return new Promise((resolve, reject) => {
            window.finishOffer = result === 'acknowledged' ? resolve : () => reject('busy')
          })
        }
        return invoke(cmd, args)
      }
    }, result)
    const clip = page.getByTitle('RDP clipboard')
    const draft = dialog(page).getByLabel('To remote desktop')
    await clip.click()
    await draft.fill('same draft')
    await dialog(page).getByRole('button', { name: 'Share text' }).click()
    await page.waitForFunction(() => window.finishOffer)
    await page.keyboard.press('Escape')
    await clip.click()
    await draft.fill('same draft')
    await page.evaluate(async () => {
      window.finishOffer()
      await new Promise(requestAnimationFrame)
    })
    await expect(draft).toHaveValue('same draft')
    await expect(dialog(page).getByRole('status')).toHaveCount(0)
  })
}

test('a late resize failure from before reconnect leaves the current resolution dialog usable', async ({
  page,
}) => {
  await tools(page)
  await page.evaluate(() => {
    const invoke = window.__TAURI_INTERNALS__.invoke
    window.__TAURI_INTERNALS__.invoke = (cmd, args) =>
      cmd === 'rdp_input' && args.events[0]?.action?.kind === 'resize'
        ? new Promise((_, reject) => (window.failResize = () => reject('disconnected')))
        : invoke(cmd, args)
  })
  const resolution = page.getByTitle('Remote resolution')
  await resolution.click()
  await dialog(page).getByLabel('Desktop resolution').selectOption('1280x720')
  await dialog(page).getByRole('button', { name: 'Apply resolution' }).click()
  await page.waitForFunction(() => window.failResize)
  await event(page, { type: 'reconnecting', attempt: 1, seconds: 2 })
  await expect(dialog(page)).toHaveCount(0)
  await event(page, { type: 'ready', width: 1920, height: 1080 })
  await tools(page, { epoch: '91a89878-1f88-44d7-a270-631a5f6ba1e3' })
  await resolution.click()
  await page.evaluate(async () => {
    window.failResize()
    await new Promise(requestAnimationFrame)
  })
  await expect(dialog(page).getByRole('status')).toHaveCount(0)
  await expect(dialog(page).getByRole('button', { name: 'Apply resolution' })).toBeEnabled()
})

test('a failed revoke remains visible and retry waits for native acknowledgement', async ({ page }) => {
  await tools(page, { offered: true, text: false })
  await page.evaluate(() => {
    const invoke = window.__TAURI_INTERNALS__.invoke
    window.clearCount = 0
    window.__TAURI_INTERNALS__.invoke = (cmd, args) => {
      if (cmd === 'rdp_input' && args.events[0]?.action?.kind === 'clear') {
        if (++window.clearCount <= 3) return Promise.reject('busy')
        return new Promise((resolve) => (window.ackClear = resolve))
      }
      return invoke(cmd, args)
    }
  })
  await page.getByTitle('RDP clipboard').click()
  await dialog(page).getByRole('button', { name: 'Revoke' }).click()
  await expect(dialog(page).getByRole('alert')).toContainText('still be active')
  await dialog(page).getByRole('button', { name: 'Retry revocation' }).click()
  await expect(dialog(page).getByText('Revoking…')).toBeVisible()
  await page.evaluate(() => window.ackClear())
  await expect(dialog(page).getByText('Revoking…')).toHaveCount(0)
  await expect(dialog(page).getByRole('button', { name: 'Revoke' })).toHaveCount(0)
  expect(await page.evaluate(() => window.clearCount)).toBe(4)
})

test('automatic revocation retries in view-only mode and stays actionable after failure', async ({
  page,
}) => {
  await tools(page, { offered: true, text: false })
  await page.evaluate(() => {
    const invoke = window.__TAURI_INTERNALS__.invoke
    window.clearCount = 0
    window.__TAURI_INTERNALS__.invoke = (cmd, args) => {
      if (cmd === 'rdp_input' && args.events[0]?.action?.kind === 'clear' && ++window.clearCount <= 3)
        return Promise.reject('busy')
      return invoke(cmd, args)
    }
  })
  await page.getByTitle('View only').click()
  await expect(page.getByRole('alert')).toContainText('Retry revocation')
  await page.getByRole('button', { name: 'Retry revocation' }).click()
  await expect(page.getByRole('alert')).toHaveCount(0)
  expect(await page.evaluate(() => window.clearCount)).toBe(4)
  await expect(page.getByTitle('RDP clipboard')).toBeDisabled()
})

test('deactivation revokes an offer even before its native reply or clipboard status', async ({ page }) => {
  await tools(page)
  await page.evaluate(() => {
    const invoke = window.__TAURI_INTERNALS__.invoke
    window.__TAURI_INTERNALS__.invoke = (cmd, args) => {
      if (cmd === 'rdp_input' && args.events[0]?.action?.kind === 'offer') {
        window.inputs.push(args.events)
        return new Promise((resolve) => (window.finishOffer = resolve))
      }
      return invoke(cmd, args)
    }
  })
  await page.getByTitle('RDP clipboard').click()
  await dialog(page).getByLabel('To remote desktop').fill('temporary text')
  await dialog(page).getByRole('button', { name: 'Share text' }).click()
  await page.waitForFunction(() => window.finishOffer)
  await page.keyboard.press('Escape')
  await page.getByTitle('View only').click()
  await expect.poll(async () => (await actions(page)).map((e) => e.action.kind)).toEqual(['offer', 'clear'])
  await page.evaluate(() => window.finishOffer())
  await expect(page.getByTitle('RDP clipboard')).toBeDisabled()
})
