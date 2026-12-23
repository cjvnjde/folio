import { expect, it } from 'vitest'
import type { Document } from '../api'
import { LocalIndex } from './localIndex'

it('finds tagged notes offline', () => {
  const doc = (id: string, text: string) => ({ id, path: `${id}.md`, kind: 'note', text }) as Document
  const docs = [doc('a', 'Pack\nthe bag #Trip'), doc('b', '#trip/hiking'), doc('c', 'Soup')]
  const index = new LocalIndex(docs)
  expect(index.tags(docs)).toEqual({
    tags: [
      { name: 'Trip', notes: ['a'] },
      { name: 'trip/hiking', notes: ['b'] },
    ],
    partial: false,
  })
  expect(index.withTag('trip', docs).hits).toEqual([
    { id: 'a', path: 'a.md', from: 13, excerpt: 'the bag #Trip' },
    { id: 'b', path: 'b.md', from: 0, excerpt: '#trip/hiking' },
  ])
  const line = 'walking '.repeat(20)
  const long = doc('e', `Before\r\n${line}#trip ${line}\r\nAfter`)
  const [{ excerpt }] = new LocalIndex([long]).withTag('trip', [long]).hits
  expect(excerpt).toMatch(/^…walking walking .*walking #trip walking [^\n]*$/)
  index.update(doc('b', 'Nothing'))
  expect(index.withTag('trip', [...docs, doc('d', '')]).partial).toBe(true)
})

it('finds the same backlinks offline as the server does', () => {
  const doc = (path: string, text = '') => ({ id: path, path, kind: 'note', text }) as Document
  const source = [
    '| Page | Why |',
    '| --- | --- |',
    '| [[Plan\\|the plan]] | first |',
    '',
    '[escaped](a\\_b.md), [entity](R&amp;D.md) and `[[Notes]]`',
  ].join('\n')
  const docs = [doc('From.md', source), doc('Plan.md'), doc('a_b.md'), doc('R&D.md'), doc('Notes.md')]
  const index = new LocalIndex(docs)
  const from = (id: string) => index.links(id, docs).inbound.map((hit) => hit.path)
  expect(from('Plan.md')).toEqual(['From.md'])
  expect(from('a_b.md')).toEqual(['From.md'])
  expect(from('R&D.md')).toEqual(['From.md'])
  expect(from('Notes.md')).toEqual([])
})
