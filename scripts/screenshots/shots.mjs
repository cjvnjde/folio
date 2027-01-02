// What each picture of the docs shows. A picture gets the page of the app and returns
// the area to keep, or nothing for the whole window.
import { chosen } from './app.mjs'
import { sleep } from './rig.mjs'
import { costs, reading, tasks, thesis } from './vault.mjs'

const folders = ['Automations', 'Journal', 'Photography', 'Plans', 'Skills', 'Templates', 'Thesis', 'Trips']

/** A microphone, which this window has not got. It hears something like speech: a tone that
    gets louder and softer. */
const listen = (page) =>
  page.js(`
    const getUserMedia = async () => {
      const context = new AudioContext()
      await context.resume()
      const [tone, volume, out] = [context.createOscillator(), context.createGain(), context.createMediaStreamDestination()]
      const steps = Array.from({ length: 1200 }, (_, i) => Math.max(0.001, 0.3 * Math.abs(Math.sin(i * 0.9) * Math.sin(i * 0.23)) ** 1.5))
      volume.gain.setValueCurveAtTime(steps, context.currentTime, 120)
      tone.connect(volume).connect(out)
      tone.start()
      return out.stream
    }
    Object.defineProperty(navigator, 'mediaDevices', { value: { getUserMedia }, configurable: true })`)

/** Opens a note from the tree, with the folder of the note alone open there. */
export async function open(page, path, { chat = false, tree = true, source = false } = {}) {
  const [folder, name] = path.split('/')
  await page.js(`
    // See web/src/sync/appState.ts. As the latest choice, it counts for the server too.
    const keep = (key, value) => localStorage.setItem(key, JSON.stringify({ value, at: Date.now() }))
    const prefs = { chatMinimized: ${!chat}, left: true, source: ${source}, outline: false }
    for (const [name, value] of Object.entries(prefs)) keep('folio.state.prefs.' + name, value)
    Object.keys(localStorage).filter((key) => /^folio.state.(folder|beside):/.test(key)).forEach((key) => keep(key))`)
  await page.load()
  // After a chat without a note, the sidebar still shows the chats.
  await page.wait(`document.querySelector('[role=tab], [role=treeitem]')`)
  if (
    await page.js(`return document.querySelector('[role=tab][aria-selected=false]')?.textContent === 'Files'`)
  )
    await page.click('[role=tab]', 'Files')
  await page.wait(`document.querySelector('[role=treeitem]')`)
  await listen(page)
  await sleep(500)
  const item = (name) => `[role=treeitem][aria-label="${name}"]`
  for (const other of folders) {
    const expanded = await page.js(
      `return document.querySelector('${item(other)}[aria-expanded]')?.getAttribute('aria-expanded')`,
    )
    // Only some of the pictures have a thesis.
    if (expanded && expanded !== String(other === folder)) {
      await page.click(item(other) + '[aria-expanded]')
      await sleep(250)
    }
  }
  const opened = `document.querySelector('.cm-content') && document.querySelector('.file-title')?.textContent.endsWith('${name}')`
  // A project note has no row, but a button that shows while the mouse is over its folder.
  const row = item(name === 'Project' ? folder : name)
  const click = async () => {
    if (name !== 'Project') return page.click(row)
    await page.hover(row)
    await sleep(200)
    await page.click(`${row} .fn-project`)
  }
  await page.js(`document.querySelector('${row}').scrollIntoView({ block: 'nearest' })`)
  await sleep(200)
  await click()
  // The tree may still have been moving under the mouse.
  await page.wait(opened, 2500).catch(async () => {
    await click()
    await page.wait(opened)
  })
  await sleep(1200)
  if (!tree) {
    await page.click('[aria-label="Close sidebar"]')
    await sleep(500)
  }
}

/** Puts the mouse where nothing reacts to it. */
const park = async (page) => {
  await page.move(960, 92)
  await sleep(350)
}

/** The area around some elements, for a picture of a menu or a dialog. */
async function around(page, selectors, space = 28) {
  const boxes = []
  for (const selector of [selectors].flat()) boxes.push(await page.box(selector))
  const x = Math.max(0, Math.min(...boxes.map((b) => b[0])) - space)
  const y = Math.max(0, Math.min(...boxes.map((b) => b[1])) - space)
  const [width, height] = await page.js('return [innerWidth, innerHeight]')
  const right = Math.min(width, Math.max(...boxes.map((b) => b[0] + b[2])) + space)
  const bottom = Math.min(height, Math.max(...boxes.map((b) => b[1] + b[3])) + space)
  return [x, y, right - x, bottom - y]
}

/** Scrolls the note until a text is this far below the top of the window. */
export const scrollTo = async (page, text, top = 120) => {
  const [, y] = await page.textBox(text)
  await page.js(`
    let e = document.querySelector('.cm-content')
    while (e && !(e.scrollHeight > e.clientHeight + 4 && /auto|scroll/.test(getComputedStyle(e).overflowY))) e = e.parentElement
    if (e) e.scrollTop += ${y - top}`)
  await sleep(500)
}

/** Adds notes as the browser does, and turns the scheduled tasks among them on. */
const schedule = (page, paths) =>
  page.js(`
    const ask = async (path, method, body) => {
      const response = await fetch(path, { method, headers: { 'Content-Type': 'application/json', 'X-Folio': '1' }, body: body && JSON.stringify(body) })
      if (!response.ok) throw new Error(await response.text())
      return response.json()
    }
    const notes = ${JSON.stringify(Object.entries(tasks).filter(([path]) => paths.includes(path)))}
    const operations = notes.map(([path, text], n) => ({
      opId: crypto.randomUUID(), deviceId: '', deviceSequence: Date.now() + n, entityId: crypto.randomUUID(),
      baseRevision: 0, kind: 'create', fileKind: 'note', path, text, editedAt: new Date().toISOString(),
    }))
    await ask('/api/sync', 'POST', { operations })
    const list = await ask('/api/ai/tasks', 'GET')
    for (const { id, hash } of list.tasks) await ask('/api/ai/tasks/' + id, 'PUT', { on: true, hash, allow: [] })
    return list.tasks.length`)

/** Changes what the owner wants of the assistant. */
const wants = (page, change) =>
  page.js(`fetch('/api/ai/personal', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', 'X-Folio': '1' },
    body: ${JSON.stringify(JSON.stringify(change))},
  }).then((answer) => answer.status)`)

/** Turns the suggested words on. */
export const suggest = (page) =>
  page.js(`
    const ask = (method, body) => fetch('/api/ai/models', { method, headers: { 'Content-Type': 'application/json', 'X-Folio': '1' }, body })
    const response = await ask('PUT', JSON.stringify({ ...${JSON.stringify(chosen)}, wordsModel: 'aurora-small' }))
    if (!response.ok) throw new Error(await response.text())`)

export const chatBox = '.ai-composer [contenteditable], .ai-composer textarea'
export const answered = (page, text) =>
  page.wait(`document.body.textContent.includes(${JSON.stringify(text)})`)
/** Starts a chat that belongs to no note. */
export async function ownChat(page) {
  if (
    await page.js(`return document.querySelector('[role=tab][aria-selected=false]')?.textContent === 'Chats'`)
  )
    await page.click('[role=tab]', 'Chats')
  await page.click('[aria-label="New chat"]')
  await page.wait(`document.querySelector(${JSON.stringify(chatBox)})`)
  await sleep(300)
  await page.click(chatBox)
}
/** Asks about the papers of the thesis. */
async function research(page) {
  await open(page, 'Thesis/2 What others found')
  await ownChat(page)
  await page.type('When is a lake calm?')
  await page.key('Enter')
  await answered(page, 'the first in a cold month')
  await page.wait(`document.querySelector('.ai-markdown a.source-label')`)
  await sleep(1500)
}
// A picture of one feature: the note alone, in a small window.
const small = [1040, 680]
const alone = { tree: false }

export const shots = {
  'sign-in': {
    size: [900, 620],
    signedOut: true,
    async take(page) {
      await page.wait(`document.querySelector('input[type=password]')`)
      await page.blur()
    },
  },
  workspace: {
    async take(page) {
      await open(page, 'Trips/Alpine escape')
      await page.blur()
      await park(page)
    },
  },
  source: {
    async take(page) {
      await open(page, 'Trips/Alpine escape', { source: true })
      await page.blur()
      await park(page)
    },
  },
  'slash-menu': {
    size: small,
    async take(page) {
      await open(page, 'Trips/Getting there', alone)
      await page.caretAfter('before you leave.')
      await page.type('\n/')
      await sleep(700)
    },
  },
  selection: {
    size: small,
    async take(page) {
      await open(page, 'Journal/Morning light', alone)
      await page.select('the first ridge turn gold')
      await sleep(500)
      await park(page)
    },
  },
  'suggested-words': {
    size: small,
    async take(page) {
      await suggest(page)
      await open(page, 'Journal/Morning light', alone)
      await page.caretAfter('a sense of scale.')
      await page.type('\n\nAfter the last frame, we will')
      await page.wait(`document.querySelector('.folio-next-words')`)
      await park(page)
    },
  },
  'link-picker': {
    size: small,
    async take(page) {
      await open(page, 'Journal/On the water', alone)
      await page.caretAfter('until about eight.')
      await page.type(' See @tr')
      await sleep(900)
    },
  },
  'link-preview': {
    size: small,
    async take(page) {
      await open(page, 'Trips/Trail notes', alone)
      await scrollTo(page, 'Morning itinerary', 130)
      const [x0, y, x1] = await page.textBox('weekend plan')
      await page.move((x0 + x1) / 2, y)
      await sleep(1600)
    },
  },
  tags: {
    async take(page) {
      await open(page, 'Journal/Morning light')
      await page.click('.folio-tag', '#trip/photo')
      await sleep(400)
      await page.key('Backspace')
      await sleep(200)
      await page.type('#')
      await sleep(900)
      return around(page, 'dialog[open]', 60)
    },
  },
  search: {
    async take(page) {
      await open(page, 'Trips/Alpine escape')
      await page.click('.fn-search')
      await sleep(400)
      await page.type('ridge')
      await sleep(900)
      return around(page, 'dialog[open]', 60)
    },
  },
  'file-menu': {
    async take(page) {
      await open(page, 'Trips/Alpine escape')
      await page.rightClick('[role=treeitem]', 'Getting there')
      await sleep(700)
      return [0, 0, 640, 764]
    },
  },
  template: {
    size: small,
    async take(page) {
      await open(page, 'Journal/On the water', alone)
      await page.click('[aria-label="Open sidebar"]')
      await sleep(400)
      await page.click('[aria-label="New note"]')
      await sleep(900)
      await page.type('Porto')
      await sleep(600)
      await page.hover('.folio-templates button', 'Trip plan')
      await sleep(900)
    },
  },
  properties: {
    size: small,
    async take(page) {
      await open(page, 'Plans/Dolomites', alone)
      await page.click('.cm-content button, .page button', 'Properties')
      await sleep(700)
      await page.blur()
      await park(page)
    },
  },
  'dynamic-view': {
    size: small,
    async take(page) {
      await open(page, 'Plans/All trips', alone)
      await sleep(600)
      await page.click('.cm-content table th', 'note')
      await sleep(900)
      await park(page)
    },
  },
  board: {
    size: small,
    async take(page) {
      await open(page, 'Plans/Trip board', alone)
      await sleep(600)
      const [x, y] = await page.box('.view-card', 'Dolomites')
      const [to, top] = await page.box('.view-card', 'Lisbon')
      await page.drag(x + 60, y + 16, to + 80, top + 100, { hold: true })
      await sleep(400)
    },
  },
  cards: {
    size: small,
    async take(page) {
      await open(page, 'Plans/Trip cards', alone)
      await page.blur()
      await sleep(1200)
      await park(page)
    },
  },
  calendar: {
    size: [1040, 860],
    async take(page) {
      await open(page, 'Plans/Trip calendar', alone)
      await sleep(600)
      // The month of the sample trips, however far it is from now.
      const now = new Date()
      const months = (2027 - now.getFullYear()) * 12 + 6 - now.getMonth()
      for (let i = 0; i < Math.abs(months); i++) {
        await page.click(`[aria-label="${months < 0 ? 'Previous' : 'Next'} month"]`)
        await sleep(80)
      }
      await page.blur()
      await park(page)
    },
  },
  table: {
    size: small,
    async take(page) {
      await open(page, 'Photography/Shot list', alone)
      await page.click('.cm-content td', 'f/8')
      await sleep(600)
    },
  },
  'file-table': {
    size: small,
    async take(page) {
      await open(page, 'Photography/Gear', alone)
      await page.wait(`document.querySelector('.file-table [role=gridcell]')`)
      await page.click('.file-table [role=gridcell]', '1150')
      await sleep(600)
    },
  },
  chart: {
    size: [1200, 785],
    async take(page) {
      await open(page, 'Trips/Saturday trails', alone)
      await page.wait(`document.querySelector('.chart-stage svg')`)
      await page.click('.cm-content td', '220')
      await sleep(700)
    },
  },
  'chart-tools': {
    size: [1040, 980],
    async take(page) {
      await open(page, 'Trips/What it cost', alone)
      await page.wait(`document.querySelector('.chart-stage svg')`)
      await page.click('.chart-stage')
      await sleep(400)
      await page.click('.view-tools .edit-menu', 'Values')
      await sleep(600)
    },
  },
  widgets: {
    size: [1040, 900],
    async take(page) {
      await open(page, 'Trips/Route planner', alone)
      await sleep(900)
      await page.blur()
      await park(page)
    },
  },
  gallery: {
    size: small,
    async take(page) {
      await open(page, 'Trips/Postcards', alone)
      const [x, y, w, h] = await page.box('.cm-content img')
      await page.move(x + w * 1.4, y + h * 0.6)
      await sleep(600)
    },
  },
  'draw-on-image': {
    size: small,
    async take(page) {
      await open(page, 'Trips/Lake study', alone)
      const [x, y, w, h] = await page.box('.cm-content img')
      await page.move(x + w / 2, y + h / 2)
      await sleep(400)
      await page.click('button', 'Edit image')
      await page.wait(`document.querySelector('.picture-stage canvas')`)
      await sleep(900)
      const [cx, cy, cw, ch] = await page.box('.picture-stage')
      await page.key('o')
      await page.drag(cx + cw * 0.49, cy + ch * 0.68, cx + cw * 0.6, cy + ch * 0.86)
      await page.key('a')
      await page.drag(cx + cw * 0.36, cy + ch * 0.5, cx + cw * 0.48, cy + ch * 0.7)
      await sleep(400)
    },
  },
  flowchart: {
    size: small,
    async take(page) {
      await open(page, 'Trips/Trail notes', alone)
      await page.wait(`document.querySelector('.fr-diagram img')`)
      await sleep(500)
      await page.click('.fr-diagram img', undefined, { place: [0.28, 0.5] })
      await page.wait(`document.querySelector('.diagram-stage')`)
      await sleep(1500)
    },
  },
  sequence: {
    size: [1040, 800],
    async take(page) {
      await open(page, 'Plans/Booking the cabin', alone)
      await page.wait(`document.querySelector('.fr-diagram img')`)
      await sleep(500)
      await page.click('.fr-diagram img', undefined, { place: [0.33, 0.267] })
      await sleep(2000)
    },
  },
  equation: {
    size: small,
    async take(page) {
      await open(page, 'Photography/Exposure', alone)
      await page.click('.cm-content .katex')
      await sleep(1800)
      await park(page)
    },
  },
  callouts: {
    size: small,
    async take(page) {
      await open(page, 'Photography/Exposure', alone)
      await page.click('.callout-icon')
      await sleep(700)
    },
  },
  footnote: {
    size: small,
    async take(page) {
      await open(page, 'Photography/Exposure', alone)
      await page.click('.folio-footnote')
      await sleep(800)
    },
  },
  canvas: {
    size: small,
    async take(page) {
      await open(page, 'Plans/Weekend map', alone)
      await sleep(1500)
      await page.hover('.fr-widget')
      await sleep(400)
      await page.click('[aria-label="Expand canvas"]')
      await sleep(2500)
      await park(page)
    },
  },
  'canvas-in-note': {
    size: small,
    async take(page) {
      await open(page, 'Plans/Weekend map', alone)
      await sleep(1500)
      await page.hover('.fr-widget')
      await sleep(400)
      await page.click('.fr-block-tools button', 'Fit')
      await sleep(700)
      await page.blur()
      await park(page)
    },
  },
  sheet: {
    size: small,
    more: costs,
    async take(page) {
      await open(page, 'Trips/Weekend costs', alone)
      await page.wait(`document.querySelector('.drawn-sheet-window table')`)
      await page.hover('.fr-widget')
      await sleep(400)
      await page.click('[aria-label="Expand sheet"]')
      await page.wait(`document.querySelector('.ic-worksheet-cell-outline')`)
      await sleep(1000)
      // The sum. The mouse stays there, because the tools at the top have tooltips.
      const [x, y] = await page.box('.ic-worksheet-sheet-container')
      await page.drag(x + 560, y + 268, x + 561, y + 268)
      await sleep(400)
    },
  },
  'sheet-in-note': {
    size: small,
    more: costs,
    async take(page) {
      await open(page, 'Trips/Weekend costs', alone)
      await page.wait(`document.querySelector('.drawn-sheet-window table')`)
      await sleep(1500)
      await page.blur()
      await park(page)
    },
  },
  chat: {
    size: [1200, 785],
    async take(page) {
      await open(page, 'Trips/Alpine escape', { chat: true })
      await page.click(chatBox)
      await page.type('Add a packing list for Saturday')
      await page.key('Enter')
      await answered(page, 'Dry bag and life jackets')
      await sleep(2500)
      await page.click('[aria-label="Open chat in right panel"]')
      await sleep(900)
      await scrollTo(page, 'Saturday on the lake', 130)
      await page.blur()
      await park(page)
    },
  },
  'chat-notes': {
    size: [1200, 620],
    async take(page) {
      await open(page, 'Trips/Alpine escape')
      await ownChat(page)
      await page.type('What is still to do for the weekend?')
      await page.key('Enter')
      await answered(page, 'before you leave')
      await page.wait(`document.querySelectorAll('.ai-answer a[href*="/n/"]').length > 1`)
      await sleep(1000)
      await page.click('.ai-answer a', 'Alpine escape')
      await page.wait(`document.querySelector('.file-title')?.textContent.endsWith('Alpine escape')`)
      await sleep(900)
      await page.click('.ai-answer a', 'Getting there')
      await page.wait(`document.querySelectorAll('.note-tab').length === 2`)
      await sleep(900)
      await page.click('[role=tab]', 'Files')
      await sleep(400)
      await page.blur()
      // Away from the messages, which would show their buttons.
      await page.move(500, 560)
      await sleep(350)
    },
  },
  'pdf-chat': {
    more: reading,
    size: [1200, 785],
    async take(page) {
      await open(page, 'Photography/Light before sunrise', { chat: true })
      await page.wait(`document.querySelector('.fr-widget canvas')`)
      await page.hover('.fr-widget')
      await sleep(400)
      await page.click('[aria-label="Expand PDF"]')
      await page.wait(`document.querySelector('.paper-quote')`)
      await page.click(chatBox)
      await page.type('What does this mean for Saturday?')
      await page.key('Enter')
      await answered(page, 'set up the tripod')
      await sleep(1500)
      await page.click('[aria-label="Open chat in right panel"]')
      await sleep(1500)
      await page.blur()
      // Away from the message, which would show its buttons.
      await page.move(960, 560)
      await sleep(350)
    },
  },
  chats: {
    more: thesis,
    size: [1280, 760],
    async take(page) {
      await open(page, 'Trips/Alpine escape', { chat: true })
      await page.click(chatBox)
      await page.type('Add a packing list for Saturday')
      await page.key('Enter')
      await answered(page, 'based on the early start')
      for (const [question, answer] of [
        ['Make a picture of the ridge at first light', 'Should it have a lake'],
        ['When is a lake calm?', 'the first in a cold month'],
      ]) {
        await ownChat(page)
        await page.type(question)
        await page.key('Enter')
        await answered(page, answer)
      }
      await sleep(1500)
      await page.blur()
      // Away from the messages, which would show their buttons.
      await page.move(700, 640)
      await sleep(400)
    },
  },
  research: {
    more: thesis,
    size: [1200, 785],
    async take(page) {
      await research(page)
      await page.click('[aria-label="Close sidebar"]')
      await sleep(600)
      await page.blur()
      await page.hover('.ai-markdown p a.source-label', 'Light')
      await sleep(1200)
    },
  },
  'research-steps': {
    more: thesis,
    size: [1040, 760],
    async take(page) {
      await research(page)
      await page.click('[aria-label="Close sidebar"]')
      await sleep(600)
      await page.click('.ai-did summary', 'Worked')
      await sleep(400)
      await page.click('.ai-helped summary', 'Berg')
      await sleep(600)
      // From its first line, below the title of the chat.
      await page.js(`
        const list = document.querySelector('.ai-did')
        list.style.scrollMarginTop = '60px'
        list.scrollIntoView()`)
      await sleep(300)
      await page.blur()
      await park(page)
    },
  },
  'source-in-note': {
    more: thesis,
    size: small,
    async take(page) {
      await open(page, 'Thesis/2 What others found', alone)
      await page.blur()
      await page.hover('.cm-content a.source-label, .cm-content .source-label', 'Berg')
      await sleep(1400)
    },
  },
  project: {
    more: thesis,
    size: [1200, 785],
    async take(page) {
      await open(page, 'Thesis/Project')
      await page.blur()
      await park(page)
    },
  },
  question: {
    size: small,
    async take(page) {
      await open(page, 'Trips/Lake study')
      await ownChat(page)
      await page.type('Make a cover for the field journal, and let me choose the look')
      await page.key('Enter')
      await page.wait(`document.querySelectorAll('.ai-choice').length === 3`)
      await page.click('[aria-label="Close sidebar"]')
      await sleep(1500)
      await page.blur()
      await page.hover('.ai-choice', 'Still water')
      await sleep(500)
    },
  },
  'chat-voice': {
    size: small,
    async take(page) {
      await open(page, 'Trips/Alpine escape', { chat: true, tree: false })
      await page.click(chatBox)
      await page.type('For Saturday: ')
      await page.click('.ai-composer button[aria-label*="ictate"]')
      await sleep(7000)
      await park(page)
    },
  },
  'chat-picture': {
    async take(page) {
      await open(page, 'Trips/Alpine escape')
      await page.click('[role=tab]', 'Chats')
      await page.click('[aria-label="New chat"]')
      await page.wait(`document.querySelector(${JSON.stringify(chatBox)})`)
      await page.click(chatBox)
      await page.type('Make a picture of the ridge at first light')
      await page.key('Enter')
      await answered(page, 'Should it have a lake')
      await page.wait(`document.querySelector('.ai-picture img')?.complete`)
      await sleep(1500)
      // The buttons show while the mouse is there.
      const [x, y, width, height] = await page.box('.ai-picture')
      await page.move(x + width / 2, y + height / 2)
      await sleep(600)
    },
  },
  passages: {
    size: [1200, 785],
    async take(page) {
      await open(page, 'Trips/Lake study', { chat: true, tree: false })
      await page.click(chatBox)
      await page.type('Would ')
      await page.click('[aria-label="Open chat in right panel"]')
      await sleep(900)
      const quote = async (text) => {
        await page.select(text)
        await sleep(400)
        await page.click('button[aria-label="Add to chat"]:not(.fr-chat)')
        await sleep(600)
      }
      await quote('matte paper')
      await page.type('suit the colors of ')
      await page.hover('.fr-picture')
      await sleep(400)
      await page.click('.fr-chat')
      await sleep(600)
      await page.type('and leave room for ')
      await quote('a handwritten date')
      await page.type('below it?')
      await park(page)
      await sleep(600)
    },
  },
  skills: {
    size: small,
    async take(page) {
      await open(page, 'Trips/Getting there', { chat: true, tree: false })
      await page.click(chatBox)
      await page.type('/')
      await sleep(900)
      await park(page)
    },
  },
  'mcp-servers': {
    size: small,
    async take(page) {
      await open(page, 'Trips/Getting there', { chat: true, tree: false })
      await wants(page, { askFirst: true })
      await page.click(chatBox)
      await page.type('@tra')
      await sleep(500)
      await page.key('Enter')
      await page.type('remind me to call the cabin about the keys, a day before we leave')
      await sleep(300)
      await page.key('Enter')
      await answered(page, 'create_issue')
      await sleep(900)
      await park(page)
    },
  },
  'task-in-chat': {
    size: small,
    async take(page) {
      await open(page, 'Trips/Getting there', { chat: true, tree: false })
      await page.click(chatBox)
      await page.type('Every weekday at 8, list my open tasks in Today')
      await page.key('Enter')
      await page.wait(`document.querySelector('.task-card')?.textContent.includes('Next run')`)
      await sleep(1500)
      await park(page)
    },
  },
  'scheduled-task': {
    size: [1040, 760],
    async take(page) {
      await open(page, 'Trips/Getting there')
      await schedule(page, ['Automations/Open tasks.md'])
      await page.wait(`document.querySelector('[aria-label^="Automations · "]')`)
      await page.click('.fn-bottom [aria-label^="Automations"]')
      await page.wait(`document.querySelector('.task-name')`)
      await page.click('.task-name', 'Open tasks')
      await page.wait(`document.querySelector('.task-strip')`)
      await sleep(500)
      await page.click('.task-strip button', 'Run now')
      await answered(page, 'Listed 9 open tasks')
      await sleep(900)
      await page.blur()
      await park(page)
    },
  },
  'scheduled-tasks': {
    async take(page) {
      await open(page, 'Trips/Getting there')
      await schedule(page, Object.keys(tasks))
      await page.wait(`document.querySelector('[aria-label^="Automations · "]')`)
      await page.click('.fn-bottom [aria-label^="Automations"]')
      await page.wait(`document.querySelectorAll('.task-name').length === 3`)
      await page.click('.task-name', 'Open tasks')
      await page.wait(`document.querySelector('.task-strip')`)
      await sleep(500)
      await page.click('.task-strip button', 'Run now')
      await answered(page, 'Listed 9 open tasks')
      // The assistant changes one, and the owner turned another off.
      await page.js(`
        const headers = { 'Content-Type': 'application/json', 'X-Folio': '1' }
        const { tasks } = await (await fetch('/api/ai/tasks')).json()
        const task = (name) => tasks.find(({ path }) => path.includes(name))
        const { id } = task('Issues')
        const doc = await (await fetch('/api/files/' + id)).json()
        const operation = { opId: crypto.randomUUID(), deviceId: '', deviceSequence: Date.now(), entityId: id, path: doc.path, kind: 'edit', assisted: true, baseRevision: doc.revision, text: doc.text.replace('Monday at 9:00', 'Monday at 7:30'), editedAt: new Date().toISOString() }
        const saved = await fetch('/api/sync', { method: 'POST', headers, body: JSON.stringify({ operations: [operation] }) })
        if (!saved.ok) throw new Error(await saved.text())
        const off = await fetch('/api/ai/tasks/' + task('Trail').id, { method: 'PUT', headers, body: JSON.stringify({ on: false, hash: '' }) })
        if (!off.ok) throw new Error(await off.text())`)
      await page.wait(`document.querySelector('[aria-label="Automations · 1 paused"]')`)
      await page.click('.fn-bottom [aria-label^="Automations"]')
      await page.wait(`document.querySelectorAll('.task-row').length === 3`)
      await sleep(900)
      await page.blur()
      return around(page, 'dialog[open]', 40)
    },
  },
  comment: {
    async take(page) {
      await open(page, 'Trips/Trail notes')
      await page.select('the birch grove')
      await sleep(500)
      await page.click('.ai-toolbar [aria-label="Comment"]')
      await sleep(700)
      await page.type('Which route would you take for sunrise?')
      await page.key('Enter')
      await answered(page, 'if the wind picks up')
      await sleep(1500)
      await page.blur()
      await park(page)
    },
  },
  'image-comment': {
    async take(page) {
      await open(page, 'Trips/Lake study')
      const [x, y, w, h] = await page.box('.cm-content img')
      await page.move(x + w / 2, y + h / 2)
      await sleep(400)
      await page.click('[aria-label="Comment on image"]')
      await sleep(700)
      await page.type('Mark where to look first')
      await page.key('Enter')
      await sleep(5000)
      await page.blur()
      await park(page)
    },
  },
  'voice-note': {
    size: small,
    async take(page) {
      await open(page, 'Journal/On the water', alone)
      await page.caretAfter('until about eight.')
      await page.key('End')
      for (const [i, seconds] of [6, 9].entries()) {
        await page.type('\n\n/voice')
        await sleep(500)
        await page.key('Enter')
        await page.wait(`document.querySelector('.voice-recorder.is-recording')`)
        await sleep(seconds * 1000)
        if (i) break
        await page.click('.voice-stop')
        await page.wait(`document.querySelector('.cm-content').textContent.includes('second paddle')`)
        await sleep(500)
        // The last word is on its own, with the microphone.
        await page.caretAfter('bring the big')
        await page.key('End')
      }
      await page.blur()
      await park(page)
      // The recorder runs through a stop of the clock, so both themes show the same time.
      await page.wait(`document.querySelector('.voice-time').textContent === '0:12'`)
    },
  },
  history: {
    async take(page) {
      await open(page, 'Trips/Trip checklist')
      await page.click('[aria-label="Note actions"]')
      await sleep(400)
      await page.click('[role^=menuitem]', 'Version history')
      await sleep(900)
      await page.click('.history-list button', 'v4')
      await sleep(600)
      await page.click('.history-preview header button', 'Compare')
      await sleep(900)
      await park(page)
    },
  },
  settings: {
    async take(page) {
      await open(page, 'Trips/Alpine escape')
      await wants(page, {
        instructions: 'Answer in short sentences. Use metric units. In lists of films, always add the year.',
      })
      await page.click('.fn-bottom button', 'Settings')
      await page.click('dialog[open] nav button', 'AI')
      await page.wait(`document.querySelector('.instructions textarea')?.value`)
      await sleep(900)
      await page.blur()
      return around(page, 'dialog[open]', 40)
    },
  },
  memory: {
    async take(page) {
      await open(page, 'Trips/Alpine escape')
      const lines = [
        { text: 'Lives in Leiden' },
        { text: 'Prefers trains over flights' },
        { text: 'Hikes at most 15 km a day' },
        {
          text: 'How I want meeting minutes written',
          details:
            'Decisions first, each with a name. Then the open tasks as a checklist, with person and date. No more than ten lines, and no introduction.',
        },
        { text: 'Sister Kim only watches documentaries' },
      ]
      for (const [index, line] of lines.entries())
        await page.js(`fetch('/api/ai/memories/line-${index}', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json', 'X-Folio': '1' },
          body: ${JSON.stringify(JSON.stringify(line))},
        }).then((answer) => answer.status)`)
      await page.click('.fn-bottom button', 'Settings')
      await page.click('dialog[open] nav button', 'AI')
      await page.wait(
        `[...document.querySelectorAll('dialog[open] .settings-more')].some((b) => b.textContent.includes('Memory'))`,
      )
      await page.js(
        `[...document.querySelectorAll('dialog[open] .settings-more')].find((b) => b.textContent.includes('Memory')).scrollIntoView()`,
      )
      await sleep(300)
      await page.click('dialog[open] .settings-more', 'Memory')
      await page.wait(`document.querySelectorAll('.memory-list li').length === ${lines.length}`)
      await sleep(900)
      await page.blur()
      return around(page, 'dialog[open]', 40)
    },
  },
  'git-first-push': {
    // Nothing is sent, and nobody is asked, before the push is allowed.
    settings: { GIT_MODE: 'backup', GIT_URL: 'https://github.com/you/notes.git', GIT_USERNAME: 'you' },
    async take(page) {
      await open(page, 'Trips/Alpine escape')
      await page.click('.fn-bottom button', 'Settings')
      await page.wait(`document.querySelector('.git-settings pre')`)
      await sleep(1500)
      await page.js(`document.querySelector('.git-settings').scrollIntoView({ block: 'start' })`)
      await page.blur()
      return around(page, '.git-settings', 16)
    },
  },
  shortcuts: {
    async take(page) {
      await open(page, 'Trips/Alpine escape')
      await page.click('.fn-bottom button', 'Settings')
      await page.click('dialog[open] nav button', 'Shortcuts')
      await page.wait(`document.querySelector('.shortcut-row')`)
      await sleep(700)
      await page.click('.shortcut-row .shortcut-keys', '⌘J')
      await page.key('o', 'cmd')
      await page.wait(`document.querySelector('.shortcut-answer button')`)
      await sleep(900)
      await page.blur()
      return around(page, 'dialog[open]', 40)
    },
  },
  'ai-models': {
    async take(page) {
      await open(page, 'Trips/Alpine escape')
      await page.click('.fn-bottom button', 'Settings')
      await page.click('dialog[open] nav button', 'AI')
      await page.click('dialog[open] .settings-more', 'Models')
      await sleep(700)
      await page.click('dialog[open] .model-head button')
      await page.wait(`document.querySelector('.model-picker [role=option]')`)
      await sleep(900)
      await page.blur()
      return around(page, 'dialog[open]', 40)
    },
  },
}
