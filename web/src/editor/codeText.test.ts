// @vitest-environment jsdom
import { expect, it } from 'vitest'
import { codeText, languageOf } from './codeText'

it.each([
  ['a.json', 'json'],
  ['a.jsonl', 'json'],
  ['A.YML', 'yaml'],
  ['a.pyi', 'python'],
])('knows the language of %s', async (name, language) => {
  expect((await languageOf(name))?.language.name).toBe(language)
})

it.each(['Dockerfile', 'Containerfile', 'a.zsh'])('has colors for %s', async (name) => {
  expect(await languageOf(name)).toBeDefined()
})

it('colors code and keeps every character of it', async () => {
  const source = 'def a():\n    return "<b>"  # done\n'
  const [block, more] = await codeText('a.py', source)
  expect(block.textContent).toBe(source)
  expect(block.querySelector('.tok-keyword')!.textContent).toBe('def')
  expect(block.querySelector('.tok-string')!.textContent).toBe('"<b>"')
  expect(block.classList.contains('is-plain')).toBe(false)
  expect(more).toBeUndefined()
})

it('shows text without a language as it is', async () => {
  const [block] = await codeText('a.txt', 'one\r\n<b>two</b>')
  expect(block.textContent).toBe('one\n<b>two</b>')
  expect(block.classList.contains('is-plain')).toBe(true)
})

it('shows only the beginning of a long file, and says so', async () => {
  const [block, more] = await codeText('a.txt', 'line\n'.repeat(5000))
  expect(block.textContent.split('\n')).toHaveLength(1000)
  expect(more.textContent).toContain('beginning of the file')
})
