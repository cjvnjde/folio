// @vitest-environment jsdom
import { expect, it, vi } from 'vitest'
import '../../ui/testingDom'
import { answerView } from './htmlPreview'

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
