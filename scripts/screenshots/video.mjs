// Films the demo for the README and the website: the built app with the sample vault,
// used by a script as a person would. See contributing/user-docs.md.
//
//   ./scripts/screenshots/run.sh video              all scenes, into docs/demo/
//   ./scripts/screenshots/run.sh video board chat   only these, each as a file in a temporary folder
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { writeAnimation, writePoster } from './animation.mjs'
import { providerPort, startFolio, trackerPort } from './app.mjs'
import { startProvider } from './provider.mjs'
import { sleep } from './rig.mjs'
import { answered, chatBox, open as openNote, ownChat, scrollTo, suggest } from './shots.mjs'
import { startTracker } from './tracker.mjs'
import { notes, reading, thesis } from './vault.mjs'

const repo = join(import.meta.dirname, '../..')
const [folio, program, ...wanted] = process.argv.slice(2)
const alone = { tree: false }
const size = [1200, 744]

/** Opens a note while nobody looks. All files fit into a tall window, so none has to be scrolled to. */
async function open(page, ...note) {
  await page.size(size[0], 1800)
  await openNote(page, ...note)
  await page.size(...size)
  await page.js(
    `document.querySelector('.fn-tree [aria-selected=true]')?.scrollIntoView({ block: 'nearest' })`,
  )
  await sleep(400)
}

/** Gives a note the text back that it had before the other scenes. */
const reset = (page, path) =>
  page.js(`
    const { entries } = await (await fetch('/api/tree')).json()
    const { id, revision } = entries.find(({ path, deleted }) => !deleted && path === ${JSON.stringify(path)})
    const operation = { opId: crypto.randomUUID(), deviceId: '', deviceSequence: Date.now(), entityId: id, path: ${JSON.stringify(path)}, kind: 'edit', baseRevision: revision, text: ${JSON.stringify(notes[path])}, editedAt: new Date().toISOString() }
    const response = await fetch('/api/sync', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Folio': '1' }, body: JSON.stringify({ operations: [operation] }) })
    if (!response.ok) throw new Error(await response.text())`)

/** Starts a chat without a note, over the whole page. */
async function startChat(page) {
  await ownChat(page)
  await page.click('[aria-label="Close sidebar"]')
  await sleep(700)
  await page.click(chatBox)
}

/** One scene after the other. `start` is not in the video, `play` is. The poster is the end of one scene. */
const scenes = {
  files: {
    say: 'Every note is a Markdown file',
    start: (page) => open(page, 'Trips/Alpine escape'),
    async play(page) {
      await sleep(1300)
      await page.click('[aria-label="Note actions"]')
      await sleep(500)
      await page.click('[role^=menuitem]', 'Source')
      await page.move(760, 600)
      await sleep(1900)
      await page.click('[aria-label="Switch to Live Preview"]')
      await sleep(900)
    },
  },
  write: {
    say: 'Write on a finished page',
    start: (page) => open(page, 'Trips/Alpine escape'),
    async play(page) {
      await sleep(400)
      await page.click('.cm-content input[type=checkbox]:not(:checked)')
      await sleep(500)
      await page.caretAfter('and two paddles')
      await page.type('\nCheck the forecast\n\n')
      await sleep(200)
      await page.type('/warn')
      await sleep(700)
      await page.key('Enter')
      await sleep(400)
      await page.type('Cold nights')
      await sleep(200)
      await page.key('Enter')
      await page.type('It drops to 3 °C. Bring a warm layer.')
      await sleep(400)
      await page.select('before sunrise')
      await sleep(600)
      await page.click('[aria-label="Bold"]')
      await sleep(400)
      await page.move(700, 690)
      await sleep(900)
    },
  },
  words: {
    say: 'Let AI suggest the next words',
    async start(page) {
      await suggest(page)
      await open(page, 'Journal/Morning light', alone)
      await scrollTo(page, 'At the water', 130)
    },
    async play(page) {
      const shown = `document.querySelector('.folio-next-words')`
      await sleep(300)
      await page.caretAfter('a sense of scale.')
      await page.move(900, 560)
      await page.type('\n\nAfter the last frame, we will')
      await page.wait(shown)
      await sleep(1100)
      await page.key('Tab')
      await sleep(600)
      await page.type(' Bring')
      await page.wait(shown)
      await sleep(900)
      await page.key('Tab')
      await sleep(1300)
    },
  },
  diagram: {
    say: 'Draw diagrams with the mouse',
    async start(page) {
      await open(page, 'Trips/Trail notes', alone)
      await page.wait(`document.querySelector('.fr-diagram img')`)
      await page.move(620, 640)
    },
    async play(page) {
      await sleep(700)
      await page.click('.fr-diagram img', undefined, { place: [0.28, 0.5] })
      await page.wait(`document.querySelector('.diagram-stage')`)
      await sleep(900)
      const boatHouse = '.react-flow__node-box:last-child'
      await page.click(boatHouse)
      await sleep(500)
      await page.click(`${boatHouse} .diagram-dot.is-bottom`)
      await page.wait(`document.activeElement.matches('.diagram-text')`)
      await sleep(500)
      await page.type('Breakfast')
      await page.wait(`document.activeElement.value === 'Breakfast'`)
      await sleep(300)
      await page.key('Enter')
      await sleep(500)
      await page.move(1000, 640)
      await sleep(1200)
    },
  },
  canvas: {
    say: 'Sketch on a canvas',
    async start(page) {
      await open(page, 'Plans/Weekend map', alone)
      await sleep(1500)
      await page.hover('.fr-widget')
      await sleep(300)
      await page.click('[aria-label="Expand canvas"]')
      await sleep(2000)
    },
    async play(page) {
      await sleep(500)
      await page.click('[aria-label="Canvas tools"] button', 'Rectangle')
      await page.drag(885, 592, 1075, 664)
      await sleep(300)
      await page.key('Enter')
      await sleep(300)
      await page.type('Home by six')
      await sleep(300)
      await page.key('Escape')
      await sleep(1400)
    },
  },
  board: {
    say: 'See your notes as a board, cards or a calendar',
    async start(page) {
      await open(page, 'Plans/Trip board', alone)
      await sleep(800)
    },
    async play(page) {
      await sleep(500)
      const [x, y] = await page.box('.view-card', 'Dolomites')
      const [to, top] = await page.box('.view-card', 'Lisbon')
      await page.drag(x + 60, y + 16, to + 80, top + 100)
      await sleep(1100)
      await page.hover('.view-card', 'Lisbon')
      await page.click('[aria-label="Edit view"]')
      await sleep(600)
      await page.click('[aria-label="Dynamic view tools"] [aria-label="Cards"]')
      await sleep(900)
      await page.key('Escape')
      await page.move(1090, 300)
      await sleep(1500)
    },
  },
  voice: {
    say: 'Say it, and Folio writes it down',
    start: (page) => open(page, 'Journal/On the water', alone),
    async play(page) {
      await sleep(300)
      await page.caretAfter('until about eight.')
      await page.key('End')
      await page.type('\n\n/voice')
      await sleep(500)
      await page.key('Enter')
      await page.wait(`document.querySelector('.voice-recorder.is-recording')`)
      await sleep(3000)
      await page.click('.voice-stop')
      await page.wait(`document.querySelector('.cm-content').textContent.includes('second paddle')`)
      await sleep(1800)
    },
  },
  draw: {
    say: 'Crop and draw on a picture',
    async start(page) {
      await open(page, 'Plans/Canoe weekend', alone)
      await page.move(1120, 640)
    },
    async play(page) {
      const tool = (name) => page.click('[aria-label="Picture tools"] button', name)
      const stage = () => page.box('.picture-stage')
      await sleep(300)
      await page.hover('.cm-content img', undefined, [0.7, 0.4])
      await sleep(200)
      await page.click('button', 'Edit image')
      await page.wait(`document.querySelector('.picture-stage canvas')`)
      await sleep(300)
      await tool('Crop')
      await sleep(300)
      let [x, y, w, h] = await stage()
      await page.drag(x + w / 2, y + h, x + w / 2, y + h * 0.9)
      await sleep(200)
      // The first of the shapes.
      await tool('Line')
      await sleep(200)
      await tool('Arrow')
      ;[x, y, w, h] = await stage()
      await page.drag(x + w * 0.44, y + h * 0.42, x + w * 0.4, y + h * 0.72)
      await sleep(200)
      await tool('Text')
      await page.clickAt(x + w * 0.37, y + h * 0.35)
      await page.type('Meet here')
      await sleep(300)
      await tool('Done')
      await sleep(400)
      await page.caretAfter('on the island.')
      await sleep(1500)
    },
  },
  picture: {
    say: 'Ask AI to draw on a picture',
    poster: true,
    start: (page) => open(page, 'Trips/Lake study', alone),
    async play(page) {
      await sleep(300)
      const [x, y, w, h] = await page.box('.cm-content img')
      await page.move(x + w / 2, y + h / 2)
      await sleep(400)
      await page.click('[aria-label="Comment on image"]')
      await sleep(500)
      await page.type('Mark where to look first')
      await sleep(200)
      await page.key('Enter')
      await sleep(500)
      await page.move(840, 560)
      await sleep(3900)
    },
  },
  chat: {
    say: 'Let the chat change the note, if you want',
    async start(page) {
      await reset(page, 'Trips/Alpine escape.md')
      await open(page, 'Trips/Alpine escape', { chat: true, tree: false })
      await page.click(chatBox)
      await sleep(500)
      await page.click('[aria-label="Open chat in right panel"]')
      await sleep(900)
      await scrollTo(page, 'Saturday on the lake', 130)
    },
    async play(page) {
      await sleep(400)
      await page.click(chatBox)
      await page.type('Add a packing list for Saturday')
      await sleep(250)
      await page.key('Enter')
      await answered(page, 'Dry bag and life jackets')
      await sleep(2600)
    },
  },
  point: {
    say: 'Point at words or a picture',
    async start(page) {
      await reset(page, 'Trips/Lake study.md')
      await open(page, 'Trips/Lake study', { chat: true, tree: false })
      await page.click(chatBox)
      await sleep(500)
      await page.click('[aria-label="Open chat in right panel"]')
      await sleep(900)
    },
    async play(page) {
      await sleep(300)
      await page.click(chatBox)
      await page.type('Would ')
      await page.select('matte paper')
      await sleep(400)
      await page.click('button[aria-label="Add to chat"]:not(.fr-chat)')
      await sleep(400)
      await page.type('suit the colors of ')
      await page.hover('.fr-picture')
      await sleep(300)
      await page.click('.fr-chat')
      await sleep(400)
      await page.type('in print?')
      await page.move(700, 690)
      await sleep(200)
      await page.key('Enter')
      await answered(page, 'run together')
      await sleep(2200)
    },
  },
  question: {
    say: 'Choose before it goes on',
    async start(page) {
      await open(page, 'Trips/Lake study')
      await startChat(page)
    },
    async play(page) {
      await sleep(300)
      await page.type('Make a cover for the field journal, and let me choose')
      await sleep(250)
      await page.key('Enter')
      await page.wait(`document.querySelectorAll('.ai-choice').length === 3`)
      await sleep(900)
      await page.hover('.ai-choice', 'Contour lines')
      await sleep(600)
      await page.click('.ai-choice', 'Still water')
      await sleep(400)
      await page.click('.ai-question-actions button.primary')
      await answered(page, 'room for the title')
      await sleep(2000)
    },
  },
  paper: {
    say: 'Read a paper together',
    async start(page) {
      await open(page, 'Photography/Light before sunrise', { chat: true, tree: false })
      await page.wait(`document.querySelector('.fr-widget canvas')`)
      await page.hover('.fr-widget')
      await sleep(400)
      await page.click('[aria-label="Expand PDF"]')
      await page.wait(`document.querySelector('.paper-quote')`)
      await page.click(chatBox)
      await sleep(500)
      await page.click('[aria-label="Open chat in right panel"]')
      await sleep(1500)
    },
    async play(page) {
      await sleep(300)
      await page.click(chatBox)
      await page.type('What does this mean for Saturday?')
      await sleep(250)
      await page.key('Enter')
      await page.wait(`document.querySelectorAll('.ai-markdown a.source-label').length === 2`)
      await sleep(900)
      await page.click('.ai-markdown p:last-of-type a.source-label')
      await sleep(2600)
    },
  },
  project: {
    say: 'Explain a project only once',
    start: (page) => open(page, 'Thesis/2 What others found'),
    async play(page) {
      await sleep(900)
      await page.hover('[role=treeitem][aria-label="Thesis"]')
      await sleep(500)
      await page.click('[aria-label="Project note of Thesis"]')
      await sleep(600)
      await page.move(560, 330)
      await sleep(2600)
    },
  },
  research: {
    say: 'Research with sources that you can check',
    async start(page) {
      await open(page, 'Thesis/2 What others found')
      await startChat(page)
    },
    async play(page) {
      await sleep(300)
      await page.type('When is a lake calm?')
      await sleep(250)
      await page.key('Enter')
      await page.wait(`document.querySelector('.ai-markdown td a.source-label')`, 30_000)
      await sleep(700)
      await page.hover('.ai-markdown td a.source-label', 'Berg')
      await sleep(2800)
    },
  },
  task: {
    say: 'Have it done every morning',
    start: (page) => open(page, 'Trips/Getting there', { chat: true, tree: false }),
    async play(page) {
      await sleep(300)
      await page.click(chatBox)
      await page.type('Every weekday at 8, list my open tasks in Today')
      await sleep(250)
      await page.key('Enter')
      await page.wait(`document.querySelector('.task-card')?.textContent.includes('Next run')`)
      await sleep(2300)
    },
  },
  versions: {
    say: 'Go back to any version',
    start: (page) => open(page, 'Trips/Trip checklist'),
    async play(page) {
      await sleep(300)
      await page.click('[aria-label="Note actions"]')
      await sleep(400)
      await page.click('[role^=menuitem]', 'Version history')
      await sleep(900)
      await page.click('.history-list button', 'v4')
      await sleep(900)
      await page.click('.history-preview header button', 'Compare')
      await sleep(2200)
    },
  },
}

/** Lets the mouse and the keyboard take the time that a hand needs, while `page.filmed`. */
function slowDown(page) {
  let [x, y] = [600, 400]
  const pointer = () =>
    page.js(`
      const over = document.elementFromPoint(${x}, ${y})
      const { cursor } = over ? getComputedStyle(over) : {}
      return cursor === 'auto' && over.closest('input, textarea, [contenteditable]') ? 'text' : cursor ?? 'default'`)
  page.move = async (toX, toY) => {
    const [fromX, fromY] = [x, y]
    const way = Math.hypot(toX - fromX, toY - fromY)
    const time = page.filmed ? Math.min(850, 220 + way * 0.8) : 120
    const began = performance.now()
    for (let part = 0, step = 0; part < 1; step++) {
      part = Math.min(1, (performance.now() - began) / time)
      const eased = part < 0.5 ? 4 * part ** 3 : 1 - (2 - 2 * part) ** 3 / 2
      ;[x, y] = [fromX + (toX - fromX) * eased, fromY + (toY - fromY) * eased]
      await page.send('move', { x, y })
      if (step % 4 === 0 || part === 1) await page.send('pointer', { name: await pointer() })
      await sleep(10)
    }
  }
  page.type = async (text) => {
    for (const letter of text) {
      if (letter === '\n') {
        await sleep(140)
        await page.key('Enter')
        await sleep(140)
      } else await page.send('text', { text: letter })
      await sleep(page.filmed ? 30 + Math.random() * 35 : 14)
    }
  }
}

const unknown = wanted.filter((name) => !scenes[name])
if (unknown.length)
  throw new Error(`No such scene: ${unknown.join(', ')}. There are: ${Object.keys(scenes).join(', ')}`)

/** Films scenes one after the other, with a vault of their own. */
async function film(names, port, target, name) {
  const work = mkdtempSync(join(tmpdir(), 'folio-video-'))
  const pictures = join(work, 'pictures')
  mkdirSync(pictures)
  const [mp4, webp] = ['mp4', 'webp'].map((type) => join(target, `${name}.${type}`))
  const video = join(work, 'video.mp4')
  const { page, signIn, stop } = await startFolio({
    folio,
    program,
    data: join(work, 'data'),
    theme: 'dark',
    port,
    more: { ...reading, ...thesis },
  })
  let last
  try {
    await signIn()
    await page.size(...size)
    slowDown(page)
    await page.send('record', { path: video, folder: pictures, bar: 56, width: 1920 })
    for (const scene of names) {
      const { say, start, play, poster } = scenes[scene]
      await start(page)
      await page.send('caption', { text: say })
      await page.send('go')
      page.filmed = true
      await play(page)
      page.filmed = false
      await page.send('pause')
      if (poster) last = join(pictures, readdirSync(pictures).sort().at(-1))
    }
    const frames = await page.send('stop')
    await writeAnimation(pictures, webp, size[0])
    if (last) await writePoster(last, join(target, 'poster.webp'))
    copyFileSync(video, mp4)
    const weight = (file) => `${file} ${(statSync(file).size / 1e6).toFixed(1)} MB`
    console.log(`${name}: ${(frames / 30).toFixed(1)} s\n  ${weight(mp4)}\n  ${weight(webp)}`)
  } catch (error) {
    const picture = join(tmpdir(), `folio-failed-${name}.png`)
    await page.shot(picture, undefined, 1).catch(() => {})
    console.log(`FAILED ${name}: ${error.message}\n  ${picture}`)
    process.exitCode = 1
  } finally {
    await stop()
    rmSync(work, { recursive: true, force: true })
  }
}

const provider = await startProvider(providerPort, { slow: true })
const tracker = await startTracker(trackerPort)
if (wanted.length) {
  // To try some scenes out: all at the same time, each in a file of its own.
  const target = join(tmpdir(), 'folio-scenes')
  mkdirSync(target, { recursive: true })
  await Promise.all(wanted.map((name, i) => film([name], providerPort + 1 + i, target, name)))
} else await film(Object.keys(scenes), providerPort + 1, join(repo, 'docs/demo'), 'demo')
provider.close()
tracker.close()
process.exit()
