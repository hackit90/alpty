import { test, expect } from '@playwright/test'

// Exercise noVNC's actual RFB handshake and clipboard events. No real network
// connection, host clipboard, credentials or user files participate.
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    let id = 0
    window.isTauri = true
    window.clipboardCalls = []
    window.messages = []
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        readText: async () => {
          window.clipboardCalls.push('read')
          return 'local-secret'
        },
        writeText: async (text) => window.clipboardCalls.push(text),
      },
    })
    window.__TAURI_INTERNALS__ = {
      metadata: { currentWindow: { label: 'main' } },
      transformCallback: () => ++id,
      invoke: async (cmd, args) => {
        switch (cmd) {
          case 'local_info':
            return { shell: 'zsh', hostname: 'localhost', username: 'alice', os: 'macOS' }
          case 'session_list':
          case 'snippet_list':
            return []
          case 'plugin:event|listen':
            return 1
          case 'tunnel_list':
            return [
              {
                mode: 'local',
                id: 'forward',
                bind_host: '127.0.0.1',
                bind_port: 5900,
                target_host: 'lab',
                target_port: 5900,
              },
            ]
          case 'vnc_open':
            window.packets = [
              [1, 1],
              [0, 0, 0, 0],
              [0, 2, 0, 1, 32, 24, 0, 1, 0, 255, 0, 255, 0, 255, 16, 8, 0, 0, 0, 0, 0, 0, 0, 3, 82, 70, 66],
            ]
            return new TextEncoder().encode('RFB 003.008\n').buffer
          case 'vnc_read':
            if (window.packets.length) return window.packets.shift()
            return new Promise((resolve) => {
              window.receive = resolve
            })
          case 'vnc_write':
            if (args.data[0] === 6) window.messages.push(args.data)
            return
          default:
            return null
        }
      },
    }
  })
  await page.goto('/')
})

async function connect(page, tunnel = false) {
  await page.getByLabel('Protocol', { exact: true }).selectOption('vnc')
  await page.getByLabel('Connection target').fill(tunnel ? '127.0.0.1:5900' : 'lab.test')
  await page.getByLabel('Connection target').press('Enter')
  const form = page.locator('dialog')
  if (tunnel) await form.getByLabel('Use an active SSH tunnel').selectOption('forward')
  else await form.getByLabel(/trust this network/).check()
  await form.locator('button[type=submit]').click()
  await expect(page.locator('.panehead .connected')).toBeVisible()
}
async function receive(page, data) {
  await page.waitForFunction(() => window.receive)
  await page.evaluate((packet) => {
    const resolve = window.receive
    window.receive = undefined
    resolve(packet)
  }, data)
  if (data.length) await page.waitForFunction(() => window.receive)
}
const calls = (page) => page.evaluate(() => window.clipboardCalls)
const messages = (page) => page.evaluate(() => window.messages)
const clipboard = (page) => page.getByRole('button', { name: 'VNC clipboard' })

test('VNC text moves only on explicit actions and server requests cannot replay it', async ({ page }) => {
  await connect(page)
  // Extended capabilities, followed by a standard ServerCutText.
  await receive(page, [3, 0, 0, 0, 255, 255, 255, 248, 31, 0, 0, 1, 0, 0, 0, 0])
  await receive(page, [3, 0, 0, 0, 0, 0, 0, 4, 99, 97, 102, 233])
  await clipboard(page).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByRole('alert')).toContainText('unencrypted')
  await expect(dialog.getByLabel('From remote desktop')).toHaveValue('café')
  await receive(page, [3, 0, 0, 0, 0, 0, 0, 1, 65])
  const draft = dialog.getByLabel('To remote desktop')
  await draft.fill('Grüße')
  expect(await calls(page)).toEqual([])
  expect(await messages(page)).toHaveLength(1) // capabilities only
  await dialog.getByRole('button', { name: 'Copy text' }).click()
  expect(await calls(page)).toEqual(['café'])
  await dialog.getByRole('button', { name: 'Send text' }).click()
  await expect(draft).toHaveValue('')
  await expect.poll(() => messages(page)).toHaveLength(2)
  expect((await messages(page))[1]).toEqual([6, 0, 0, 0, 0, 0, 0, 5, 71, 114, 252, 223, 101])
  // Even an extended Request must not trigger another transfer.
  await receive(page, [3, 0, 0, 0, 255, 255, 255, 252, 2, 0, 0, 1])
  await draft.fill('unsent private text')
  await receive(page, [])
  await expect(dialog).toHaveCount(0)
  await expect(page.getByText('Reconnect', { exact: true })).toBeVisible()
  expect(await messages(page)).toHaveLength(2)
  expect(await calls(page)).toEqual(['café'])
  expect(await page.evaluate(() => JSON.stringify(localStorage))).not.toContain('private text')
})

test('VNC clipboard respects view-only mode, tunnel identity, byte limit and Latin-1', async ({ page }) => {
  await connect(page, true)
  await page.getByTitle('View only').click()
  await expect(clipboard(page)).toBeDisabled()
  await page.getByTitle('View only').click()
  await receive(page, [3, 0, 0, 0, 0, 0, 64, 1, ...Array(16385).fill(65)])
  await clipboard(page).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByRole('alert')).toHaveCount(0)
  await expect(dialog.getByRole('button', { name: 'Copy text' })).toBeDisabled()
  const send = dialog.getByRole('button', { name: 'Send text' })
  const draft = dialog.getByLabel('To remote desktop')
  await draft.fill('Γειά')
  await expect(send).toBeDisabled()
  await expect(dialog.getByRole('alert')).toContainText('Latin-1')
  await draft.fill('a'.repeat(16385))
  await expect(send).toBeDisabled()
  await expect(dialog.getByRole('alert')).toContainText('16 KiB')
  await page.keyboard.press('Escape')
  await clipboard(page).click()
  await expect(draft).toHaveValue('')
  expect(await calls(page)).toEqual([])
  expect(await messages(page)).toEqual([])
})
