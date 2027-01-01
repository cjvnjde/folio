import type { Marked, MarkedExtension, TokenizerAndRendererExtension, Tokens } from 'marked'
import { blankAt } from './blank'
import { emStrong } from './emphasis'
import { tagMarkup } from './tags'

/** Text as HTML. */
export function escape(text: string) {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
}

const isMermaid = (lang?: string) => lang?.trim().toLowerCase() === 'mermaid'

/** ==Marked== text. */
export const highlight: TokenizerAndRendererExtension = {
  name: 'highlight',
  level: 'inline',
  start: (src) => src.indexOf('=='),
  tokenizer(src) {
    // An == in code doesn't end it.
    const match = /^==(?!==)((?:`[^`]*`|`(?![^`]*`)|\\[^]|[^`\\])+?)==/.exec(src)
    if (match) return { type: 'highlight', raw: match[0], tokens: this.lexer.inlineTokens(match[1]) }
  },
  renderer({ tokens }) {
    return `<mark>${this.parser.parseInline(tokens!)}</mark>`
  },
}

/**
 * What a note has beyond the usual Markdown, wherever it shows without the editor. The editor
 * has the same rules in grammar.ts. Both have to pass the cases in noteSyntax.test.ts.
 */
export const noteSyntax: MarkedExtension = {
  gfm: true,
  // The editor shows every line of a paragraph on its own line.
  breaks: true,
  renderer: {
    code({ text, lang }) {
      if (!isMermaid(lang)) return false
      return `<span data-render="mermaid">${escape(text)}</span>`
    },
  },
  tokenizer: {
    // The text of a footnote. If it is one word, it looks like a link address.
    def: (src) => (/^ {0,3}\[\^/.test(src) ? undefined : false),
    emStrong,
  },
  extensions: [
    {
      // An equation between two lines with only $$. Its lines are no list or heading.
      name: 'equation',
      level: 'block',
      start: (src) => /^\$\$[ \t]*$/m.exec(src)?.index,
      tokenizer(src) {
        const match = /^\$\$[ \t]*\n([\s\S]*?)\n\$\$[ \t]*(?:\n+|$)/.exec(src)
        if (match) return { type: 'equation', raw: match[0], text: match[1] }
      },
      renderer: ({ text }) => `<p><span data-render="math">${escape(text)}</span></p>\n`,
    },
    {
      // A task on a line of its own, without a list, as in the editor.
      name: 'task',
      level: 'inline',
      start: (src) => src.search(/\[[ xX]?\]/),
      tokenizer(src, before) {
        const match = /^(\[[ xX]?\])(?=[ \t\n]|$)(.*)(\n?)/.exec(src)
        const last = before.at(-1)
        if (!match || (last && last.type !== 'br' && !last.raw.endsWith('\n'))) return
        const [raw, mark, text, more] = match
        const tokens = this.lexer.inlineTokens(text)
        return { type: 'task', raw, mark, tokens, wrap: last?.type === 'text', more: !!more }
      },
      renderer({ mark, tokens, wrap, more }) {
        const box = `<input${/x/i.test(mark) ? ' checked' : ''} type="checkbox">`
        return (wrap ? '<br>' : '') + box + this.parser.parseInline(tokens!) + (more ? '<br>' : '')
      },
    },
    {
      name: 'wiki',
      level: 'inline',
      start: (src) => src.search(/!?\[\[/),
      tokenizer(src) {
        const match = /^(!?)\[\[([^[\]\n|]+)(?:\|([^[\]\n]*))?\]\]/.exec(src)
        if (match)
          return { type: 'wiki', raw: match[0], embed: !!match[1], target: match[2], alias: match[3] }
      },
      renderer({ embed, target, alias }) {
        const path = escape(target)
        if (!embed) return `<a data-wiki href="${path}">${escape(alias || target)}</a>`
        const size = /^(\d{1,4})(?:x\d{1,4})?$/.exec(alias ?? '')
        return `<img data-wiki src="${path}" alt="${escape(size ? '' : alias || '')}" width="${size?.[1] ?? ''}">`
      },
    },
    tagMarkup,
    {
      name: 'blank',
      level: 'inline',
      start: (src) => src.indexOf('{{'),
      tokenizer(src) {
        const found = blankAt(src, 0)
        if (found) return { type: 'blank', raw: found[0], text: found[1] }
      },
      renderer: ({ text }) => `<span data-blank>${escape(text)}</span>`,
    },
    {
      name: 'formula',
      level: 'inline',
      start: (src) => src.indexOf('$'),
      tokenizer(src) {
        const match = /^\$\$([^$\n]+)\$\$|^\$(?!\s)((?:\\.|[^$\n\\])+)(?<!\s)\$(?!\d)/.exec(src)
        if (match) return { type: 'formula', raw: match[0], display: !!match[1], text: match[1] ?? match[2] }
      },
      renderer({ display, text }) {
        return `<span data-render="${display ? 'math' : 'inlineMath'}">${escape(text)}</span>`
      },
    },
    highlight,
  ],
}

/** Gives the blocks of code to who draws them, for their colors and what else is in them. */
export const fences: MarkedExtension = {
  renderer: {
    code({ text, lang }) {
      return !isMermaid(lang) && `<span data-fence="${escape(lang ?? '')}">${escape(text)}</span>`
    },
  },
}

/** Reads Markdown. */
export function lex(marked: Marked, source: string) {
  const tokens = marked.lexer(source)
  // The editor's own tables keep the brackets, too.
  void marked.walkTokens(tokens, (token) => {
    if (token.type !== 'table') return
    for (const { tokens } of [token.header, ...token.rows].flat() as Tokens.TableCell[]) {
      const [first] = tokens
      if (first?.type === 'task')
        tokens.splice(0, 1, { type: 'text', raw: first.mark, text: first.mark }, ...first.tokens!)
    }
  })
  return tokens
}
