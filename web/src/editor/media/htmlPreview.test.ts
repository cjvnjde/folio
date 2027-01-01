// @vitest-environment jsdom
import { EditorState } from '@codemirror/state'
import { expect, it, vi } from 'vitest'
import '../../ui/testingDom'
import { LiveData } from '../charts/liveData'
import { LiveSheets } from '../sheet/liveSheets'
import { answerView, htmlPreview } from './htmlPreview'

/** What a piece of HTML in the page gets: its port for clicks, and the one for data. */
function load(frame: HTMLIFrameElement) {
  document.body.append(frame)
  const post = vi.spyOn(frame.contentWindow!, 'postMessage').mockImplementation(() => {})
  frame.dispatchEvent(new Event('load'))
  const [, , ports] = post.mock.lastCall as unknown as [object, string, MessagePort[]]
  return ports
}

it('lets the view of a question say what is set, and nothing else', async () => {
  const set = vi.fn()
  const frame = answerView('<p>Nights', set)
  document.body.append(frame)
  const post = vi.spyOn(frame.contentWindow!, 'postMessage').mockImplementation(() => {})
  frame.dispatchEvent(new Event('load'))
  const [message, , ports] = post.mock.lastCall as unknown as [object, string, MessagePort[]]
  expect(message).toMatchObject({ folioHTML: '<p>Nights', answers: true })
  const port = ports[2]
  for (const said of [['publish', 'x', '1'], 'x'.repeat(16_385), ' 3 nights ']) port.postMessage(said)
  await vi.waitFor(() => expect(set).toHaveBeenCalled())
  expect(set.mock.calls).toEqual([['3 nights']])
  for (const open of ports) open.close()
})

it('lets only the HTML change cells that the owner clicked or typed in last', async () => {
  const sheets = new LiveSheets(() => undefined)
  const set = vi.spyOn(sheets, 'set').mockResolvedValue()
  const data = new LiveData({ state: EditorState.create() }, sheets)
  const ctl = new AbortController()
  const frames = ['<p>One', '<p>Two'].map((html) => htmlPreview(html, () => data.connect(ctl.signal)))
  const [one, two] = frames.map(load)
  let calls = 0
  const write = (port: MessagePort) =>
    new Promise((resolve) => {
      port.onmessage = ({ data: [, problem] }) => resolve(problem)
      port.postMessage(['set', ++calls, 'Costs', '{"A1":1}'])
    })
  const refused = 'Cells can only change after a click or a key in this HTML.'
  try {
    // It can take the focus on its own.
    frames[0].focus()
    expect(await write(one[2])).toBe(refused)
    one[1].postMessage('used')
    expect(await write(one[2])).toBe('')
    frames[1].focus()
    expect(await write(two[2])).toBe(refused)
    expect(await write(one[2])).toBe(refused)
    two[1].postMessage('used')
    expect(await write(two[2])).toBe('')
    // The owner goes on in the note, and the HTML takes the focus back.
    window.dispatchEvent(new Event('focus'))
    expect(await write(two[2])).toBe(refused)
    expect(set.mock.calls).toEqual([
      ['Costs', { A1: 1 }],
      ['Costs', { A1: 1 }],
    ])
  } finally {
    ctl.abort()
    data.destroy()
    for (const port of [...one, ...two]) port.close()
    for (const frame of frames) frame.remove()
  }
})
