// Folio with the sample vault, for the pictures and for the video.
import { execFileSync, spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { openWindow, sleep } from './rig.mjs'
import { words, writeHistory, writeVault } from './vault.mjs'

export const trackerPort = 8189
export const providerPort = 8190

/** The models that are on. */
export const chosen = {
  model: 'aurora-large',
  defaultEffort: 'medium',
  models: { 'aurora-large': ['low', 'medium', 'high'], 'aurora-small': [] },
  imageModel: 'aurora-image',
  imageModels: ['aurora-image'],
  voiceModel: 'aurora-voice',
  advanced: { model: 'aurora-large', effort: 'high' },
  cheap: { model: 'aurora-small', effort: '' },
}

/** Starts Folio on a new copy of the sample vault, and opens it. */
export async function startFolio({ folio, program, data, theme, port, settings, more }) {
  const address = `http://127.0.0.1:${port}`
  const password = randomBytes(16).toString('hex')
  writeVault(join(data, 'vault'), more)
  mkdirSync(join(data, 'home/Library'), { recursive: true })
  // Only these settings: the pictures must not depend on the ones of this machine.
  const server = spawn(folio, {
    stdio: ['ignore', 'ignore', process.env.DEBUG ? 'inherit' : 'ignore'],
    env: {
      PATH: process.env.PATH,
      HOME: process.env.HOME,
      DATA_DIR: data,
      APP_ORIGIN: address,
      LISTEN_ADDR: `127.0.0.1:${port}`,
      OWNER_PASSWORD_HASH: execFileSync(folio, ['hash-password'], {
        input: password,
        encoding: 'utf8',
      }).trim(),
      AI_BASE_URL: `http://127.0.0.1:${providerPort}/v1`,
      AI_API_KEY: 'sample',
      MCP_SERVERS: JSON.stringify([{ name: 'Tracker', url: `http://127.0.0.1:${trackerPort}/mcp` }]),
      ...settings,
    },
  })
  const ended = new Promise((done) => server.once('exit', done))
  const healthy = () =>
    fetch(address + '/healthz').then(
      (response) => response.ok,
      () => false,
    )
  let page
  const stop = async () => {
    await page?.close()
    server.kill()
    await ended
  }
  try {
    for (let i = 0; !(await healthy()); i++) {
      if (i === 100) throw new Error('Folio does not start. Run it again with DEBUG=1 to see why.')
      await sleep(100)
    }
    page = await openWindow(program, address, { width: 1280, height: 800, home: join(data, 'home') })
    await page.theme(theme)
    await page.load()
    await page.wait(`document.querySelector('input[type=password]')`)
  } catch (error) {
    await stop()
    throw error
  }
  const signIn = async () => {
    await page.click('input[type=password]')
    await page.type(password)
    await page.key('Enter')
    await page.wait(`document.querySelector('[role=treeitem]')`)
    await page.js(`
      const response = await fetch('/api/ai/models', { method: 'PUT', headers: { 'Content-Type': 'application/json', 'X-Folio': '1' }, body: JSON.stringify(${JSON.stringify(chosen)}) })
      if (!response.ok) throw new Error(await response.text())`)
    await page.js(writeHistory())
    await page.js(`
      const body = JSON.stringify({ add: ${JSON.stringify(words)} })
      const response = await fetch('/api/words', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Folio': '1' }, body })
      if (!response.ok) throw new Error(await response.text())
      window.dispatchEvent(new Event('online'))`)
  }
  return { page, signIn, stop }
}
