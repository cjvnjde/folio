// Takes the pictures of the user docs, each in light and dark, from the built app
// with a sample vault. See contributing/user-docs.md.
//
//   ./scripts/screenshots/run.sh             all of them
//   ./scripts/screenshots/run.sh tables tags  only these
import { spawn, execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { startProvider } from './provider.mjs'
import { openWindow, sleep } from './rig.mjs'
import { shots } from './shots.mjs'
import { startTracker } from './tracker.mjs'
import { writeHistory, writeVault } from './vault.mjs'

const repo = join(import.meta.dirname, '../..')
const sharp = createRequire(join(repo, 'site/package.json'))('sharp')
const [folio, program, ...wanted] = process.argv.slice(2)
const images = join(repo, 'docs/images')
const unknown = wanted.filter((name) => !shots[name])
if (unknown.length)
  throw new Error(`No such picture: ${unknown.join(', ')}. There are: ${Object.keys(shots).join(', ')}`)

/** Starts Folio on a new copy of the sample vault, and opens it. */
async function startFolio(data, theme, port, settings) {
  const address = `http://127.0.0.1:${port}`
  const password = randomBytes(16).toString('hex')
  writeVault(join(data, 'vault'))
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
  for (let i = 0; i < 100 && !(await healthy()); i++) await sleep(100)
  const page = await openWindow(program, address, { width: 1280, height: 800, home: join(data, 'home') })
  await page.theme(theme)
  await page.load()
  await page.wait(`document.querySelector('input[type=password]')`)
  const signIn = async () => {
    await page.click('input[type=password]')
    await page.type(password)
    await page.key('Enter')
    await page.wait(`document.querySelector('[role=treeitem]')`)
    await page.js(`
      const body = { model: 'aurora-large', defaultEffort: 'medium', models: { 'aurora-large': ['low', 'medium', 'high'], 'aurora-small': [] }, imageModel: 'aurora-image', imageModels: ['aurora-image'], voiceModel: 'aurora-voice' }
      const response = await fetch('/api/ai/models', { method: 'PUT', headers: { 'Content-Type': 'application/json', 'X-Folio': '1' }, body: JSON.stringify(body) })
      if (!response.ok) throw new Error(await response.text())`)
    await page.js(writeHistory())
  }
  const stop = async () => {
    await page.close()
    server.kill()
    await ended
  }
  return { page, signIn, stop }
}

/** Takes one picture. Each has a vault of its own, so none can change another. */
async function take(name, theme, port) {
  const { size = [1280, 800], signedOut, settings, take } = shots[name]
  const data = join(work, `${name}-${theme}`)
  const { page, signIn, stop } = await startFolio(data, theme, port, settings)
  try {
    if (!signedOut) await signIn()
    await page.size(...size)
    const area = ((await take(page)) ?? [0, 0, ...size]).map(Math.round)
    await sleep(350)
    const raw = data + '.png'
    await page.shot(raw, area, 2)
    const file = `${name}${theme === 'dark' ? '.dark' : ''}.webp`
    await sharp(raw)
      .resize({ width: Math.min(1600, area[2] * 2) })
      .webp({ quality: 84, effort: 6 })
      .toFile(join(images, file))
    console.log(file)
  } catch (error) {
    failed++
    const picture = join(tmpdir(), `folio-failed-${name}-${theme}.png`)
    await page.shot(picture, undefined, 1).catch(() => {})
    console.log(`FAILED ${name} (${theme}): ${error.message}\n  ${picture}`)
  } finally {
    await stop()
  }
}

const providerPort = 8190
const provider = await startProvider(providerPort)
const trackerPort = 8189
const tracker = await startTracker(trackerPort)
mkdirSync(images, { recursive: true })
const work = mkdtempSync(join(tmpdir(), 'folio-screenshots-'))
let failed = 0
const jobs = (wanted.length ? wanted : Object.keys(shots)).flatMap((name) => [
  [name, 'light'],
  [name, 'dark'],
])
// Several at a time, each on a port of its own.
await Promise.all(
  Array.from({ length: 6 }, async (_, worker) => {
    for (let job; (job = jobs.shift());) await take(...job, providerPort + 1 + worker)
  }),
)
provider.close()
tracker.close()
rmSync(work, { recursive: true, force: true })
process.exit(failed ? 1 : 0)
