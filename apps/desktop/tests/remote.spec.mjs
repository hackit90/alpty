import { test, expect } from '@playwright/test'

// Keep the native boundary in memory. The actual VNC client parses RFB bytes,
// and the graphical tabs use their production rendering and input code.
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    if (parent !== window) return
    let index = 1
    window.isTauri = true
    window.calls = []
    window.answers = []
    window.__TAURI_INTERNALS__ = {
      metadata: { currentWindow: { label: 'main' } },
      transformCallback: () => ++index,
      invoke: async (cmd, args) => {
        window.calls.push([cmd, args])
        switch (cmd) {
          case 'vault_is_unlocked':
            return true
          case 'vault_entry_list':
            return [
              { id: 'p1', kind: 'password', label: 'Desktop', username: 'alice' },
              { id: 'k1', kind: 'ssh_key', label: 'SSH key' },
            ]
          case 'local_info':
            return { shell: 'zsh', hostname: 'localhost', username: 'alice', os: 'macOS' }
          case 'session_list':
          case 'sftp_list':
          case 'snippet_list':
          case 'tunnel_list':
            return []
          case 'sftp_home':
            return '/'
          case 'plugin:event|listen':
            return 1
          case 'ssh_connect_cmd': {
            window.ssh = args.onEvent || args.onDisconnect
            let result = window.answers.shift()
            if (typeof result === 'string') throw result
            return result || { id: 'session-' + ++index, host_key_status: 'KnownOk' }
          }
          case 'ssh_write':
            if (window.failWrite) throw 'SSH closed'
            return
          case 'rdp_open':
            window.rdp = args
            return
          case 'vnc_open':
            return new TextEncoder().encode('RFB 003.008\n').buffer
          case 'vnc_read': {
            const bytes = window.answers.shift()
            if (bytes) return bytes.length > 4 ? bytes : new Uint8Array(bytes).buffer
            return new Promise((resolve) => {
              window.nextVnc = resolve
            })
          }
          default:
            return null
        }
      },
    }
  })
  await page.goto('/')
})
const connect = async (page, protocol, target) => {
  await page.getByLabel('Protocol', { exact: true }).selectOption(protocol)
  await page.getByLabel('Connection target').fill(target)
  await page.getByLabel('Connection target').press('Enter')
  return page.locator('dialog')
}
const submit = (page) => page.locator('dialog button[type=submit]').click()
const calls = (page, cmd) =>
  page.evaluate((cmd) => window.calls.filter((c) => c[0] === cmd).map((c) => c[1]), cmd)
const pixel = (page) =>
  page
    .locator('.remote-screen canvas')
    .first()
    .evaluate((el) => Array.from(el.getContext('2d').getImageData(0, 0, 1, 1).data))
const lost = (page) =>
  page.evaluate(() =>
    window.ssh.onmessage({ event: 'error', data: { message: 'SSH transport: disconnected' } }),
  )
// Privacy-enabled Chromium builds may perturb one bit on canvas readback.
async function expectColor(page) {
  await expect
    .poll(async () => {
      const actual = await pixel(page)
      return Math.max(...[12, 90, 220, 255].map((v, i) => Math.abs(v - actual[i])))
    })
    .toBeLessThanOrEqual(1)
}
test('jump and destination identities and passwords remain separate', async ({ page }) => {
  await page.setViewportSize({ width: 900, height: 610 })
  await page.evaluate(() => {
    window.answers = [
      { id: '', host_key_status: 'Unknown', trust_target: 'gateway', fingerprint: 'SHA256:GATE' },
      { id: '', host_key_status: 'Unknown', trust_target: 'destination', fingerprint: 'SHA256:HOST' },
    ]
  })
  const form = await connect(page, 'ssh', 'alice@target.example')
  await form.locator('input[type=password]').fill('target-only')
  await form.getByLabel('Use an SSH jump host').check()
  await form.locator('.gateway input').first().fill('gate.example')
  await form.getByLabel('Jump username').fill('bob')
  await form.getByLabel('Jump authentication').selectOption('password')
  await form.getByLabel('Jump password').fill('gate-only')
  await form.getByLabel('Save as session').check()
  await submit(page)
  await expect(page.locator('.trust')).toContainText('bob@gate.example:22')
  await page.getByText('Trust and connect').click()
  await expect(page.locator('.trust')).toContainText('alice@target.example')
  await page.getByText('Trust and connect').click()
  await expect(page.locator('.panehead .connected')).toBeVisible()
  const [a, b, c] = await calls(page, 'ssh_connect_cmd')
  expect(a.password).toBe('target-only')
  expect(a.jump.password).toBe('gate-only')
  expect(b.jump.trustFingerprint).toBe('SHA256:GATE')
  expect(b.trustFingerprint).toBeUndefined()
  expect(c.trustFingerprint).toBe('SHA256:HOST')
  expect(c.jump.trustFingerprint).toBe('SHA256:GATE')
  expect(JSON.stringify(await calls(page, 'session_save'))).not.toContain('-only')
  expect(await page.evaluate(() => JSON.stringify(localStorage))).not.toContain('-only')
  await lost(page)
  await expect(page.getByText('Reconnect', { exact: true })).toBeVisible()
})
test('a write error racing network loss retries via the original hop, normal logout stops', async ({
  page,
}) => {
  const form = await connect(page, 'ssh', 'alice@target.example')
  await form.getByLabel('Authentication').selectOption('agent')
  await form.getByLabel('Use an SSH jump host').check()
  await form.locator('.gateway input').first().fill('gate.example')
  await form.getByLabel('Reconnect automatically').check()
  await submit(page)
  await expect(page.locator('.panehead .connected')).toBeVisible()
  await page.evaluate(() => (window.failWrite = true))
  await page.locator('.xterm-helper-textarea').press('x')
  await expect.poll(async () => (await calls(page, 'ssh_write')).length).toBe(1)
  await lost(page)
  await expect(page.getByRole('status')).toContainText('1/3')
  await expect.poll(async () => (await calls(page, 'ssh_connect_cmd')).length).toBe(2)
  await expect(page.locator('.panehead .connected')).toBeVisible()
  expect((await calls(page, 'ssh_connect_cmd'))[1].jump).toMatchObject({
    host: 'gate.example',
    useAgent: true,
  })
  expect(await calls(page, 'ssh_write')).toHaveLength(1)
  await page.evaluate(() => window.ssh.onmessage({ event: 'exit', data: { code: 255 } }))
  await expect(page.getByText('Reconnect', { exact: true })).toBeVisible()
  await expect(page.getByText(/Reconnecting in/)).toHaveCount(0)
})
test('SFTP reconnect stops when vault or login fails and does not replay transfers', async ({ page }) => {
  await page.evaluate(
    () => (window.answers = [{ id: 'test', host_key_status: 'KnownOk' }, 'Authentication rejected']),
  )
  const form = await connect(page, 'sftp', 'alice@target.example')
  await form.getByLabel('Authentication').selectOption('agent')
  await form.getByLabel('Reconnect automatically').check()
  await submit(page)
  await expect(page.locator('.panehead .connected')).toBeVisible()
  await lost(page)
  await expect(page.locator('.errline')).toContainText('Authentication rejected')
  expect(await calls(page, 'ssh_connect_cmd')).toHaveLength(2)
  expect(await calls(page, 'sftp_prepare')).toHaveLength(0)
  expect(await calls(page, 'sftp_transfer')).toHaveLength(0)
})
test('RDP verifies the certificate, draws RGBA, forwards input, pauses on retry and cleans up', async ({
  page,
}) => {
  const form = await connect(page, 'rdp', 'alice@pc.example')
  await form.getByLabel('Password', { exact: true }).fill('temporary-rdp')
  await form.getByLabel('Reconnect automatically').check()
  await form.getByLabel('Save as session').check()
  await submit(page)
  await page.waitForFunction(() => window.rdp)
  expect((await calls(page, 'rdp_open'))[0].autoReconnect).toBe(true)
  expect(JSON.stringify(await calls(page, 'session_save'))).not.toContain('temporary-rdp')
  await page.evaluate(() =>
    window.rdp.onEvent.onmessage({ type: 'certificate', reason: 'Test CA', fingerprint: '01020304' }),
  )
  await expect(page.getByText('01020304')).toBeVisible()
  expect(await calls(page, 'rdp_trust')).toHaveLength(0)
  await page.getByText('Trust once').click()
  expect((await calls(page, 'rdp_trust'))[0].fingerprint).toBe('01020304')
  await page.evaluate(() => {
    window.rdp.onEvent.onmessage({ type: 'ready', width: 1280, height: 720 })
    window.rdp.onFrame.onmessage(new Uint8Array([0, 0, 0, 0, 1, 0, 1, 0, 12, 90, 220, 255]).buffer)
  })
  await expect(page.locator('.panehead .connected')).toBeVisible()
  await expectColor(page)
  expect(await calls(page, 'rdp_ack')).toHaveLength(1)
  await page.evaluate(() => window.rdp.onFrame.onmessage([0, 0, 0, 0, 1, 0, 1, 0, 12, 90, 220, 255]))
  await expectColor(page)
  expect(await calls(page, 'rdp_ack')).toHaveLength(2)
  await page.locator('.remote-screen canvas').press('a')
  await page.locator('.remote-screen canvas').hover()
  await page.mouse.down()
  await page.mouse.down({ button: 'right' })
  await page.mouse.up()
  await page.mouse.up({ button: 'right' })
  await page.getByTitle('Send Ctrl+Alt+Delete').click()
  const inputs = (await calls(page, 'rdp_input')).flatMap((c) => c.events)
  expect(inputs.filter((e) => e.type === 'button').map(({ button, down }) => [button, down])).toEqual([
    [0, true],
    [2, true],
    [0, false],
    [2, false],
  ])
  expect(inputs).toContainEqual({ type: 'key', scancode: 30, down: true })
  expect(inputs).toContainEqual({ type: 'key', scancode: 0xe053, down: true })
  await page.evaluate(() => window.rdp.onEvent.onmessage({ type: 'reconnecting', attempt: 1, seconds: 2 }))
  await expect(page.locator('.trust')).toContainText('1/3')
  await page.locator('.trust button').click()
  await expect(page.getByText('Reconnect', { exact: true })).toBeVisible()
  expect(await calls(page, 'rdp_close')).toHaveLength(1)
  expect(await calls(page, 'remote_desktop_open')).toHaveLength(0)
})
test('noVNC negotiates RFB 3.8 and paints a real rectangle over native IPC', async ({ page }) => {
  await page.evaluate(
    () =>
      (window.answers = [
        [1, 1],
        [0, 0, 0, 0],
        [0, 2, 0, 1, 32, 24, 0, 1, 0, 255, 0, 255, 0, 255, 16, 8, 0, 0, 0, 0, 0, 0, 0, 3, 82, 70, 66],
        [0, 0, 0, 1, 0, 0, 0, 0, 0, 2, 0, 1, 0, 0, 0, 0, 12, 90, 220, 0, 40, 50, 60, 0],
      ]),
  )
  const form = await connect(page, 'vnc', 'pc.example')
  await submit(page)
  await expect(form.getByRole('alert')).toContainText('Confirm')
  expect(await calls(page, 'vnc_open')).toHaveLength(0)
  await form.getByLabel(/trust this network/).check()
  await submit(page)
  await expect(page.locator('.panehead .connected')).toBeVisible()
  await expectColor(page)
  const writes = await calls(page, 'vnc_write')
  expect(String.fromCharCode(...writes[0].data)).toBe('RFB 003.008\n')
  await page.getByTitle('Send Ctrl+Alt+Delete').click()
  await expect.poll(async () => (await calls(page, 'vnc_write')).length).toBeGreaterThan(writes.length)
  await page.evaluate(() => window.nextVnc(new ArrayBuffer(0)))
  await expect(page.getByText('Reconnect', { exact: true })).toBeVisible()
  expect(await calls(page, 'vnc_close')).toHaveLength(1)
  expect(await calls(page, 'remote_desktop_open')).toHaveLength(0)
})

test('local, reverse and authenticated SOCKS5 forwarding share the active SSH session', async ({ page }) => {
  const form = await connect(page, 'ssh', 'alice@target.example')
  await form.getByLabel('Authentication').selectOption('agent')
  await submit(page)
  await expect(page.locator('.panehead .connected')).toBeVisible()
  await page.locator('.navlink[aria-label="SSH tunnels"]').click()
  for (const [index, mode] of ['local', 'remote', 'dynamic'].entries()) {
    await page.getByRole('button', { name: 'New tunnel' }).click()
    const dialog = page.locator('dialog')
    await dialog.getByLabel('Forwarding').selectOption(mode)
    await dialog.locator('[name=port]').fill(mode === 'remote' ? '0' : '9292')
    if (mode === 'dynamic') await dialog.getByLabel('SOCKS5 password').fill('random-demo-pass')
    else await dialog.getByLabel('Destination port').fill('9000')
    await dialog.getByText('Open tunnel').click()
    await expect(dialog).toHaveCount(0)
    const arg = (await calls(page, 'tunnel_open'))[index]
    expect(arg.mode).toBe(mode)
    expect(arg.bindHost).toBe('127.0.0.1')
    expect(arg.socksPassword).toBe(mode === 'dynamic' ? 'random-demo-pass' : undefined)
  }
  expect(await page.evaluate(() => JSON.stringify(localStorage))).not.toContain('random-demo-pass')
})

test('cancelled retry never opens another SSH session', async ({ page }) => {
  const form = await connect(page, 'ssh', 'alice@target.example')
  await form.getByLabel('Authentication').selectOption('agent')
  await form.getByLabel('Reconnect automatically').check()
  await submit(page)
  await expect(page.locator('.panehead .connected')).toBeVisible()
  await page.clock.install()
  await lost(page)
  await page.locator('.errline').getByText('Cancel').click()
  await page.clock.fastForward(30000)
  await expect(page.getByText('Reconnect', { exact: true })).toBeVisible()
  expect(await calls(page, 'ssh_connect_cmd')).toHaveLength(1)
})

test('saved VNC addresses require fresh consent and an active forward is identified by ID', async ({
  page,
}) => {
  await page.evaluate(() => {
    const original = window.__TAURI_INTERNALS__.invoke
    window.__TAURI_INTERNALS__.invoke = async (cmd, args) => {
      if (cmd === 'tunnel_list')
        return [
          {
            mode: 'local',
            id: 'live-forward',
            bind_host: '127.0.0.1',
            bind_port: 15900,
            target_host: 'pc.example',
            target_port: 5900,
          },
        ]
      return original(cmd, args)
    }
  })
  await page.clock.install()
  const form = await connect(page, 'vnc', '127.0.0.1:15900')
  await submit(page)
  expect(await calls(page, 'vnc_open')).toHaveLength(0)
  await form.getByLabel('Use an active SSH tunnel').selectOption('live-forward')
  await form.getByLabel('Save as session').check()
  await submit(page)
  await expect.poll(async () => (await calls(page, 'vnc_open')).length).toBe(1)
  expect((await calls(page, 'vnc_open'))[0]).toMatchObject({
    allowDirect: false,
    tunnelId: 'live-forward',
    host: '127.0.0.1',
    port: 15900,
  })
  expect(JSON.stringify(await calls(page, 'session_save'))).not.toContain('live-forward')
  await page.clock.fastForward(31000)
  await expect(page.locator('.errline')).toContainText('VNC handshake timed out')
})
test('SFTP follows only on request, never runs shell commands, and manual navigation disables following', async ({
  page,
}) => {
  const form = await connect(page, 'ssh', 'alice@target.example')
  await form.getByLabel('Authentication').selectOption('agent')
  await submit(page)
  const path = page.getByLabel('Path', { exact: true })
  await expect(path).toHaveValue('/')
  const osc = (value) =>
    page.evaluate(
      (value) => window.ssh.onmessage({ event: 'data', data: { data: '\x1b]7;' + value + '\x07' } }),
      value,
    )
  await osc('file://host/home/test%20path')
  await expect(page.getByTitle('Go to terminal directory · /home/test path')).toBeVisible()
  await expect(path).toHaveValue('/')
  const follow = page.getByTitle('Follow terminal folder')
  await follow.click()
  await expect(path).toHaveValue('/home/test path')
  await osc('file://host/new')
  await expect(path).toHaveValue('/new')
  await osc('file://host/bad%0Apath')
  await expect(page.getByText(/Waiting for the shell/)).toBeVisible()
  await expect(path).toHaveValue('/new')
  await page.getByTitle('Home directory').click()
  await expect(follow).toHaveAttribute('aria-pressed', 'false')
  await expect(path).toHaveValue('/')
  expect(await calls(page, 'ssh_write')).toHaveLength(0)
})

test('a narrow split can switch from files to a visible terminal without losing an active upload', async ({
  page,
}) => {
  const form = await connect(page, 'ssh', 'alice@target.example')
  await form.getByLabel('Authentication').selectOption('agent')
  await submit(page)
  await expect(page.locator('.filelist')).toBeVisible()
  await page.evaluate(() => {
    const invoke = window.__TAURI_INTERNALS__.invoke
    window.__TAURI_INTERNALS__.invoke = (cmd, ...args) => {
      if (cmd === 'sftp_prepare') return Promise.resolve([{ name: 'sample', id: 'ticket' }])
      if (cmd === 'sftp_transfer') return new Promise((resolve) => (window.finishUpload = resolve))
      return invoke(cmd, ...args)
    }
  })
  await page.keyboard.press('Meta+d')
  const ssh = page.locator('.pane').first()
  await expect(page.locator('.pane:visible')).toHaveCount(2)
  await page.locator('.tabname').first().click()
  await expect(ssh.locator('.termview')).toBeHidden()
  await expect(ssh.getByLabel('Path', { exact: true })).toBeFocused()
  await ssh.getByTitle('Upload', { exact: true }).click()
  await expect(ssh.locator('[data-transferring=true]')).toBeVisible()
  await page.keyboard.press('Meta+Shift+e')
  await expect(ssh.locator('.termview')).toBeVisible()
  await expect(ssh.locator('.xterm-helper-textarea')).toBeFocused()
  await expect(ssh.locator('[data-transferring=true]')).toHaveCount(1)
  await page.keyboard.press('Meta+Shift+e')
  await expect(ssh.locator('.termview')).toBeHidden()
  await page.evaluate(() => window.finishUpload(512))
  await expect(ssh.locator('.transfer-row')).toContainText('512 B')
})

test('RDP passes only a password reference to the native client', async ({ page }) => {
  const form = await connect(page, 'rdp', 'alice@pc.example')
  await form.getByLabel('Authentication').selectOption('vault')
  await form.getByLabel('Credentials').selectOption('p1')
  await expect(form.getByLabel('Credentials').locator('option')).toHaveCount(2)
  await expect(form.locator('input[type=password]')).toHaveCount(0)
  await submit(page)
  await page.waitForFunction(() => window.rdp)
  const [args] = await calls(page, 'rdp_open')
  expect(args.vaultId).toBe('p1')
  expect(args.password).toBeUndefined()
})
