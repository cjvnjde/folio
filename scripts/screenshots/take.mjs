// Takes the pictures of the user docs, each in light and dark, from the built app
// with a sample vault. See contributing/user-docs.md.
//
//   ./scripts/screenshots/run.sh             all of them
//   ./scripts/screenshots/run.sh table tags  only these
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { providerPort, startFolio, trackerPort } from './app.mjs'
import { startProvider } from './provider.mjs'
import { sleep } from './rig.mjs'
import { shots } from './shots.mjs'
import { startTracker } from './tracker.mjs'

const repo = join(import.meta.dirname, '../..')
const sharp = createRequire(join(repo, 'site/package.json'))('sharp')
const [folio, program, ...wanted] = process.argv.slice(2)
const images = join(repo, 'docs/images')
const unknown = wanted.filter((name) => !shots[name])
if (unknown.length)
  throw new Error(`No such picture: ${unknown.join(', ')}. There are: ${Object.keys(shots).join(', ')}`)

/** Takes one picture. Each has a vault of its own, so none can change another. */
async function take(name, theme, port) {
  const { size = [1280, 800], signedOut, settings, more, take } = shots[name]
  const data = join(work, `${name}-${theme}`)
  let page, stop
  try {
    const started = await startFolio({ folio, program, data, theme, port, settings, more })
    page = started.page
    stop = started.stop
    if (!signedOut) await started.signIn()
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
    const shown = await page?.shot(picture, undefined, 1).then(
      () => `\n  ${picture}`,
      () => '',
    )
    console.log(`FAILED ${name} (${theme}): ${error.message}${shown ?? ''}`)
  } finally {
    await stop?.()
  }
}

const provider = await startProvider(providerPort)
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
