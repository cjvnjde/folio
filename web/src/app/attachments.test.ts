import { expect, it } from 'vitest'
import { attachmentLinks } from './attachments'

const added = (name: string, type = '', path = `Trips/assets/${name}`) => ({ file: { name, type }, path })

it('puts pictures next to each other and other files on lines of their own', () => {
  expect(
    attachmentLinks('Trips/Rome.md', [
      added('one.png', 'image/png'),
      added('two.mp4', 'video/mp4'),
      added('plan.pdf', 'application/pdf'),
      added('three.jpg'),
    ]),
  ).toBe('![one](assets/one.png) ![two](assets/two.mp4)\n[plan](assets/plan.pdf)\n![three](assets/three.jpg)')
})

it('embeds sound, web pages and canvases', () => {
  expect(
    attachmentLinks('Trips/Rome.md', [
      added('talk.mp3', 'audio/mpeg'),
      added('map.html'),
      added('route.excalidraw'),
    ]),
  ).toBe('![talk](assets/talk.mp3)\n![map](assets/map.html)\n![route](assets/route.excalidraw)')
})

it('writes links that Markdown can read', () => {
  expect(attachmentLinks('Rome.md', [added('a [1] (b).pdf', '', 'Files/a [1] (b).pdf')])).toBe(
    '[a \\[1\\] (b)](Files/a%20%5B1%5D%20%28b%29.pdf)',
  )
  expect(attachmentLinks('Rome.md', [])).toBe('')
})
