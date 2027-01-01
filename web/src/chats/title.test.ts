import { expect, it } from 'vitest'
import { titleOf } from './title'

it.each([
  ['  What is\nnew?', 'What is'],
  ['@quote:1 @image:2 Compare these', 'Compare these'],
  ['Is @quote:1 the same as @selection:12?', 'Is @quote 1 the same as @selection 12?'],
  ['@image:3', '@image 3'],
  ['@[Slow \\[old\\] films](/chat/a1-b2) goes on', '@Slow [old] films goes on'],
  ['What does \\_\\_init\\_\\_ do?', 'What does __init__ do?'],
  // It never ends in half an emoji.
  [`${'a'.repeat(118)}😀 and more`, `${'a'.repeat(118)}…`],
])('calls a chat with the message %j "%s"', (message, title) => {
  expect(titleOf(message)).toBe(title)
})
