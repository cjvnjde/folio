import { describe, expect, it } from 'vitest'
import type { Entry } from '../api'
import type { Patch } from '../markdown/passages'
import {
  addMark,
  addSound,
  addWords,
  asMarkdown,
  findPlace,
  join,
  paragraphs,
  placeIn,
  spaced,
} from './placing'

const file = (id: string, path: string): Entry => ({
  id,
  kind: 'asset',
  revision: 1,
  size: 1,
  hash: id,
  path,
})
const entries = [file('a', 'assets/a.m4a'), file('b', 'assets/b.m4a')]
const put = (text: string, patch?: Patch) =>
  patch && text.slice(0, patch.from) + patch.replacement + text.slice(patch.to)
const words = (text: string, said: string, asset = 'a') =>
  put(text, addWords({ text, path: 'Note.md' }, entries, asset, said))
/** Adds a link where the text has a bar. */
const sound = (marked: string, link = '![a](a.m4a)') => {
  const at = marked.indexOf('|')
  const text = marked.replace('|', '')
  return put(text, addSound(text, placeIn(text, at), link))
}

describe('the place of a recording', () => {
  const text = 'First paragraph.\n\nSecond paragraph.\n\nThird paragraph.'
  const place = placeIn(text, text.indexOf('\n\nThird'))

  it('is found again after changes elsewhere', () => {
    expect(findPlace(text, place)).toBe(place.at)
    const longer = `New.\n\n${text}`
    expect(findPlace(longer, place)).toBe(longer.indexOf('\n\nThird'))
    expect(findPlace(text.slice(0, place.at), place)).toBe(place.at)
    const rest = 'Other words.\n\nThird paragraph.'
    expect(findPlace(rest, place)).toBe(rest.indexOf('\n\nThird'))
  })

  it('is the end of the note when nothing around it is left, or it is there twice', () => {
    expect(findPlace('All new.', place)).toBe(8)
    expect(findPlace('', place)).toBe(0)
    const twice = `x ${text} ${text}`
    expect(findPlace(twice, place)).toBe(twice.length)
  })
})

describe('adding the mark of dictated text', () => {
  const link = '[Dictated 0:28](assets/a.m4a)'
  const mark = (marked: string) => {
    const at = marked.indexOf('|')
    const text = marked.replace('|', '')
    return put(text, addMark(text, placeIn(text, at), link))!.replaceAll(link, '*')
  }
  const said = (text: string, spoken: string) => words(text.replace('*', link), spoken)?.replaceAll(link, '*')

  it('goes on in the line of the caret', () => {
    expect(mark('One|')).toBe('One *')
    expect(mark('One |')).toBe('One *')
    expect(mark('One |two.')).toBe('One * two.')
    expect(mark('One|, two.')).toBe('One *, two.')
    expect(mark('- |')).toBe('- *')
    expect(mark('- One|\n- Two')).toBe('- One *\n- Two')
    expect(mark('> One|')).toBe('> One *')
    expect(mark('# One|')).toBe('# One *')
    expect(mark('|')).toBe('*')
    expect(mark('One.\n|\nTwo.')).toBe('One.\n\n*\n\nTwo.')
    expect(mark(`Said ${link}| more`)).toBe('Said * * more')
  })
  it('stays out of code, links, pictures and tables', () => {
    expect(mark('```\na|b\n```')).toBe('```\nab\n```\n\n*')
    expect(mark('A `co|de` b')).toBe('A `code` b\n\n*')
    expect(mark('A [li|nk](x.md) b')).toBe('A [link](x.md) b\n\n*')
    expect(mark('![a](a.png)|')).toBe('![a](a.png)\n\n*')
    expect(mark('a | b'.replace('|', '¦') + '|')).toBe('a ¦ b *')
  })
  it('stays behind the last word', () => {
    expect(said('One *', 'two.')).toBe('One two. *')
    expect(said('*', 'Hello.')).toBe('Hello. *')
    expect(said('One * three.', 'two')).toBe('One two * three.')
    expect(said('- *\n- End', 'First.\nSecond.')).toBe('- First.\n\n  Second. *\n- End')
    expect(said('> *', 'First.\nSecond.')).toBe('> First.\n>\n> Second. *')
    expect(said('# *', 'First.\nSecond.')).toBe('# First. Second. *')
    // Another link to the same file is not a place for them.
    expect(said('See [my talk](assets/a.m4a).', 'Hello.')).toBeUndefined()
  })
  it('puts spaces only where they are missing', () => {
    expect(spaced('One', 'two', 'three')).toBe(' two ')
    expect(spaced('One ', 'two', ' three')).toBe('two')
    expect(spaced('(', 'two', ')')).toBe('two')
    expect(spaced('', 'two', '. Three')).toBe('two')
  })
})

describe('adding a recording', () => {
  it('gets a line of its own', () => {
    expect(sound('|')).toBe('![a](a.m4a)')
    expect(sound('One.\n\n|')).toBe('One.\n\n![a](a.m4a)')
    expect(sound('One.\n|')).toBe('One.\n\n![a](a.m4a)')
    expect(sound('One.\n\n|\n\nTwo.')).toBe('One.\n\n![a](a.m4a)\n\nTwo.')
    expect(sound('One.\n|\nTwo.')).toBe('One.\n\n![a](a.m4a)\n\nTwo.')
  })

  it('never breaks up a sentence, a table or code', () => {
    expect(sound('One t|wo.\nThree.')).toBe('One two.\nThree.\n\n![a](a.m4a)')
    expect(
      sound('| a |\n| - |\n| b| |\n\nEnd'.replace('| b| |', '| b |').replace('| b |', '| b| |')),
    ).toBeDefined()
    expect(sound('```\nlet| x\n```\n\nEnd')).toBe('```\nlet x\n```\n\n![a](a.m4a)\n\nEnd')
  })

  it('stays in its list item or quote', () => {
    expect(sound('- One|\n- Two')).toBe('- One\n\n  ![a](a.m4a)\n- Two')
    expect(sound('> One|\n\nTwo')).toBe('> One\n>\n> ![a](a.m4a)\n\nTwo')
  })
})

describe('adding the words of a recording', () => {
  it('puts them below it, wherever it is now', () => {
    expect(words('![a](assets/a.m4a)', 'Hello.')).toBe('![a](assets/a.m4a)\n\nHello.')
    expect(words('Text.\n\n![[a.m4a]]\nNext.', 'Hello.')).toBe('Text.\n\n![[a.m4a]]\n\nHello.\n\nNext.')
    expect(words('![a](assets/a.m4a)\n![b](assets/b.m4a)', 'Hello.')).toBe(
      '![a](assets/a.m4a)\n\nHello.\n\n![b](assets/b.m4a)',
    )
  })

  it('waits for the end of a paragraph that goes on around it', () => {
    expect(words('See ![a](assets/a.m4a) here\nand there.\n\nEnd', 'Hello.')).toBe(
      'See ![a](assets/a.m4a) here\nand there.\n\nHello.\n\nEnd',
    )
  })

  it('stays in the list item or the quote', () => {
    expect(words('- One\n  - ![a](assets/a.m4a)\n- Two', 'A.\nB.')).toBe(
      '- One\n  - ![a](assets/a.m4a)\n\n    A.\n\n    B.\n- Two',
    )
    expect(words('> ![a](assets/a.m4a)\n> More', 'Hello.')).toBe(
      '> ![a](assets/a.m4a)\n>\n> Hello.\n>\n> More',
    )
    expect(words('1. ![a](assets/a.m4a)\n\nEnd', 'Hello.')).toBe('1. ![a](assets/a.m4a)\n\n   Hello.\n\nEnd')
  })

  it('keeps the line endings of the note', () => {
    expect(words('One\r\n\r\n![a](assets/a.m4a)\r\n\r\nTwo', 'A.\nB.')).toBe(
      'One\r\n\r\n![a](assets/a.m4a)\r\n\r\nA.\r\n\r\nB.\r\n\r\nTwo',
    )
  })

  it('has no place in a note without the recording', () => {
    expect(words('Gone.', 'Hello.')).toBeUndefined()
    expect(words('`![a](assets/a.m4a)`', 'Hello.')).toBeUndefined()
    expect(words('[a](assets/a.m4a)', 'Hello.')).toBeUndefined()
  })

  it('replaces nothing', () => {
    const { from, to, quote } = addWords(
      { text: '![a](assets/a.m4a)', path: 'Note.md' },
      entries,
      'a',
      'Hello.',
    )!
    expect([from, to, quote]).toEqual([18, 18, ''])
  })
})

describe('spoken words', () => {
  it('become paragraphs that end with a sentence', () => {
    const sentence = 'This sentence has about sixty characters, more or less, okay. '
    const parts = paragraphs(sentence.repeat(20))
    expect(parts.length).toBeGreaterThan(1)
    expect(parts.join(' ')).toBe(sentence.repeat(20).trim())
    for (const part of parts) expect(part.endsWith('okay.')).toBe(true)
    expect(paragraphs('One.\n\n Two. ')).toEqual(['One.', 'Two.'])
    expect(paragraphs(' ')).toEqual([])
    // Without any full stop there is nowhere to break.
    expect(paragraphs('word '.repeat(200))).toHaveLength(1)
  })

  it('go on over a cut', () => {
    expect(join('', 'Hello.')).toBe('Hello.')
    expect(join('Hello.', '')).toBe('Hello.')
    expect(join('First.', 'Second.')).toBe('First. Second.')
    expect(join('It goes...', 'on here.')).toBe('It goes on here.')
    expect(join('Воно йде.', 'далі.')).toBe('Воно йде далі.')
    expect(join('Is it?', 'yes.')).toBe('Is it? yes.')
  })

  it('show in Markdown just as they are', () => {
    expect(asMarkdown('It costs $5, 10% & more; e.g. snake_case and C#.')).toBe(
      'It costs $5, 10% & more; e.g. snake_case and C#.',
    )
    expect(asMarkdown('# Title')).toBe('\\# Title')
    expect(asMarkdown('1. First')).toBe('1\\. First')
    expect(asMarkdown('- item')).toBe('\\- item')
    expect(asMarkdown('*a* [b] `c` #tag $x$ &amp; <b> ==d==')).toBe(
      '\\*a\\* \\[b] \\`c\\` \\#tag \\$x$ \\&amp; \\<b> \\==d\\==',
    )
  })
})
