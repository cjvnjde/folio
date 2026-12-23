import { expect, it } from 'vitest'
import { lists } from './models'

const model = (id: string) => ({ id, chat: true, image: true })
const saved = { model: 'a', models: { a: [], b: [] }, imageModel: 'c', imageModels: ['c'] }

it('notices a list of models that is older than the saved choices', () => {
  expect(lists([model('a'), model('b'), model('c'), model('d')], saved)).toBe(true)
  expect(lists([model('a'), model('c')], saved)).toBe(false)
  expect(lists([model('a'), model('b')], saved)).toBe(false)
})
