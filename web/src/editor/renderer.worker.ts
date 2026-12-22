import { Marked, type Token, type Tokens } from 'marked'
import { blankAt } from '../blank'
import { tagAt } from '../tags'

export interface Job {
  kind: 'mermaid' | 'math' | 'inlineMath' | 'table' | 'embed' | 'note'
  source: string
  dark: boolean
  fragment: string
}

function escape(text: string) {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
}

const parser = new Marked({
  gfm: true,
  // The editor shows every line of a paragraph on its own line.
  breaks: true,
  renderer: {
    code({ text, lang }) {
      if (lang?.trim().toLowerCase() !== 'mermaid') return false
      return `<span data-render="mermaid">${escape(text)}</span>`
    },
  },
  extensions: [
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
        const match = /^(!?)\[\[([^\]\n|]+)(?:\|([^\]\n]*))?\]\]/.exec(src)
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
    {
      name: 'tag',
      level: 'inline',
      start: (src) => src.indexOf('#'),
      tokenizer(src, before) {
        // The whole label of a link opens the link.
        if (src[0] !== '#' || this.lexer.state.inLink) return
        const last = before.at(-1)?.raw.slice(-2) ?? ''
        const name = tagAt(last + src, last.length)
        if (name) return { type: 'tag', raw: '#' + name, text: name }
      },
      renderer: ({ text }) => `<a data-tag="${escape(text)}">#${escape(text)}</a>`,
    },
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
        const match = /^\$\$([\s\S]+?)\$\$|^\$(?!\s)((?:\\.|[^$\n\\])+?)\$(?!\d)/.exec(src)
        if (match)
          return { type: 'formula', raw: match[0], display: !!match[1], text: match[1] ?? match[2] }
      },
      renderer({ display, text }) {
        return `<span data-render="${display ? 'math' : 'inlineMath'}">${escape(text)}</span>`
      },
    },
    {
      name: 'highlight',
      level: 'inline',
      start: (src) => src.indexOf('=='),
      tokenizer(src) {
        const match = /^==([^=\n]+)==/.exec(src)
        if (match) return { type: 'highlight', raw: match[0], text: match[1] }
      },
      renderer: ({ text }) => `<mark>${escape(text)}</mark>`,
    },
  ],
})

// Work on tokens, not heading-shaped lines inside fenced code. Lex the whole
// document first so reference links can point to definitions outside the section.
function section(tokens: Token[], fragment: string): Token[] {
  if (!fragment) return tokens
  if (fragment.startsWith('^')) {
    for (let i = 0; i < tokens.length; i++) {
      const token = tokens[i]
      if (token.type === 'code' || token.type === 'html') continue
      const lines = token.raw.trimEnd().split('\n')
      if (!lines.some((line) => line.trim() === fragment || line.trimEnd().endsWith(' ' + fragment)))
        continue
      if (token.raw.trim() !== fragment) return [token]
      while (i > 0 && tokens[i - 1].type === 'space') i--
      if (i > 0) return [tokens[i - 1]]
      break
    }
    throw new Error('Referenced block not found')
  }
  const key = fragment.trim().toLowerCase()
  const slugs = new Set<string>()
  const start = tokens.findIndex((token) => {
    if (token.type !== 'heading') return false
    const text = token.text.trim().toLowerCase()
    const stem = text.replace(/[^\p{L}\p{N}\p{M}\s_-]/gu, '').replace(/\s+/g, '-')
    let slug = stem
    for (let n = 1; slugs.has(slug); n++) slug = `${stem}-${n}`
    slugs.add(slug)
    return text === key || slug === key
  })
  if (start < 0) throw new Error('Heading not found')
  const depth = (tokens[start] as Tokens.Heading).depth
  let end = start + 1
  while (end < tokens.length) {
    const token = tokens[end]
    if (token.type === 'heading' && token.depth <= depth) break
    end++
  }
  return tokens.slice(start, end)
}

const maxOutput = 512 * 1024

async function render({ kind, source, dark, fragment }: Job) {
  // Choose the heavyweight renderer at runtime; an image or table should
  // never load either the diagram engine or the TeX engine.
  if (kind === 'mermaid') {
    const { render } = await import('mermaid')
    const { svg } = await render('folio', source, {
      config: {
        securityLevel: 'strict',
        startOnLoad: false,
        linkSchemes: [],
        deterministic: true,
        theme: dark ? 'dark' : 'default',
        output: { cssVariables: false },
        limits: {
          maxSourceLength: 24_000,
          maxEdges: 400,
          maxNodes: 300,
          maxDepth: 32,
          maxOutputLength: maxOutput,
        },
      },
    })
    return svg
  }
  if (kind === 'math' || kind === 'inlineMath') {
    const { renderToString } = await import('katex')
    return renderToString(source, {
      displayMode: kind === 'math',
      trust: false,
      strict: 'error',
      throwOnError: true,
      maxExpand: 256,
      maxSize: 20,
    })
  }
  if (kind === 'embed') return parser.parseInline(source, { async: false })
  const tokens = parser.lexer(source)
  // The editor's own tables keep the brackets, too.
  parser.walkTokens(tokens, (token) => {
    if (token.type !== 'table') return
    for (const { tokens } of [token.header, ...token.rows].flat() as Tokens.TableCell[]) {
      const [first] = tokens
      if (first?.type === 'task')
        tokens.splice(0, 1, { type: 'text', raw: first.mark, text: first.mark }, ...first.tokens!)
    }
  })
  return parser.parser(section(tokens, fragment))
}

self.onmessage = async ({ data }: MessageEvent<Job>) => {
  try {
    const result = await render(data)
    if (result.length > maxOutput) throw new Error('Preview is too large')
    self.postMessage({ result })
  } catch (err) {
    const error = err instanceof Error ? err.message.slice(0, 320) : 'Preview unavailable'
    self.postMessage({ error })
  }
}
