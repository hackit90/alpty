// Injected into a temporary copy of dist by ssh.py, never the application bundle.
;(async () => {
  const q = (s) => document.querySelector(s)
  const all = (s) => Array.from(document.querySelectorAll(s))
  const mark = (body) => fetch('/test', { method: 'POST', body })
  const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
  let phase = 'startup'
  async function wait(check) {
    for (let n = 0; n < 140; n++) {
      if (await check()) return
      await pause(50)
    }
    throw Error()
  }
  function set(field, value) {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), 'value').set.call(field, value)
    field.dispatchEvent(new Event(field instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }))
  }
  async function click(find) {
    await wait(() => find() && !find().disabled)
    find().click()
    await pause(80)
  }
  function press(name, root = document) {
    return click(() =>
      Array.from(root.querySelectorAll('button')).find(
        (b) => b.textContent.trim() === name || b.getAttribute('aria-label') === name || b.title === name,
      ),
    )
  }
  const logins = () => all('.panehead .connected').length
  async function login(user, changed = false) {
    phase = 'quick connect ' + user
    if (!q('#quick')) await press('Overview', q('nav'))
    await wait(() => q('#quick'))
    set(q('#quick'), user + '@127.0.0.1:' + fixture.port)
    await click(() => q('.quickform button[type=submit]'))
    phase = 'agent ' + user
    await wait(() => q('dialog select option[value=agent]'))
    set(q('dialog select option[value=agent]').parentElement, 'agent')
    if (user === fixture.users[0] && !changed) {
      await click(() =>
        all('dialog label')
          .find((l) => l.textContent.includes('Reconnect automatically'))
          ?.querySelector('input'),
      )
    }
    const count = logins()
    await click(() => q('dialog button[type=submit]'))
    if (user === 'slow') {
      phase = 'cancel paused login'
      await wait(async () => (await fetch('/pending', { cache: 'no-store' })).ok)
      await press('Cancel connection', q('.pane.focused'))
      await wait(() => q('.pane.focused .errline')?.textContent.includes('attempt cancelled'))
      await wait(async () => (await fetch('/cancelled', { cache: 'no-store' })).ok)
      if (logins() !== count) throw Error()
      await mark('login cancelled')
      return
    }
    if (changed) {
      phase = 'changed key'
      await wait(() => q('.pane.focused .errline')?.textContent.includes('host key changed'))
      if (q('.trust') || logins() !== count) throw Error()
      return
    }
    if (!count) {
      phase = 'trust'
      await wait(() => q('.trust code'))
      if (q('.trust code').textContent !== fixture.fingerprint) throw Error()
      await press('Trust and connect')
    }
    phase = 'open ' + user
    await wait(() => logins() === count + 1)
    await mark(phase)
  }
  const invoke = window.__TAURI_INTERNALS__.invoke
  async function checkVault() {
    // Never use the normal app's vault, even if the test identifier is reused.
    if (await invoke('vault_exists')) throw Error()
    const master = crypto.randomUUID()
    const secret = crypto.randomUUID()
    phase = 'create isolated vault'
    await press('Vault', q('nav'))
    await wait(() => q('input[name=confirm]'))
    set(q('input[name=master]'), master)
    set(q('input[name=confirm]'), master)
    await press('Create vault')
    await press('New entry')
    phase = 'save isolated credential'
    await wait(() => q('dialog input[name=label]'))
    set(q('dialog input[name=label]'), 'Local test')
    set(q('dialog input[name=secret]'), secret)
    await press('Save', q('dialog'))
    await wait(() => q('.vault-page .row')?.textContent.includes('Local test'))
    const entries = await invoke('vault_entry_list')
    if (entries.length !== 1 || 'secret' in entries[0]) throw Error()
    const id = entries[0].id
    phase = 'vault export reauthentication'
    await press('Import / Export')
    await press('Export entries', q('dialog'))
    await click(() => q('dialog input[type=checkbox]'))
    await press('Review selection', q('dialog'))
    const filePassword = crypto.randomUUID()
    set(q('dialog input[name=master]'), crypto.randomUUID())
    set(q('dialog input[name=password]'), filePassword)
    set(q('dialog input[name=confirm]'), filePassword)
    await press('Save encrypted file', q('dialog'))
    await wait(() => q('dialog [role=alert]')?.textContent.includes('current master password is incorrect'))
    if (all('dialog input[type=password]').some((field) => field.value)) throw Error()
    await press('Close dialog', q('dialog'))
    phase = 'vault relock'
    await press('Lock', q('.vault-page'))
    await wait(() => q('input[name=master]'))
    if (await invoke('vault_is_unlocked')) throw Error()
    set(q('input[name=master]'), master)
    await press('Unlock')
    await wait(() => q('.vault-page .row')?.textContent.includes('Local test'))
    const reopened = await invoke('vault_entry_list')
    if (reopened.length !== 1 || reopened[0].id !== id) throw Error()
    for (const value of [master, secret, filePassword]) {
      if (JSON.stringify(localStorage).includes(value) || document.body.innerText.includes(value))
        throw Error()
    }
    await press('Lock', q('.vault-page'))
    await wait(() => q('input[name=master]'))
    await mark('vault verified')
  }
  async function macro(name, first, waitFor) {
    phase = 'prepare ' + name
    const item = {
      id: crypto.randomUUID(),
      name,
      steps: [
        { text: first, enter: true, delayMs: 0, waitFor },
        { text: fixture.final, enter: true, delayMs: 0 },
      ],
    }
    await invoke('macro_commit', { previous: null, additions: [item] })
    await press('Macros', q('nav'))
    await click(() =>
      all('.macro-entry')
        .find((e) => e.textContent.includes(name))
        ?.querySelector('.btn'),
    )
    await press('All', q('dialog'))
    await press('Review macro')
    phase = 'timed ' + name
    await click(() => q('dialog label.check input:checked'))
    await press('Run timed macro')
  }
  try {
    await wait(() => q('.local-start'))
    if ((await invoke('plugin:app|identifier')) !== fixture.app) throw Error()
    await checkVault()
    await login(fixture.users[0])
    phase = 'session log'
    await press('Connection log', q('.pane.focused'))
    await wait(() => q('.ssh-log ol')?.textContent.includes('Connected'))
    if (q('.ssh-log ol').textContent.includes('READY42')) throw Error()
    await press('Close', q('.ssh-log'))
    phase = 'sftp open'
    if (!q('.toggle-files.lit')) await press('SFTP files', q('.pane.focused'))
    await press('Edit file', q('.pane.focused'))
    const area = () => q('.remote-editor textarea')
    await wait(() => area()?.value === 'begin\n')
    set(area(), 'changed\n')
    phase = 'sftp save'
    await press('Save', q('.remote-editor'))
    await press('Replace file')
    await wait(() => q('.editor-status')?.textContent.includes('Saved'))
    await press('Close editor')
    await mark('sftp saved')
    for (const user of fixture.users.slice(1)) await login(user)
    phase = 'review two of eight'
    await press('Send to multiple terminals')
    const inputs = all('.target-picker .picklist input')
    if (inputs.length !== 8) throw Error()
    for (const input of inputs.slice(0, 2)) await click(() => input)
    set(q('.broadcast input[data-focus]'), fixture.first)
    await click(() => q('.broadcast > label.check input'))
    await press('Review input')
    await press('Send to 2 terminals')
    await wait(() => !q('dialog'))
    await mark('broadcast sent')
    await macro('barrier', fixture.ready, 'READY42')
    phase = 'eight matches'
    await wait(() => q('.macro-summary')?.textContent.includes('All steps sent'))
    await press('Dismiss', q('.macro-summary'))
    await mark('macro complete')
    await macro('interrupt', fixture.drop, 'not printed')
    phase = 'stop on disconnect'
    await wait(() => q('.macro-summary')?.textContent.includes('Stopped at step 1'))
    await press('Dismiss', q('.macro-summary'))
    phase = 'reconnect invalidates review'
    await press('Send to multiple terminals')
    await press('All', q('dialog'))
    set(q('.broadcast input[data-focus]'), fixture.first)
    await press('Review input')
    await mark('disconnect')
    await wait(() => logins() === 6 && q('.broadcast')?.textContent.includes('session changed'))
    await wait(() => logins() === 7)
    if (!q('.broadcast .bottom button.primary')?.disabled) throw Error()
    await press('Close dialog', q('dialog'))
    await mark('stale targets blocked')
    await login('slow')
    await mark('rotate')
    await wait(async () => (await fetch('/rotated', { cache: 'no-store' })).ok)
    await login(fixture.users[0], true)
    await mark('done')
  } catch {
    const error = q('.errline')?.textContent || ''
    const reason = [
      'agent',
      'transport',
      'SSH connection failed',
      'credentials',
      'shell',
      'closed',
      'host key',
      'cancelled',
      'channel',
      'disconnected',
      'authentication',
    ].find((x) => error.includes(x))
    await mark('failed ' + phase + ' ' + (reason || (error.length ? 'other' : 'no message')))
  }
})()
