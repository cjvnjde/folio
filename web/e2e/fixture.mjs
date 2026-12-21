import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { once } from 'node:events'
import { existsSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { chromium } from 'playwright-core'

// Build the same embedded shell that installs the offline worker. Never
// inherit a real vault, provider configuration, or owner credentials.
const dir = await mkdtemp(join(tmpdir(), 'folio-browser-'))
export const password = crypto.randomUUID()
export let origin, browser
let server

export function workspace(provider) {
  before(async () => {
    const executable = join(dir, 'workspace')
    execFileSync('go', ['build', '-tags', 'embed', '-o', executable, './cmd/workspace'], {
      cwd: new URL('../../', import.meta.url),
    })
    const socket = createServer().listen(0, '127.0.0.1')
    await once(socket, 'listening')
    const address = '127.0.0.1:' + socket.address().port
    origin = 'http://' + address
    await new Promise((resolve) => socket.close(resolve))
    const ai = {}
    if (provider) {
      provider.listen(0, '127.0.0.1')
      await once(provider, 'listening')
      ai.AI_BASE_URL = 'http://127.0.0.1:' + provider.address().port + '/v1'
      ai.AI_API_KEY = 'synthetic'
    }
    server = spawn(executable, [], {
      cwd: dir,
      stdio: 'inherit',
      env: {
        PATH: process.env.PATH,
        ...ai,
        APP_ORIGIN: origin,
        LISTEN_ADDR: address,
        DATA_DIR: join(dir, 'data'),
        OWNER_PASSWORD_HASH: execFileSync(executable, ['hash-password'], { input: password })
          .toString()
          .trim(),
      },
    })
    const system = '/usr/bin/chromium'
    const executablePath = process.env.CHROMIUM_PATH || (existsSync(system) ? system : undefined)
    browser = await chromium.launch({ executablePath })
    for (let i = 0; i < 100 && server.exitCode === null; i++) {
      if (
        await fetch(origin + '/healthz').then(
          (r) => r.ok,
          () => false,
        )
      )
        return
      await delay(50)
    }
    throw new Error('Test server did not start')
  })

  after(async () => {
    await browser?.close()
    if (server && server.exitCode === null && server.signalCode === null) {
      const closed = once(server, 'exit')
      server.kill()
      await closed
    }
    provider?.close()
    await rm(dir, { recursive: true, force: true })
  })
}

export const button = (page, name) => page.getByRole('button', { name, exact: true })
export const menu = (page, name) => page.getByRole('menuitem', { name, exact: true })
export async function treeMenu(page, file, action) {
  await page.getByRole('treeitem', { name: file, exact: true }).click({ button: 'right' })
  await menu(page, action).click()
}
export const editor = (page) => page.getByRole('textbox', { name: 'Markdown editor' })
export const synced = (page) => page.locator('[aria-description="Synced"]').waitFor({ state: 'attached' })

export async function profile(t, { trusted = true, ...options } = {}) {
  const context = await browser.newContext(options)
  const page = await context.newPage()
  page.setDefaultTimeout(10_000)
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  t.after(async () => {
    await context.close()
    assert.deepEqual(errors, [])
  })
  await page.goto(origin)
  await page.locator('#password').fill(password)
  if (!trusted) await page.getByLabel('Keep me signed in').uncheck()
  await button(page, 'Sign in').click()
  await synced(page)
  return page
}

export async function save(page) {
  await editor(page).press('ControlOrMeta+s')
  await synced(page)
}

export async function create(page, name, text = '') {
  await page.locator('.fn-access').getByText('New note').click()
  await page
    .locator('.file-title')
    .filter({ hasText: /^Untitled/ })
    .waitFor()
  const title = page.getByLabel('Page title', { exact: true })
  await title.fill(name)
  await title.press('Enter')
  if (text) {
    // Live Preview escapes typed Markdown, so enter it in Source.
    await editor(page).press('ControlOrMeta+e')
    await page.locator('.is-source').waitFor()
    await page.keyboard.insertText(text)
    await editor(page).press('ControlOrMeta+e')
    await page.locator('.is-live').waitFor()
  }
  await page.locator('.file-title').filter({ hasText: name }).waitFor()
  await save(page)
  return page.url()
}

export async function read(page) {
  const id = new URL(page.url()).pathname.split('/').at(-1)
  const response = await page.request.get(origin + '/api/files/' + id)
  assert.equal(response.status(), 200)
  return response.json()
}
