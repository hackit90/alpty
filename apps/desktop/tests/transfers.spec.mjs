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
    window.local = []
    window.forgotten = []
    window.changes = []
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
              uid: 1001,
              gid: 100,
              modified: 1700000000,
              permissions: name === 'docs' ? 0o40750 : 0o100640,
            }))
          case 'sftp_local_browse': {
            window.local.push(args)
            const parent = args.action.kind === 'enter'
            return {
              grant: 'local-' + window.local.length,
              label: parent ? 'Project/assets' : 'Project',
              parent,
              skipped: 0,
              entries: parent
                ? []
                : [
                    { name: 'assets', is_dir: true },
                    { name: 'hello.txt', is_dir: false, size: 19 },
                  ],
            }
          }
          case 'sftp_local_forget':
            window.forgotten.push(args)
            return
          case 'sftp_delete':
          case 'sftp_rename_cmd':
          case 'sftp_chmod':
            window.changes.push({ cmd, ...args })
            return window.failed || []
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
              verify: args.verify,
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
  const summary = page.locator('.transfer-heading [aria-expanded]')
  await summary.click()
  await expect(summary).toContainText('1/3 · 2 cancelled')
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

test('permission grid preserves metadata in a reviewed non-recursive batch, reporting partial changes', async ({
  page,
}) => {
  const dialog = page.getByRole('dialog', { name: 'Permissions' })
  await page.getByLabel('Select docs', { exact: true }).check()
  const one = page.getByLabel('Select one.txt', { exact: true })
  await one.check()
  await one.press('Alt+Enter')
  await expect(dialog).toContainText('UID 1001')
  await expect(dialog).toContainText('GID 100')
  const mode = dialog.getByLabel('Octal mode')
  await expect(mode).toHaveValue('')
  const apply = dialog.getByRole('button', { name: 'Apply permissions' })
  await expect(apply).toBeDisabled()
  await mode.fill('888')
  await expect(apply).toBeDisabled()
  await mode.fill('200')
  await expect(dialog).toContainText('can lock you out')
  await mode.fill('700')
  await dialog.getByLabel('Group · Read').check()
  await expect(mode).toHaveValue('740')
  await page.evaluate(() => (window.failed = [{ path: '/home/alice/docs', reason: 'Access denied' }]))
  await apply.click()
  await expect(dialog).toContainText('1 of 2 changes failed')
  await expect(dialog).toContainText('Access denied')
  await dialog.getByText('Refresh folder').click()
  expect(await page.evaluate(() => window.changes)).toEqual([
    {
      cmd: 'sftp_chmod',
      sshId: 'sftp-1',
      mode: 0o740,
      targets: [
        {
          path: '/home/alice/docs',
          uid: 1001,
          gid: 100,
          size: 512,
          permissions: 0o40750,
          modified: 1700000000,
        },
        {
          path: '/home/alice/one.txt',
          uid: 1001,
          gid: 100,
          size: 512,
          permissions: 0o100640,
          modified: 1700000000,
        },
      ],
    },
  ])
  await expect(one).not.toBeChecked()
})

test('filtered keyboard selection previews bulk rename and requires a fresh confirmation for deletion', async ({
  page,
}) => {
  await page.getByLabel('Filter files', { exact: true }).fill('txt')
  const one = page.getByLabel('Select one.txt', { exact: true })
  await one.press('Control+a')
  await expect(one).toBeChecked()
  await one.press('F2')
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('Prefix').fill('../')
  await expect(dialog.getByRole('button', { name: 'Rename' })).toBeDisabled()
  await dialog.getByLabel('Prefix').fill('old-')
  await expect(dialog).toContainText('old-one.txt')
  await expect(dialog).toContainText('old-two.txt')
  await expect(dialog).not.toContainText('docs')
  await dialog.getByRole('button', { name: 'Rename' }).click()
  await expect(dialog).toHaveCount(0)
  await one.press('Control+a')
  await one.press('Delete')
  await expect(dialog).toContainText('Only empty folders')
  await page.keyboard.press('Escape')
  expect(await page.evaluate(() => window.changes)).toEqual(
    ['one.txt', 'two.txt'].map((name) => ({
      cmd: 'sftp_rename_cmd',
      sshId: 'sftp-1',
      from: '/home/alice/' + name,
      to: '/home/alice/old-' + name,
      expected: { permissions: 0o100640, uid: 1001, gid: 100, size: 512, modified: 1700000000 },
    })),
  )
})

test('local pane drag uses only the current folder grant, asks before both directions and refreshes after download', async ({
  page,
}) => {
  await page.getByTitle('Choose local folder').click()
  await expect(page.getByTitle('Local parent folder')).toBeDisabled()
  const local = page.getByLabel('Local files', { exact: true })
  const remote = page.getByLabel('Remote files', { exact: true })
  await local.getByTitle('Upload hello.txt').dragTo(remote)
  const dialog = page.getByRole('dialog')
  await expect(dialog).toContainText('Project')
  await expect(dialog).toContainText('/home/alice')
  expect(await started(page)).toEqual([])
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  await page.getByTitle('Download one.txt').dragTo(local)
  await expect(dialog).toHaveAccessibleName('Confirm download')
  expect(await started(page)).toEqual([])
  await dialog.getByRole('button', { name: 'Download (1)' }).click()
  await expect.poll(() => started(page)).toEqual(['ticket-one.txt'])
  await complete(page)
  await expect.poll(() => page.evaluate(() => window.local.length)).toBe(2)
  await local.getByTitle('Open local · assets').click()
  await expect(local).toContainText('Project/assets')
  await expect(page.getByTitle('Local parent folder')).toBeEnabled()
  await page.getByTitle('Close local folder').click()
  await expect(local).toHaveCount(0)
  expect(await page.evaluate(() => window.forgotten)).toEqual([{ grant: 'local-3', sshId: 'sftp-1' }])
  expect(await page.evaluate(() => window.prepared)).toEqual(
    ['hello.txt', 'one.txt'].map((name, i) => ({
      sshId: 'sftp-1',
      path: '/home/alice',
      selection: { kind: 'pane', grant: 'local-1', download: !!i, names: [name], folders: [] },
    })),
  )
})

test('local pane supports multiple selections without drag and revokes browsing on disconnect', async ({
  page,
}) => {
  await page.getByTitle('Choose local folder').click()
  await page.getByLabel('Select all local files').check()
  await page.getByTitle('Upload selected').click()
  const dialog = page.getByRole('dialog')
  await expect(dialog).toHaveAccessibleName('Confirm folder upload')
  await expect(dialog).toContainText('hidden files')
  await page.keyboard.press('Escape')
  expect(await started(page)).toEqual([])
  expect(await page.evaluate(() => window.prepared[0].selection)).toEqual({
    kind: 'pane',
    grant: 'local-1',
    download: false,
    names: ['assets', 'hello.txt'],
    folders: ['assets'],
  })
  await page.evaluate(() =>
    window.connection.onmessage({ event: 'error', data: { message: 'SSH transport: disconnected' } }),
  )
  await expect
    .poll(() => page.evaluate(() => window.forgotten))
    .toEqual([{ grant: 'local-1', sshId: 'sftp-1' }])
})

test('compact local and remote panes remain within the viewport and ignore unrelated drops', async ({
  page,
}) => {
  await page.setViewportSize({ width: 900, height: 680 })
  await page.getByTitle('Choose local folder').click()
  const local = page.getByLabel('Local files', { exact: true })
  const rogue = await page.evaluateHandle(() => {
    const data = new DataTransfer()
    data.setData('application/x-alpine-ty-files', 'not-this-session')
    return data
  })
  await local.dispatchEvent('drop', { dataTransfer: rogue })
  expect(await page.evaluate(() => window.prepared)).toEqual([])
  for (const selector of ['.file-panes', '.filelist', '.local-list']) {
    const pane = page.locator(selector)
    await expect(pane).toBeVisible()
    expect(await pane.evaluate((e) => e.scrollWidth - e.clientWidth)).toBeLessThanOrEqual(1)
  }
})

test('SHA-256 readback is opt-in and stays bound to the ticket through verification, failure and cancellation', async ({
  page,
}) => {
  const toggle = page.getByLabel('Verify transfers with SHA-256')
  await expect(toggle).not.toBeChecked()
  await toggle.check()
  await expect(page.getByText(/doubling file traffic/)).toBeVisible()
  await page.getByTitle('Download one.txt').click()
  await toggle.uncheck()
  await page.evaluate(() =>
    window.active.onProgress.onmessage({ bytes: 512, total: 512, request: 0, verifying: true }),
  )
  await expect(row(page, 'one.txt')).toContainText('Checking SHA-256')
  await complete(page)
  await expect(row(page, 'one.txt')).toContainText('512 B · SHA-256')
  await toggle.check()
  await page.getByTitle('Download two.txt').click()
  await page.evaluate(() => window.active.reject('SHA-256 verification failed'))
  await expect(row(page, 'two.txt')).toContainText('Failed')
  await expect(row(page, 'two.txt').getByRole('alert')).toContainText('SHA-256 verification failed')
  await page.getByTitle('Download folder', { exact: true }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Download (1)' }).click()
  await page.evaluate(() =>
    window.active.onProgress.onmessage({
      bytes: 512,
      total: 512,
      request: 0,
      verifying: true,
      tree: { items: 0, count: 1, path: 'one.bin' },
    }),
  )
  await expect(row(page, 'docs')).toContainText('Checking SHA-256')
  await page.getByTitle('Cancel docs').click()
  await expect(row(page, 'docs')).toContainText('Cancelled')
  expect(await page.evaluate(() => window.prepared.map((job) => job.verify))).toEqual([true, true, true])
})
