import { Marked } from 'marked'
import { expect, it } from 'vitest'
import { markdownSupport } from './grammar'
import { lex, noteSyntax } from './noteSyntax'

// What the names of the editor are called without it.
const names: Record<string, string> = {
  InlineMath: 'formula',
  DisplayMath: 'equation',
  Highlight: 'highlight',
  Wiki: 'wiki',
  WikiEmbed: 'wiki',
  Tag: 'tag',
  Blank: 'blank',
  TaskShorthand: 'task',
}

function inEditor(text: string) {
  const found: string[] = []
  markdownSupport.language.parser.parse(text).iterate({
    enter({ name, from, to }) {
      if (names[name]) found.push(`${names[name]} ${text.slice(from, to)}`)
    },
  })
  return found
}

const marked = new Marked(noteSyntax)
function elsewhere(text: string) {
  const found: string[] = []
  void marked.walkTokens(lex(marked, text), ({ type, raw, ...token }) => {
    if (Object.values(names).includes(type))
      found.push(`${type} ${'mark' in token ? token.mark : raw.trim()}`)
  })
  return found
}

it.each<[text: string, ...found: string[]]>([
  ['The mass is $m_1$, and $$E = mc^2$$', 'formula $m_1$', 'formula $$E = mc^2$$'],
  ['It costs $5 or $6'],
  ['It costs $5 now, or 10 $ later'],
  ['$a $ b$'],
  ['$ a$ and $$a\nb$$'],
  ['A \\$ in $a\\$b$', 'formula $a\\$b$'],
  ['So\n\n$$\n- a\n$$\n\nholds', 'equation $$\n- a\n$$'],
  ['A ==mark== and ==a = b==', 'highlight ==mark==', 'highlight ==a = b=='],
  ['==One\nline more==', 'highlight ==One\nline more=='],
  ['==With **bold** and $a = b$==', 'highlight ==With **bold** and $a = b$==', 'formula $a = b$'],
  ['==If `a == b` holds==', 'highlight ==If `a == b` holds=='],
  ['A \\==mark and `==code==`, a == b'],
  [
    '[[Note]], [[Note#Part|name]] and ![[a.png]]',
    'wiki [[Note]]',
    'wiki [[Note#Part|name]]',
    'wiki ![[a.png]]',
  ],
  ['[[a[b]] and [[\nb]]'],
  ['A #tag/part, no#tag and #1', 'tag #tag/part'],
  ['Dear {{Name}}', 'blank {{Name}}'],
  ['[x] Done\n[ ] Open', 'task [x]', 'task [ ]'],
])('finds the same in the editor and elsewhere: %s', (text, ...found) => {
  expect(inEditor(text)).toEqual(found)
  expect(elsewhere(text)).toEqual(found)
})
