import { EditorState } from '@codemirror/state'
import { describe, expect, it } from 'vitest'
import { markdownSupport } from '../../markdown/grammar'
import { previewAt } from './sourcePreview'

// Finds the preview at the "¦" marker.
function at(text: string) {
  const pos = text.indexOf('¦')
  const state = EditorState.create({ doc: text.replace('¦', ''), extensions: markdownSupport })
  const found = previewAt(state, pos)
  return found && { kind: found.kind, source: found.source, target: found.target }
}

describe('previewAt', () => {
  it('finds pictures by link, reference and wiki embed', () => {
    expect(at('See ![a¦lt](assets/a.png) here')).toEqual({
      kind: 'embed',
      source: '![alt](assets/a.png)',
      target: 'assets/a.png',
    })
    expect(at('![logo][l¦ogo]\n\n[logo]: <assets/l b.png>')).toEqual({
      kind: 'embed',
      source: '![logo](<assets/l b.png>)',
      target: 'assets/l b.png',
    })
    expect(at('![a¦][the  logo]\n\n[The logo]: logo.png')?.target).toBe('logo.png')
    expect(at('![[pic¦ture.png|200]]')).toEqual({
      kind: 'embed',
      source: '![[picture.png|200]]',
      target: 'picture.png',
    })
    expect(at('| A |\n| - |\n| ![[pic¦ture.png\\|200]] |')?.target).toBe('picture.png')
    expect(at('![a¦](my\\_logo.png)')?.target).toBe('my_logo.png')
    expect(at('<img src="a.png" al¦t="">')).toEqual({
      kind: 'html',
      source: '<img src="a.png" alt="">',
      target: undefined,
    })
    expect(at('Text <img src="a.png"¦> text')).toEqual({
      kind: 'html',
      source: '<img src="a.png">',
      target: undefined,
    })
  })

  it('finds diagrams, charts, views and formulas from anywhere in the block', () => {
    expect(at('```mermaid\ngraph TD\n  A -¦-> B\n```')).toEqual({
      kind: 'mermaid',
      source: 'graph TD\n  A --> B',
      target: undefined,
    })
    expect(at('|a|\n|-|\n|1|\n\n```html-embed table=previous\n<p>¦</p>\n```')).toEqual({
      kind: 'interactive',
      source: '<p></p>',
      target: '1',
    })
    expect(at('Inline $x^¦2$ math')).toEqual({ kind: 'inlineMath', source: 'x^2', target: undefined })
  })

  it('ignores links, plain code and unfinished blocks', () => {
    expect(at('[a¦](b.png)')).toBeNull()
    expect(at('```js\nlet ¦a\n```')).toBeNull()
    expect(at('```mermaid\ngraph ¦TD')).toBeNull()
    expect(at('Plain ¦text')).toBeNull()
  })
})
