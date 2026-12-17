import { test, expect } from '@playwright/test'

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    if (parent !== window) return
    let index = 0
    window.isTauri = true
    window.prepared = []
    window.started = []
    window.cancelled = []
    window.chunks = []
    window.files = ['alpha.bin', 'beta.txt', 'gamma.txt']
    window.listings = []
    window.__TAURI_INTERNALS__ = {
      metadata: { currentWindow: { label: 'main' } },
      transformCallback: () => ++index,
      invoke: async (cmd, args, options) => {
        switch (cmd) {
          case 'local_info':
            return { shell: 'zsh', hostname: 'localhost', username: 'alice', os: 'macOS' }
          case 'session_list':
          case 'snippet_list':
          case 'tunnel_list':
            return []
          case 'plugin:event|listen':
            return 1
          case 'ssh_connect_cmd':
            window.connection = args.onDisconnect
            return { id: 'sftp-1', host_key_status: 'KnownOk' }
          case 'sftp_home':
            return '/home/alice'
          case 'sftp_list':
            window.listings.push(args.path)
            return ['docs', 'one.txt', 'two.txt'].map((name) => ({
              name,
              path: args.path + '/' + name,
              is_dir: name === 'docs',
              size: 512,
            }))
          case 'sftp_prepare': {
            window.prepared.push(args)
            const { selection } = args
            const names =
              selection.names ??
              selection.files?.map((file) => file.name) ??
              (selection.kind === 'uploadfolder' ? ['build'] : window.files)
            return names.map((name) => ({
              name,
              id: 'ticket-' + name,
              folder: selection.kind === 'uploadfolder' || selection.folders?.includes(name),
              parent: selection.kind === 'download' ? 'Downloads' : null,
            }))
          }
          case 'sftp_transfer':
            window.started.push(args.id)
            return new Promise((resolve, reject) => {
              window.active = { ...args, resolve, reject }
              args.onProgress.onmessage({ bytes: 128, total: 512, request: 0 })
            })
          case 'sftp_transfer_cancel':
            window.cancelled.push(args.id)
            if (args.id === window.active?.id) window.active.reject(window.cancelReason ?? 'Cancelled')
            return
          case 'sftp_transfer_chunk':
            window.chunks.push({
              id: options.headers['x-transfer-id'],
              data: Array.from(new Uint8Array(args)),
            })
            return
          default:
            return null
        }
      },
    }
  })
  await page.goto('/')
  await page.getByLabel('Protocol', { exact: true }).selectOption('sftp')
  await page.getByLabel('Connection target').fill('alice@target.example')
  await page.getByLabel('Connection target').press('Enter')
  await page.locator('dialog').getByLabel('Authentication').selectOption('agent')
  await page.locator('dialog button[type=submit]').click()
  await expect(page.locator('.filelist')).toContainText('two.txt')
})

const upload = (page) => page.getByRole('button', { name: 'Upload', exact: true }).click()
const row = (page, name) => page.locator('.transfer-row').filter({ hasText: name })
const started = (page) => page.evaluate(() => window.started)
const complete = (page) => page.evaluate(() => window.active.resolve(512))

test('native multi-upload queues one file at a time, supports cancellation and refreshes the current directory', async ({
  page,
}) => {
  await upload(page)
  await expect(page.locator('[data-transferring=true]')).toBeVisible()
  await expect(row(page, 'alpha.bin').getByRole('progressbar')).toHaveAttribute('value', '128')
  await expect(row(page, 'alpha.bin')).toContainText('25%')
  await expect(row(page, 'beta.txt')).toContainText('Queued')
  expect(await started(page)).toEqual(['ticket-alpha.bin'])
  await page.getByTitle('Cancel beta.txt').click()
  await page.getByTitle('Cancel alpha.bin').click()
  await expect(row(page, 'alpha.bin')).toContainText('Cancelled')
  await expect(row(page, 'beta.txt')).toContainText('Cancelled')
  await expect(row(page, 'gamma.txt')).toContainText('25%')
  expect(await started(page)).toEqual(['ticket-alpha.bin', 'ticket-gamma.txt'])
  await complete(page)
  await expect(row(page, 'gamma.txt')).toContainText('512 B')
  await expect(page.locator('[data-transferring=true]')).toHaveCount(0)
  expect(await page.evaluate(() => window.listings)).toEqual(['/home/alice', '/home/alice'])
  await page.getByTitle('Clear finished transfers').click()
  await expect(page.locator('.transfers')).toHaveCount(0)
  await page.evaluate(() => (window.files = []))
  await upload(page)
  await expect(page.locator('.transfers')).toHaveCount(0)
})

test('downloads carry only selected filenames and continue after a name collision', async ({ page }) => {
  await page.getByLabel('Select one.txt', { exact: true }).check()
  await page.getByLabel('Select two.txt', { exact: true }).check()
  await page.getByRole('button', { name: /Download selected/ }).click()
  await expect(row(page, 'one.txt')).toContainText('25%')
  expect(await page.evaluate(() => window.prepared)).toEqual([
    { sshId: 'sftp-1', path: '/home/alice', selection: { kind: 'download', names: ['one.txt', 'two.txt'] } },
  ])
  await page.evaluate(() =>
    window.active.reject('SFTP: Die Zieldatei existiert bereits. Bitte zuerst umbenennen.'),
  )
  await expect(row(page, 'one.txt').getByRole('alert')).toContainText(/already exists/)
  await expect(row(page, 'two.txt')).toContainText('25%')
  await complete(page)
  await expect(row(page, 'two.txt')).toContainText('512 B')
  expect(await page.evaluate(() => window.listings)).toEqual(['/home/alice'])
})

test('dropped files require confirmation and stream only requested byte ranges', async ({ page }) => {
  const files = await page.evaluateHandle(() => {
    const transfer = new DataTransfer()
    transfer.items.add(new File([new Uint8Array([0, 128, 255, 4, 1])], 'Grüße.bin'))
    transfer.items.add(new File([], 'empty.txt'))
    return transfer
  })
  const list = page.locator('.filelist')
  await list.dispatchEvent('dragover', { dataTransfer: files })
  await expect(page.locator('.transfer-drop')).toContainText('/home/alice')
  await list.dispatchEvent('drop', { dataTransfer: files })
  const dialog = page.getByRole('dialog', { name: 'Confirm upload' })
  for (const text of ['target.example', '/home/alice', 'Grüße.bin', 'empty.txt'])
    await expect(dialog).toContainText(text)
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  expect(await page.evaluate(() => window.prepared)).toEqual([])
  await list.dispatchEvent('drop', { dataTransfer: files })
  await dialog.getByRole('button', { name: 'Upload (2)' }).click()
  await expect(row(page, 'Grüße.bin')).toContainText('25%')
  expect(await page.evaluate(() => window.prepared)).toEqual([
    {
      sshId: 'sftp-1',
      path: '/home/alice',
      selection: {
        kind: 'drop',
        files: [
          { name: 'Grüße.bin', size: 5 },
          { name: 'empty.txt', size: 0 },
        ],
      },
    },
  ])
  expect(await page.evaluate(() => window.chunks)).toEqual([])
  for (const [bytes, request] of [
    [0, 3],
    [3, 2],
  ]) {
    await page.evaluate(
      ({ bytes, request }) => window.active.onProgress.onmessage({ bytes, request, total: 5 }),
      { bytes, request },
    )
  }
  expect(await page.evaluate(() => window.chunks)).toEqual([
    { id: 'ticket-Grüße.bin', data: [0, 128, 255] },
    { id: 'ticket-Grüße.bin', data: [4, 1] },
  ])
  await page.evaluate(() => window.active.resolve(5))
  await expect(row(page, 'empty.txt')).toContainText('25%')
  await page.evaluate(() => window.active.resolve(0))
  await expect(row(page, 'empty.txt')).toContainText('0 B')
})

test('closing a disconnected pane releases active and queued transfers without replaying them', async ({
  page,
}) => {
  await upload(page)
  await expect(row(page, 'alpha.bin')).toContainText('25%')
  await page.evaluate(() =>
    window.connection.onmessage({ event: 'error', data: { message: 'SSH transport: disconnected' } }),
  )
  await expect
    .poll(() => page.evaluate(() => window.cancelled))
    .toEqual(['ticket-alpha.bin', 'ticket-beta.txt', 'ticket-gamma.txt'])
  expect(await started(page)).toEqual(['ticket-alpha.bin'])
})

test('upload completion leaves the newly opened directory alone', async ({ page }) => {
  await page.evaluate(() => (window.files = ['alpha.bin']))
  await upload(page)
  await expect(row(page, 'alpha.bin')).toContainText('25%')
  await page.getByTitle('Open docs').click()
  await expect(page.getByLabel('Path', { exact: true })).toHaveValue('/home/alice/docs')
  await complete(page)
  await expect(row(page, 'alpha.bin')).toContainText('512 B')
  expect(await page.evaluate(() => window.listings)).toEqual(['/home/alice', '/home/alice/docs'])
})

test('picker results arriving after a disconnect are released immediately', async ({ page }) => {
  await page.evaluate(() => {
    const invoke = window.__TAURI_INTERNALS__.invoke
    window.__TAURI_INTERNALS__.invoke = (cmd, ...args) => {
      if (cmd === 'sftp_prepare') return new Promise((resolve) => (window.finishPicking = resolve))
      return invoke(cmd, ...args)
    }
  })
  await upload(page)
  await expect(page.locator('[data-transferring=true]')).toBeVisible()
  await page.evaluate(() =>
    window.connection.onmessage({ event: 'error', data: { message: 'SSH transport: disconnected' } }),
  )
  await expect(page.locator('.files')).toHaveCount(0)
  await page.evaluate(() => window.finishPicking([{ id: 'picker-1', name: 'late.txt' }]))
  await expect.poll(() => page.evaluate(() => window.cancelled)).toEqual(['picker-1'])
  expect(await started(page)).toEqual([])
})

test('a late upload completion never supersedes a pending folder change', async ({ page }) => {
  await page.evaluate(() => {
    window.files = ['alpha.bin']
    const invoke = window.__TAURI_INTERNALS__.invoke
    window.__TAURI_INTERNALS__.invoke = async (cmd, args, ...rest) => {
      if (cmd === 'sftp_list' && args.path.endsWith('/docs'))
        await new Promise((resolve) => (window.openDocs = resolve))
      return invoke(cmd, args, ...rest)
    }
  })
  await upload(page)
  await expect(row(page, 'alpha.bin')).toContainText('25%')
  await page.getByTitle('Open docs').click()
  await page.waitForFunction(() => window.openDocs)
  await complete(page)
  await expect(row(page, 'alpha.bin')).toContainText('512 B')
  await page.evaluate(() => window.openDocs())
  await expect(page.getByLabel('Path', { exact: true })).toHaveValue('/home/alice/docs')
  expect(await page.evaluate(() => window.listings)).toEqual(['/home/alice', '/home/alice/docs'])
})

test('folder picker requires explicit approval and never sends a local path', async ({ page }) => {
  const choose = page.getByRole('button', { name: 'Upload folder', exact: true })
  await choose.click()
  const review = page.getByRole('dialog', { name: 'Confirm folder upload' })
  for (const text of ['build', 'alice@target.example', '/home/alice', 'hidden files'])
    await expect(review).toContainText(text)
  await expect(review.getByRole('button', { name: 'Cancel' })).toBeFocused()
  await page.keyboard.press('Escape')
  await expect.poll(() => page.evaluate(() => window.cancelled)).toEqual(['ticket-build'])
  expect(await started(page)).toEqual([])
  expect(await page.evaluate(() => window.prepared)).toEqual([
    { sshId: 'sftp-1', path: '/home/alice', selection: { kind: 'uploadfolder' } },
  ])
  await choose.click()
  await review.getByRole('button', { name: 'Upload (1)' }).click()
  await expect.poll(() => started(page)).toEqual(['ticket-build'])
  await page.evaluate(() =>
    window.active.onProgress.onmessage({
      bytes: 0,
      total: null,
      request: 0,
      tree: { items: 2, count: null, path: 'build/sub' },
    }),
  )
  await expect(row(page, 'build')).toContainText('Scanning')
  await page.evaluate(() =>
    window.active.onProgress.onmessage({
      bytes: 512,
      total: 1024,
      request: 0,
      tree: { items: 2, count: 4, path: 'sub/file.txt' },
    }),
  )
  await expect(row(page, 'build')).toContainText('50%')
  await expect(row(page, 'build')).toContainText('2 / 4')
  await expect(row(page, 'build')).toContainText('sub/file.txt')
  await page.getByTitle('Cancel build').click()
  await expect(row(page, 'build')).toContainText('Cancelled')
  await expect(page.locator('[data-transferring=true]')).toHaveCount(0)
})
test('mixed download preserves a single folder picker and separates folder children from files', async ({
  page,
}) => {
  await page.getByLabel('Select docs', { exact: true }).check()
  await page.getByLabel('Select one.txt', { exact: true }).check()
  await page.getByTitle('Download selected').click()
  const review = page.getByRole('dialog', { name: 'Confirm folder download' })
  for (const text of ['Downloads', 'target.example', '/home/alice', 'docs', 'one.txt'])
    await expect(review).toContainText(text)
  expect(await page.evaluate(() => window.prepared)).toEqual([
    {
      sshId: 'sftp-1',
      path: '/home/alice',
      selection: { kind: 'download', names: ['docs', 'one.txt'], folders: ['docs'] },
    },
  ])
  await review.getByRole('button', { name: 'Download (2)' }).click()
  await expect.poll(() => started(page)).toEqual(['ticket-docs'])
  await page.evaluate(() => window.active.reject('Folder already exists.'))
  await expect(row(page, 'docs').getByRole('alert')).toContainText('already exists')
  await expect(row(page, 'one.txt')).toContainText('25%')
  await complete(page)
  await expect(row(page, 'one.txt')).toContainText('512 B')
})
test('an unrelated active transfer cannot start a folder awaiting approval, disconnect releases it', async ({
  page,
}) => {
  await page.getByTitle('Download one.txt').click()
  await expect(row(page, 'one.txt')).toContainText('25%')
  await page.getByTitle('Download folder', { exact: true }).click()
  await expect(page.getByRole('dialog')).toBeVisible()
  await complete(page)
  await expect(row(page, 'one.txt')).toContainText('512 B')
  expect(await started(page)).toEqual(['ticket-one.txt'])
  await page.evaluate(() =>
    window.connection.onmessage({ event: 'error', data: { message: 'SSH transport: disconnected' } }),
  )
  await expect.poll(() => page.evaluate(() => window.cancelled)).toEqual(['ticket-docs'])
  await expect(page.getByRole('dialog')).toHaveCount(0)
})

test('cancelling a folder preserves native partial-transfer warnings', async ({ page }) => {
  await page.evaluate(
    () => (window.cancelReason = 'Upload incomplete. Check partial files in /home/alice/build'),
  )
  await page.getByTitle('Upload folder', { exact: true }).click()
  const review = page.getByRole('dialog')
  await expect(review).toContainText('server keeps the partial folder')
  await review.getByRole('button', { name: 'Upload (1)' }).click()
  await expect.poll(() => started(page)).toEqual(['ticket-build'])
  await page.getByTitle('Cancel build').click()
  await expect(row(page, 'build')).toContainText('Cancelled')
  await expect(row(page, 'build').getByRole('alert')).toContainText(
    'Check partial files in /home/alice/build',
  )
})
