// @vitest-environment jsdom
import { expect, it } from 'vitest'
import { openEditor } from '../testing/testMount'

const note = `---
status: bokked
---
Helo \`codd\` #trpi <b>htmll</b> $mth$ [sumit](https://adress.example "quotd") and [[Nmae]] and <mark style="background:#dcebff">bluwd</mark>

\`\`\`js
fencd
\`\`\`

- lisst
  \`\`\`
  indentd
  \`\`\`
`

/** Whether the browser checks a word, or nothing if the word does not show. */
function isChecked(content: HTMLElement, word: string) {
  const texts = document.createTreeWalker(content, NodeFilter.SHOW_TEXT)
  while (texts.nextNode()) {
    const { textContent, parentElement } = texts.currentNode
    if (textContent!.includes(word))
      return parentElement!.closest('[spellcheck]')!.getAttribute('spellcheck') === 'true'
  }
}

it('checks the spelling of the text, but not of code, addresses, tags and properties', async () => {
  const { view, update, close } = await openEditor(note, { source: true })
  const checked = (word: string) => isChecked(view.contentDOM, word)
  const [text, other] = [
    ['Helo', 'sumit', 'lisst', 'bluwd'],
    ['bokked', 'codd', 'trpi', 'mth', 'adress', 'quotd', 'Nmae', 'dcebff', 'fencd', 'indentd'],
  ]
  expect(text.filter(checked)).toEqual(text)
  expect(other.map(checked)).toEqual(other.map(() => false))
  await update({ source: false })
  expect(text.filter(checked)).toEqual(text)
  expect(['codd', 'trpi', 'Nmae', 'fencd', 'indentd'].map(checked)).toEqual(Array(5).fill(false))
  await close()
})
