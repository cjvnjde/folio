import { expect, it, vi } from 'vitest'
import { withBlocks } from '../render/source'
import { pagesOf } from './pagesOf'

const text = [
  '---\nstatus: open\n---',
  '| Task | Hours |\n| --- | --- |\n| Pack | 2 |',
  '| Task | Hours |\n| --- | --- |\n| Drive | 5 |',
  '```html-embed table=previous\n<p></p>\n```',
  '![Ridge](<assets/Ridge loop.html>) and ![[Other.html]]',
  '<img src="raw.html">',
].join('\n\n')

it('gives the HTML of an embedded note the tables and values of that note', async () => {
  const input = /"input":"(\d)"/.exec(withBlocks(text))?.[1]
  expect(input).toBe('2')
  const ends = new AbortController()
  const { connectData } = pagesOf(text, ends.signal)
  const [reads, other] = [connectData(input)!, connectData()!]
  const heard: unknown[] = []
  reads.onmessage = ({ data }) => heard.push(data)
  reads.postMessage(['on', 'table:'])
  reads.postMessage(['on', 'channel:status'])
  other.postMessage(['publish', 'channel:status', '"open"'])
  await vi.waitFor(() => expect(heard).toHaveLength(2))
  expect(heard).toContainEqual(['table:', '{"headers":["Task","Hours"],"rows":[["Drive","5"]]}'])
  expect(heard).toContainEqual(['channel:status', '"open"'])
  ends.abort()
  expect(connectData()).toBeUndefined()
  reads.close()
  other.close()
})

it('runs only the HTML files that the note embeds, and none that an <img> names', () => {
  const { isPage } = pagesOf(text, new AbortController().signal)
  expect(['assets/Ridge%20loop.html', 'Other.html', 'raw.html', 'Ridge.png'].map(isPage)).toEqual([
    true,
    true,
    false,
    false,
  ])
})
