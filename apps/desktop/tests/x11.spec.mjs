import { test, expect } from '@playwright/test'

// Mock only the native IPC boundary. Real X11 setup, drawing, input and
// teardown are handled by the bundled server in its sandboxed webview frame.
test('X11 over SSH renders an isolated window and sends its input back to the client', async ({ page }) => {
  await page.addInitScript(() => {
    if (parent !== window) return
    window.isTauri = true
    window.replies = []
    let counter = 0
    window.__TAURI_INTERNALS__ = {
      metadata: { currentWindow: { label: 'main' } },
      transformCallback: () => ++counter,
      invoke: async (cmd, args) => {
        switch (cmd) {
          case 'session_list':
          case 'snippet_list':
          case 'serial_list_ports':
          case 'tunnel_list':
            return []
          case 'local_info':
            return { shell: 'zsh', hostname: 'localhost', username: 'alice', os: 'macOS' }
          case 'plugin:event|listen':
            return 1
          case 'ssh_connect_cmd':
            window.x11 = args.onX11
            return { id: 'native-ssh', host_key_status: 'KnownOk' }
          case 'x11_send':
            if (args.message.type === 'data') window.replies.push(args.message.data)
            return
          default:
            return null
        }
      },
    }
  })

  await page.goto('/')
  await page.getByLabel('Protocol', { exact: true }).selectOption('x11')
  await page.getByLabel('Connection target').fill('alice@x11.example')
  await page.getByLabel('Connection target').press('Enter')
  await page.getByLabel('Authentication').selectOption('agent')
  await page.locator('dialog button[type=submit]').click()
  const display = page.getByRole('region', { name: 'X11 display' })
  await expect(display).toContainText('Ready')
  const iframe = display.frameLocator('iframe')
  expect(await iframe.locator('html').evaluate(() => window.origin)).toBe('null')

  const send = (bytes) =>
    page.evaluate((data) => window.x11.onmessage({ id: 'app', type: 'data', data }), bytes.toString('base64'))
  const response = async (index) => {
    await page.waitForFunction((i) => window.replies.length > i, index)
    return Buffer.from(await page.evaluate((i) => window.replies[i], index), 'base64')
  }
  // Auth was removed by the trusted Rust transport. All fields below are
  // little-endian. Use the negotiated XID base and root, not hard-coded IDs.
  await send(Buffer.from([108, 0, 11, 0, 0, 0, 0, 0, 0, 0, 0, 0]))
  const setup = await response(0)
  expect(setup[0]).toBe(1)
  const root = setup.readUInt32LE(40 + Math.ceil(setup.readUInt16LE(24) / 4) * 4 + setup[29] * 8)
  const xid = setup.readUInt32LE(12) | 1
  const requests = Buffer.alloc(40 + 8 + 4)
  requests[0] = 1 // CreateWindow
  requests[2] = 10
  requests.writeUInt32LE(xid, 4)
  requests.writeUInt32LE(root, 8)
  requests.writeUInt16LE(42, 12)
  requests.writeUInt16LE(55, 14)
  requests.writeUInt16LE(200, 16)
  requests.writeUInt16LE(120, 18)
  requests[22] = 1 // InputOutput
  requests.writeUInt32LE(2 | 0x800, 28) // background pixel + event mask
  requests.writeUInt32LE(0xed9bb3, 32)
  requests.writeUInt32LE(4, 36) // ButtonPress
  requests[40] = 8 // MapWindow
  requests[42] = 2
  requests.writeUInt32LE(xid, 44)
  requests[48] = 43 // GetInputFocus
  requests[50] = 1
  await send(requests)
  expect((await response(1))[0]).toBe(1)
  const canvas = iframe.locator('.x11-wasm-window > canvas').first()
  await expect(canvas).toBeVisible()
  // Brave's canvas privacy protection can perturb the low bit of an RGB value.
  const pixel = await canvas.evaluate((el) => Array.from(el.getContext('2d').getImageData(15, 15, 1, 1).data))
  for (const [index, channel] of [237, 155, 179, 255].entries()) {
    expect(Math.abs(pixel[index] - channel)).toBeLessThanOrEqual(1)
  }
  await display.getByTitle('Expand display').click()
  await iframe.locator('.x11-wasm-window').first().click()
  expect((await response(2))[0]).toBe(4)
  await display.getByTitle('Show terminal').click()
  await page.locator('header select[data-language]').selectOption('de')
  await expect(page.locator('.xdisplay')).toContainText('1 verbunden')
  await page.evaluate(() => window.x11.onmessage({ type: 'close', id: 'app' }))
  await expect(canvas).toHaveCount(0)
  await expect(page.locator('.xdisplay')).toContainText('Bereit')
})
