import { Marked, type TokenizerAndRendererExtension, type Tokens } from 'marked'
import { withBlocks, withFootnotes } from '../../editor/render/source'
import { escape, fences, lex, noteSyntax } from '../../markdown/noteSyntax'

// An answer is Markdown with all that a note can have, and with the LaTeX of models that
// write \( \) and \[ \] around it, or $$ around several lines.

/** Whether brackets with a backslash stand around a formula, and not only around words. */
const isFormula = (text: string) => /[\\^_=+<>{}]|^\s[^]*\s$/.test(text)

const latex: TokenizerAndRendererExtension[] = [
  {
    name: 'latexBlock',
    level: 'block',
    start: (src) => /^\\\[[ \t]*$/m.exec(src)?.index,
    tokenizer(src) {
      const match = /^\\\[[ \t]*\n([^]*?)\n[ \t]*\\\][ \t]*(?:\n+|$)/.exec(src)
      if (match) return { type: 'equation', raw: match[0], text: match[1] }
    },
  },
  {
    name: 'latex',
    level: 'inline',
    start: (src) => src.search(/\\[([]|\$\$/),
    tokenizer(src) {
      if (this.lexer.state.inLink) return
      const match = /^(?:\\\(([^]+?)\\\)|\\\[([^]+?)\\\]|\$\$([^$]+)\$\$)/.exec(src)
      if (!match) return
      const [raw, inline, display, lines] = match
      if (inline) return { type: 'formula', raw, text: inline.trim() }
      if (lines || isFormula(display)) return { type: 'formula', raw, display: true, text: lines || display }
    },
  },
]

// Some models put a backslash before the quotation marks around the words of a source, as in
// JSON: [Name](address \"words\"). The server does the same in PlainTitles() of
// internal/links/cited.go, but the text comes here before that, and older answers still have it.
const escapedTitle: TokenizerAndRendererExtension = {
  name: 'escapedTitle',
  level: 'inline',
  tokenizer(src) {
    const match =
      /^(\[(?:\\.|[^[\]\\])*\]\((?:<[^<>\n]*>|(?:[^\s()<]|\([^\s()]*\))+)[ \t]+)\\("(?:[^"\\\n]|\\.)*?)\\("[ \t]*\))/.exec(
        src,
      )
    if (!match || this.lexer.state.inLink) return
    const [raw, start, title, end] = match
    const [link] = this.lexer.inlineTokens(start + title + end)
    if (link.type === 'link') return { ...link, raw }
  },
}

const finished = new Marked(noteSyntax, fences, { extensions: [...latex, escapedTitle] })

// The end of an answer that is still being written can be a link without its end:
// "[Name", "[Name](address" or '[Name](address "words of the source'. An address with
// spaces or a closing bracket too many can't become one any more.
const unfinishedName = /(?:[^[\]()\n]|\([^[\]()\n]*(?:\)|$))*/
const unfinishedAddress = /(?:<[^<>\n]*>?|(?:[^\s()<]|\([^\s()]*(?:\)|$))*)/
const unfinishedTitle =
  /(?:\s+(?:"(?:\\.|[^"\\])*\\?(?:"\s*)?|\\(?:"(?:\\(?!"\s*\)).|[^"\\])*(?:\\(?:"\s*)?)?)?)?)?/
const unfinishedLink = new RegExp(
  `^!?\\[(${unfinishedName.source})(?:\\]\\(${unfinishedAddress.source}${unfinishedTitle.source})?$`,
)
const unfinishedWiki = /^!?\[\[([^[\]\n|]*)(?:\|([^[\]\n]*))?\]?$/

// The same for the name of a callout or a footnote, for a highlight and for an HTML tag.
const unfinishedMark = /^(?:\[[!^][\w-]*|==?|<\/?[a-z]*\d?(?:\s+[a-z-]+=(?:"[^"\n]*"?)?)*\s*)$/i

/** Whether a formula begins here that has no end yet. An amount of money is none. */
function beginsFormula(src: string) {
  if (/^(?:\$\$|\\[([]|[\\$]$)/.test(src)) return true
  const text = /^\$([^$\n]+)$/.exec(src)?.[1]
  return !!text && (/[\\^_{]/.test(text) || (/^[^\s\d]/.test(text) && text.length < 60))
}

/** All of the answer so far. */
let soFar = ''

/** Shows only what the finished text does: the name of a link, and nothing of a formula. */
const unfinished: TokenizerAndRendererExtension = {
  name: 'unfinished',
  level: 'inline',
  start: (src) => src.search(/!?\[|[$\\<=]/),
  tokenizer(src) {
    const type = 'unfinished'
    const wiki = unfinishedWiki.exec(src)
    if (soFar.endsWith(src.trimEnd())) {
      if (unfinishedMark.test(src) || beginsFormula(src)) return { type, raw: src }
      const marked = /^==(?=[^=\s])((?:=?[^=\n])*)=?$/.exec(src)?.[1]
      if (marked) return { type: 'highlight', raw: src, tokens: this.lexer.inlineTokens(marked) }
    }
    const name = wiki ? wiki[2] || wiki[1] : unfinishedLink.exec(src)?.[1]
    if (name !== undefined) return { type, raw: src, tokens: this.lexer.inlineTokens(name) }
  },
  renderer({ tokens = [] }) {
    return this.parser.parseInline(tokens)
  },
}

/** What the fence of a block says that shows only once all of it is there. */
export const making = 'drawn-later'

/** What such a block is called until then, by its language. */
const later: Record<string, string> = {
  mermaid: 'diagram',
  'folio-chart': 'chart',
  'folio-view': 'view',
  'html-embed': 'page',
}

function isClosed({ raw, codeBlockStyle }: Tokens.Code) {
  if (codeBlockStyle === 'indented') return true
  const fence = /^ {0,3}(`{3,}|~{3,})/.exec(raw)?.[1]
  const close = /\n {0,3}(`{3,}|~{3,})[ \t]*\n*$/.exec(raw)?.[1]
  return !!fence && !!close?.startsWith(fence)
}

// Nothing of the vault or of another site loads, and no link leads anywhere, while a tool call
// can still replace the text.
const partial = new Marked(
  noteSyntax,
  fences,
  { extensions: latex },
  {
    extensions: [
      unfinished,
      escapedTitle,
      {
        name: 'wiki',
        renderer: ({ target, alias }) => escape(alias || target),
      },
    ],
    renderer: {
      image: ({ text }) => escape(text),
      link({ tokens }) {
        return this.parser.parseInline(tokens)
      },
      code(token) {
        if (isClosed(token)) return false
        // The language is still being written.
        if (!token.raw.includes('\n')) return ''
        const name = later[token.lang?.split(/\s/)[0].toLowerCase() ?? '']
        return name
          ? `<span data-fence="${making}">${name}</span>`
          : `<pre><code>${escape(token.text)}</code></pre>`
      },
    },
  },
)

/** The HTML of an answer, or of what there is of it while it is `growing`. */
export function answerHTML(text: string, growing = false) {
  const source = withFootnotes(withBlocks(text.replace(/\r\n?/g, '\n')))
  const marked = growing ? partial : finished
  soFar = source.trimEnd()
  return marked.parser(lex(marked, source))
}
