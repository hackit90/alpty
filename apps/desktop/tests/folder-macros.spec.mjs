import { expect, test } from '@playwright/test'

test.use({ viewport: { width: 900, height: 610 } })
const dialog = (page) => page.getByRole('dialog')
const button = (page, name) => page.getByRole('button', { name, exact: true })
const session = (n, folder = 'Lab') => ({
  id: 'profile-' + n,
  name: 'Node ' + n,
  folder,
  tags: [],
  icon_nr: 0,
  session: { type: 'ssh', host: 'node' + n + '.example', port: 22, username: 'user', auth_kind: 'agent' },
})
const source = {
  id: 'check',
  name: 'Check path',
  steps: [
    { text: 'echo %path%', delayMs: 125, enter: true, waitFor: 'READY' },
    { text: 'ls %path%', delayMs: 200, enter: false },
  ],
}
const actions = (page) => page.evaluate(() => window.actions)

async function setup(page, profiles, macros = []) {
  await page.addInitScript(
    ({ profiles, macros }) => {
      window.isTauri = true
      window.actions = []
      window.macros = macros
      let id = 0
      window.__TAURI_INTERNALS__ = {
        metadata: { currentWindow: { label: 'main' } },
        transformCallback: () => ++id,
        invoke: async (cmd, args) => {
          if (
            [
              'ssh_connect_cmd',
              'pty_spawn',
              'serial_open',
              'rdp_open',
              'vnc_open',
              'macro_write',
              'pty_write',
              'session_save',
            ].includes(cmd)
          )
            window.actions.push(cmd)
          switch (cmd) {
            case 'plugin:event|listen':
              return 1
            case 'local_info':
              return { shell: 'zsh', username: 'test', os: 'macOS' }
            case 'session_list':
              return profiles
            case 'snippet_list':
              return [{ id: 'snippet', name: 'Hostname', content: 'hostname' }]
            case 'sftp_list':
            case 'serial_list_ports':
            case 'tunnel_list':
              return []
            case 'sftp_home':
              return '/'
            case 'ssh_connect_cmd':
              return { id: 'ssh-' + ++id, host_key_status: 'KnownOk' }
            case 'pty_spawn':
              return 'local-' + ++id
            case 'macro_list':
              return structuredClone(window.macros)
            case 'macro_commit':
              window.macros = window.macros
                .filter((item) => item.id !== args.previous?.id)
                .concat(structuredClone(args.additions))
              return structuredClone(window.macros)
            default:
              return null
          }
        },
      }
    },
    { profiles, macros },
  )
  await page.goto('/')
  await expect(page.locator('#quick')).toBeVisible()
}

test('folder picker opens offline panes, preserves a background shell and connects only on request', async ({
  page,
}, testInfo) => {
  const jump = { host: 'edge.example', port: 22, username: 'ops', auth_kind: 'agent' }
  await setup(page, [
    { ...session(1), gateway: jump },
    session(2, 'Lab/West'),
    session(3, 'Lab/West'),
    session(4, 'Elsewhere'),
  ])
  await page.locator('header select[data-language]').selectOption('de')
  await page.keyboard.press('Meta+t')
  await expect(page.locator('.tabname .connected')).toHaveCount(1)
  await page.locator('nav [aria-label=Sitzungen]').click()
  const open = button(page, 'In geteilter Ansicht öffnen · Lab')
  await open.press('Enter')
  const options = dialog(page).getByRole('checkbox')
  await expect(options).toHaveCount(3)
  await expect(options.first()).toBeFocused()
  await expect(options.first()).toHaveAccessibleName(/user@node1.example via ops@edge.example:22/)
  await expect(options.last()).toHaveAccessibleName(/Lab\/West/)
  await options.last().press('Space')
  await options.nth(1).press('Space')
  await expect(button(dialog(page), 'Offline öffnen')).toBeDisabled()
  await options.nth(1).press('Space')
  await page.screenshot({ path: testInfo.outputPath('folder-picker-de.png') })
  await button(dialog(page), 'Offline öffnen').press('Enter')
  const idle = page.locator('.pane.restored:visible')
  await expect(idle).toHaveCount(2)
  await expect(idle.locator('strong')).toHaveText(['Node 1', 'Node 2'])
  await expect(idle.first().getByRole('button')).toBeFocused()
  await expect(page.locator('.tabname')).toHaveCount(3)
  await idle.first().getByRole('button').dispatchEvent('click', { detail: 2 })
  await expect(dialog(page)).toHaveCount(0)
  expect(await actions(page)).toEqual(['pty_spawn'])
  await page.screenshot({ path: testInfo.outputPath('folder-split-de.png') })
  await idle.first().getByRole('button').press('Enter')
  await expect(dialog(page).locator('button[type=submit]')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(idle).toHaveCount(2)
  expect(await actions(page)).toEqual(['pty_spawn'])
  await idle.first().getByRole('button').click()
  await dialog(page).locator('button[type=submit]').click()
  await expect(page.locator('.pane:visible .connected')).toHaveCount(1)
  await expect(idle).toHaveCount(1)
  await expect(idle).toContainText('Node 2')
  expect(await actions(page)).toEqual(['pty_spawn', 'ssh_connect_cmd'])
})

test('a large folder requires an explicit subset and only matching sessions are offered after filtering', async ({
  page,
}) => {
  await setup(
    page,
    Array.from({ length: 9 }, (_, i) => session(i + 1, i < 2 ? 'Lab/West' : 'Lab')),
  )
  await page.locator('nav [aria-label=Sessions]').click()
  const open = button(page, 'Open in split view · Lab')
  await open.click()
  const choices = dialog(page).getByRole('checkbox')
  await expect(choices).toHaveCount(9)
  await expect(dialog(page).getByRole('checkbox', { checked: true })).toHaveCount(0)
  await expect(button(dialog(page), 'Open offline')).toBeDisabled()
  for (let i = 0; i < 8; i++) await choices.nth(i).check()
  await expect(choices.last()).toBeDisabled()
  await page.keyboard.press('Escape')
  await page.getByLabel('Search sessions').fill('West')
  await open.click()
  await expect(choices).toHaveCount(2)
  await button(dialog(page), 'Open offline').click()
  await expect(page.locator('.restored strong')).toHaveText(['Node 1', 'Node 2'])
  expect(await actions(page)).toEqual([])
})

test('macro steps are editable copies, preserving output checks, delays, Enter and parameters', async ({
  page,
}, testInfo) => {
  await setup(page, [], [source])
  await page.locator('header select[data-language]').selectOption('de')
  await page.locator('nav [aria-label=Makros]').click()
  await button(page, 'Neues Makro').click()
  await dialog(page).getByLabel('Makroname').fill('Prüfung')
  await dialog(page).getByLabel('Makroschritte einfügen').selectOption(source.id)
  const texts = dialog(page).locator('.macro-text')
  await expect(texts).toHaveCount(2)
  await expect(texts.first()).toBeFocused()
  await texts.first().fill('pwd')
  await dialog(page).getByLabel('Snippet einfügen').selectOption('snippet')
  await expect(texts).toHaveCount(3)
  await expect(button(dialog(page), 'Makro speichern')).toBeInViewport({ ratio: 1 })
  await page.screenshot({ path: testInfo.outputPath('macro-insert-de.png') })
  await button(dialog(page), 'Makro speichern').click()
  await expect(page.locator('.macro-entry')).toHaveCount(2)
  const result = await page.evaluate(() => window.macros)
  expect(result[0]).toEqual(source)
  expect(result[1].steps).toEqual([
    { ...source.steps[0], text: 'pwd' },
    source.steps[1],
    { text: 'hostname', delayMs: 0, enter: false },
  ])
  expect(await actions(page)).toEqual([])
})

test('invalid combined macros leave a saved Enter step and the rest of the draft intact', async ({
  page,
}) => {
  const original = { id: 'enter', name: 'Send Enter', steps: [{ text: '', enter: true, delayMs: 0 }] }
  const many = { id: 'many', name: 'Many checks', steps: Array(11).fill(source.steps[0]) }
  await setup(page, [], [original, many])
  await page.locator('nav [aria-label=Macros]').click()
  await page.locator('.macro-entry').first().getByTitle('Edit macro').click()
  const insert = dialog(page).getByLabel('Insert macro steps')
  await expect(insert.locator('option')).toHaveCount(2)
  await insert.selectOption('many')
  await expect(dialog(page).locator('.macro-text')).toHaveCount(12)
  await insert.selectOption('many')
  await expect(dialog(page).getByRole('alert')).toContainText('20 output checks')
  await expect(dialog(page).locator('.macro-text')).toHaveCount(12)
  await expect(dialog(page).locator('.macro-text').first()).toHaveValue('')
  expect(await page.evaluate(() => window.macros)).toEqual([original, many])
  expect(await actions(page)).toEqual([])
})

test('long names in eight offline panes keep distinct addresses and accessible descriptions', async ({
  page,
}) => {
  const name = 'Shared development environment'
  const profiles = Array.from({ length: 8 }, (_, i) => {
    const item = session(i + 1)
    return {
      ...item,
      name,
      session: { ...item.session, host: 'development.cluster-' + (i + 1) + '.example' },
    }
  })
  await setup(page, profiles)
  await page.locator('nav [aria-label=Sessions]').click()
  await button(page, 'Open in split view · Lab').click()
  await button(dialog(page), 'Open offline').dblclick({ delay: 20 })
  const idle = page.locator('.restored')
  await expect(idle).toHaveCount(8)
  await expect(dialog(page)).toHaveCount(0)
  for (const [i, profile] of profiles.entries()) {
    const title = i ? name + ' ' + (i + 1) : name
    const endpoint = 'user@' + profile.session.host
    await expect(idle.nth(i).locator('strong')).toHaveAttribute('title', title)
    await expect(idle.nth(i).locator('code')).toHaveAttribute('title', endpoint)
    await expect(button(idle.nth(i), 'Connect')).toHaveAccessibleDescription(title + ' ' + endpoint)
    await expect(button(idle.nth(i), 'Connect')).toBeInViewport({ ratio: 1 })
  }
  expect(await actions(page)).toEqual([])
})
