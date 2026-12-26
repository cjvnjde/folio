import type { LayoutModel } from '@mermaid-js/core/layout'
import { Marked, type MarkedExtension, type Token, type Tokens } from 'marked'
import { blankAt } from '../../markdown/blank'
import { headingSlugs } from '../../markdown/slugs'
import { tagMarkup } from '../../markdown/tags'
import { isFlowchart } from '../diagrams/diagramKind'
import type { Parsed } from '../diagrams/flowchart'
import { withoutBar, type Change, type ParsedSequence } from '../diagrams/sequence'
import type { Sides } from '../diagrams/sides'

export interface Job {
  kind: 'mermaid' | 'math' | 'inlineMath' | 'table' | 'embed' | 'note'
  source: string
  dark: boolean
  fragment: string
}
/** Turns all of a note into HTML for a PDF, in parts to draw one after the other. */
export interface PrintJob {
  kind: 'print'
  source: string
  fragment: string
}
/** Draws a flowchart that is open for editing. */
export interface FlowJob {
  kind: 'flowchart'
  source: string
  dark: boolean
  sides: Sides
}
/** A flowchart, or why there is none. */
export interface FlowResult {
  svg: string
  /** Null when the picture has places that the editor can't tell. */
  layout: LayoutModel | null
  parsed: Parsed
}
/** Draws a sequence diagram that is open for editing. */
export interface SequenceJob {
  kind: 'sequence'
  source: Change
  dark: boolean
  /** Whether the end of a bar can go when it comes before the start. */
  mends: boolean
}
export interface SequenceResult {
  svg: string
  source: Change
  parsed: ParsedSequence
}

function escape(text: string) {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
}

const isMermaid = (lang?: string) => lang?.trim().toLowerCase() === 'mermaid'

const syntax: MarkedExtension = {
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
        const match = /^\$\$([\s\S]+?)\$\$|^\$(?!\s)((?:\\.|[^$\n\\])+?)\$(?!\d)/.exec(src)
        if (match) return { type: 'formula', raw: match[0], display: !!match[1], text: match[1] ?? match[2] }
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
        if (match) return { type: 'highlight', raw: match[0], tokens: this.lexer.inlineTokens(match[1]) }
      },
      renderer({ tokens }) {
        return `<mark>${this.parser.parseInline(tokens!)}</mark>`
      },
    },
  ],
}
const parser = new Marked(syntax)
// A PDF has the colors of the code, and draws some of it (see pdf/source.ts).
const printer = new Marked(syntax, {
  renderer: {
    code({ text, lang }) {
      return !isMermaid(lang) && `<span data-fence="${escape(lang ?? '')}">${escape(text)}</span>`
    },
  },
})

// The headings of the note, also those in quotes and lists, each with the blocks
// it stands between.
function* headingsIn(
  blocks: Token[],
): Generator<{ blocks: Token[]; index: number; heading: Tokens.Heading }> {
  for (const [index, block] of blocks.entries()) {
    if (block.type === 'heading') yield { blocks, index, heading: block as Tokens.Heading }
    else if (block.type === 'blockquote') yield* headingsIn(block.tokens!)
    else if (block.type === 'list')
      for (const item of (block as Tokens.List).items) yield* headingsIn(item.tokens)
  }
}

// Work on tokens, not heading-shaped lines inside fenced code. Lex the whole
// document first so reference links can point to definitions outside the section.
function section(tokens: Token[], fragment: string): Token[] {
  if (!fragment) return tokens
  if (fragment.startsWith('^')) {
    for (let i = 0; i < tokens.length; i++) {
      const token = tokens[i]
      if (token.type === 'code' || token.type === 'html') continue
      const lines = token.raw.trimEnd().split('\n')
      if (!lines.some((line) => line.trim() === fragment || line.trimEnd().endsWith(' ' + fragment))) continue
      if (token.raw.trim() !== fragment) return [token]
      while (i > 0 && tokens[i - 1].type === 'space') i--
      if (i > 0) return [tokens[i - 1]]
      break
    }
    throw new Error('Referenced block not found')
  }
  const key = fragment.trim().toLowerCase()
  const slug = headingSlugs()
  const found = [...headingsIn(tokens)].map((place) => ({ ...place, slug: slug(place.heading.text.trim()) }))
  const start =
    found.find((place) => place.slug === key) ??
    found.find((place) => place.heading.text.trim().toLowerCase() === key)
  if (!start) throw new Error('Heading not found')
  const { blocks, index, heading } = start
  const end = blocks.findIndex(
    (block, i) => i > index && block.type === 'heading' && (block as Tokens.Heading).depth <= heading.depth,
  )
  return blocks.slice(index, end < 0 ? undefined : end)
}

const maxOutput = 512 * 1024

// What the next flowchart is laid out with, and what became of the last one.
const flow: { sides: Sides; layout: LayoutModel | null } = { sides: {}, layout: null }

// Mermaid is large, and only needed by notes with diagrams.
let loading: Promise<typeof import('mermaid')> | undefined
const mermaid = () =>
  (loading ??= Promise.all([import('mermaid'), import('../diagrams/flowLayout')]).then(
    ([mermaid, { layoutFlowchart }]) => {
      mermaid.registerLayoutLoaders([
        {
          name: 'folio',
          supports: ['pin'],
          loader: async () => (graph, context) => (flow.layout = layoutFlowchart(graph, flow.sides, context)),
        },
      ])
      return mermaid
    },
  ))

async function diagram(source: string, dark: boolean) {
  const { render } = await mermaid()
  const { svg } = await render('folio', source, {
    config: {
      securityLevel: 'strict',
      startOnLoad: false,
      linkSchemes: [],
      deterministic: true,
      theme: dark ? 'dark' : 'default',
      themeVariables: {
        actorFooterPadding: 0,
        // Its own notes are as bright in the dark theme as in the light one.
        ...(dark && { noteBkgColor: '#332d1a', noteBorderColor: '#7d6c34', noteTextColor: '#ece3c6' }),
      },
      // As much room around the picture as a flowchart has, so that it starts where the text
      // does.
      sequence: { diagramMarginX: 8, diagramMarginY: 8, bottomMarginAdj: 10 },
      ...(isFlowchart(source) && { layout: 'folio' }),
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

async function flowchart(job: FlowJob): Promise<FlowResult> {
  const { prepare } = await mermaid()
  const { parse } = await prepare(job.source)
  Object.assign(flow, { sides: job.sides, layout: null })
  try {
    const svg = await diagram(job.source, job.dark)
    return { svg, layout: flow.layout, parsed: parse as unknown as Parsed }
  } finally {
    flow.sides = {}
  }
}

async function sequence({ source, dark, mends }: SequenceJob): Promise<SequenceResult> {
  const { prepare } = await mermaid()
  for (let tries = 0; ; tries++)
    try {
      const { parse } = await prepare(source.text)
      const svg = await diagram(source.text, dark)
      return { svg, source, parsed: parse as unknown as ParsedSequence }
    } catch (error) {
      const { line, message } = error as { line?: number; message: string }
      if (!mends || tries > 30 || !line || !message.includes('is not active here')) throw error
      source = withoutBar(source, line - 1)
    }
}

function lex(marked: Marked, source: string) {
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

const partSize = 16_000
const tags = /<(\/?)(?:article|aside|blockquote|details|div|dl|figure|footer|ol|section|table|ul)\b/gi

function print({ source, fragment }: PrintJob) {
  const parts: string[] = []
  let part: Token[] = []
  let size = 0
  // How many elements are open whose content is Markdown again. They stay in one part.
  let open = 0
  const end = () => part.length && parts.push(printer.parser(part))
  for (const token of section(lex(printer, source), fragment)) {
    part.push(token)
    size += token.raw.length
    if (token.type === 'html')
      for (const [, closing] of token.raw.matchAll(tags)) open = Math.max(0, open + (closing ? -1 : 1))
    if (open || size < partSize) continue
    end()
    part = []
    size = 0
  }
  end()
  return parts
}

async function render({ kind, source, dark, fragment }: Job) {
  // Choose the heavyweight renderer at runtime; an image or table should
  // never load either the diagram engine or the TeX engine.
  if (kind === 'mermaid') return diagram(source, dark)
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
  // The rows of a table in a quote or a list still have its marks and spaces.
  if (kind === 'table') source = source.replace(/^[ \t]*(?:>[ \t]?)*[ \t]*/gm, '')
  return parser.parser(section(lex(parser, source), fragment))
}

const messageOf = (reason: unknown) =>
  reason instanceof Error ? reason.message.slice(0, 320) : 'Preview unavailable'

// Mermaid's message repeats the code around a mistake. Where the code shows as well,
// the number of its line is enough.
function mistakeOf(reason: unknown) {
  const { line, shortMessage } = reason as { line?: number; shortMessage?: string }
  return line && shortMessage ? `Line ${line}: ${shortMessage.split('\n')[0]}` : messageOf(reason)
}

const result = (data: Job | FlowJob | SequenceJob) =>
  data.kind === 'flowchart' ? flowchart(data) : data.kind === 'sequence' ? sequence(data) : render(data)

self.onmessage = async ({ data }: MessageEvent<Job | FlowJob | SequenceJob | PrintJob>) => {
  const forEditor = data.kind === 'flowchart' || data.kind === 'sequence'
  try {
    if (data.kind === 'print') return self.postMessage({ result: print(data) })
    const output = await result(data)
    if ((typeof output === 'string' ? output : output.svg).length > maxOutput)
      throw new Error('Preview is too large')
    self.postMessage({ result: output })
  } catch (err) {
    self.postMessage({ error: forEditor ? mistakeOf(err) : messageOf(err) })
  }
}
