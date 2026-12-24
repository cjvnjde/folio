// Drives the window of window/main.swift as a person would: by what is on the page.
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'

export const sleep = (ms) => new Promise((done) => setTimeout(done, ms))

const keys = {
  Enter: ['\r', 36],
  Escape: ['\u001b', 53],
  Tab: ['\t', 48],
  Backspace: ['\u007f', 51],
  Up: ['\uf700', 126],
  Down: ['\uf701', 125],
  Left: ['\uf702', 123],
  Right: ['\uf703', 124],
  End: ['\uf72b', 119],
  a: ['a', 0],
  o: ['o', 31],
}

/** Opens the window. WebKit keeps the data of the page in the home folder that is given. */
export async function openWindow(program, base, { width, height, home }) {
  const child = spawn(program, {
    stdio: ['pipe', 'pipe', 'inherit'],
    env: { ...process.env, CFFIXED_USER_HOME: home },
  })
  const waiting = new Map()
  let last = 0
  createInterface({ input: child.stdout }).on('line', (line) => {
    const { id, result } = JSON.parse(line)
    waiting.get(id)?.(result)
    waiting.delete(id)
  })
  const send = (op, args = {}) =>
    new Promise((resolve, reject) => {
      const id = ++last
      const timer = setTimeout(
        () => reject(new Error(`No answer to ${op} ${JSON.stringify(args)}`.slice(0, 200))),
        20_000,
      )
      waiting.set(id, (result) => {
        clearTimeout(timer)
        if (result?.error) reject(new Error(result.error))
        else resolve(result)
      })
      child.stdin.write(JSON.stringify({ id, op, ...args }) + '\n')
    })

  const js = (code) => send('eval', { js: code })
  let at = [width / 2, height / 2]

  const page = {
    send,
    js,
    size: (w, h) => send('size', { w, h }),
    theme: (name) => send('theme', { name }),
    async load(path = '/') {
      await send('load', { url: base + path })
      await sleep(300)
    },
    async wait(condition, ms = 10_000) {
      const end = Date.now() + ms
      while (Date.now() < end) {
        if (await js(`return !!(${condition})`)) return
        await sleep(60)
      }
      throw new Error('Never happened: ' + condition)
    },
    /** The place of the first visible element, by selector and by a part of its text or label. */
    async box(selector, text) {
      const box = await js(`
        const text = ${JSON.stringify(text ?? null)}
        for (const e of document.querySelectorAll(${JSON.stringify(selector)})) {
          const r = e.getBoundingClientRect()
          if (!r.width || !r.height || getComputedStyle(e).visibility === 'hidden') continue
          if (text !== null && !(e.textContent + ' ' + (e.getAttribute('aria-label') ?? '') + ' ' + (e.title ?? '')).includes(text)) continue
          return [r.x, r.y, r.width, r.height]
        }
        return null`)
      if (!box) throw new Error(`Not on the page: ${selector} ${text ?? ''}`)
      return box
    },
    /** Where a piece of text starts and ends. */
    async textBox(text, root = '.cm-content') {
      const box = await js(`
        const walk = document.createTreeWalker(document.querySelector(${JSON.stringify(root)}), 4)
        let node
        while ((node = walk.nextNode())) {
          const i = node.data.indexOf(${JSON.stringify(text)})
          if (i < 0) continue
          const range = document.createRange()
          range.setStart(node, i)
          range.setEnd(node, i + ${text.length})
          const all = [...range.getClientRects()]
          return [all[0].left, (all[0].top + all[0].bottom) / 2, all.at(-1).right, (all.at(-1).top + all.at(-1).bottom) / 2]
        }
        return null`)
      if (!box) throw new Error('No such text: ' + text)
      return box
    },
    /** Moves the mouse in steps, as some parts react to the way and not only to the end. */
    async move(x, y, steps = 12) {
      const [x0, y0] = at
      for (let i = 1; i <= steps; i++) {
        at = [x0 + ((x - x0) * i) / steps, y0 + ((y - y0) * i) / steps]
        await send('move', { x: at[0], y: at[1] })
        await sleep(12)
      }
    },
    async clickAt(x, y, { clicks = 1, mods = '' } = {}) {
      await page.move(x, y)
      await sleep(80)
      for (let i = 1; i <= clicks; i++) {
        await send('down', { clicks: i, mods })
        await sleep(50)
        await send('up', { clicks: i, mods })
        await sleep(50)
      }
    },
    async hover(selector, text, [fx, fy] = [0.5, 0.5]) {
      const [x, y, w, h] = await page.box(selector, text)
      await page.move(x + w * fx, y + h * fy)
    },
    async click(selector, text, { place = [0.5, 0.5], ...options } = {}) {
      const [x, y, w, h] = await page.box(selector, text)
      await page.clickAt(x + w * place[0], y + h * place[1], options)
    },
    async rightClick(selector, text) {
      await page.hover(selector, text)
      await sleep(80)
      await send('right')
    },
    async drag(x0, y0, x1, y1, { hold = false } = {}) {
      await page.move(x0, y0)
      await sleep(100)
      await send('down', { clicks: 1 })
      await sleep(60)
      await page.move(x1, y1, 30)
      await sleep(80)
      if (!hold) await send('up', { clicks: 1 })
    },
    async select(text) {
      const [x0, y0, x1, y1] = await page.textBox(text)
      await page.drag(x0 + 0.5, y0, x1 - 0.2, y1)
    },
    /** Puts the caret behind a text of the note. */
    async caretAfter(text) {
      const [, , x, y] = await page.textBox(text)
      await page.clickAt(x + 1, y)
    },
    async type(text) {
      for (const letter of text) {
        if (letter === '\n') await page.key('Enter')
        else await send('text', { text: letter })
        await sleep(14)
      }
    },
    key: (name, mods = '') => {
      const [chars, code] = keys[name]
      return send('key', { chars, code, mods })
    },
    /** Takes the caret away, as when the note has lost the focus. */
    blur: () =>
      js(`document.activeElement?.blur()
        const style = document.createElement('style')
        style.textContent = '.cm-cursorLayer{display:none!important}*{caret-color:transparent!important}'
        document.head.append(style)`),
    shot: (path, area, scale) => send('shot', { path, area, scale }),
    close: () => {
      const ended = new Promise((done) => child.once('exit', done))
      child.stdin.end()
      return ended
    },
  }
  await send('open', { w: width, h: height })
  return page
}
