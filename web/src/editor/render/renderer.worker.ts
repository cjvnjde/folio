import type { LayoutModel } from '@mermaid-js/core/layout'
import { Marked, type Token, type Tokens } from 'marked'
import { fences, lex, noteSyntax } from '../../markdown/noteSyntax'
import { headingSlugs } from '../../markdown/slugs'
import { isFlowchart } from '../diagrams/diagramKind'
import type { Parsed } from '../diagrams/flowchart'
import { withoutBar, type Change, type ParsedSequence } from '../diagrams/sequence'
import type { Sides } from '../diagrams/sides'

export interface Job {
  kind: 'mermaid' | 'math' | 'inlineMath' | 'table' | 'note'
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

const parser = new Marked(noteSyntax)
// Where a note shows without the editor, its code has colors, and some of it is drawn (see source.ts).
const printer = new Marked(noteSyntax, fences)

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

/** The note, or a part of it together with the footnotes that it has the numbers of. */
function read(source: string, fragment: string) {
  const all = lex(printer, source)
  if (!fragment) return { tokens: all, footnotes: '' }
  // withFootnotes() in source.ts has put them there.
  const end = all.findLastIndex(({ raw }) => raw.startsWith('<footer data-footnotes>'))
  if (end < 0) return { tokens: section(all, fragment), footnotes: '' }
  const tokens = section(all.slice(0, end), fragment)
  const text = tokens.map(({ raw }) => raw).join('')
  const footnotes = printer
    .parser(all.slice(end))
    .replace(/<dt>(.*)<\/dt>\n<dd>[^]*?<\/dd>\n/g, (note, label: string) =>
      text.includes(` data-footnote="${label.toLowerCase()}"`) ? note : '',
    )
  return { tokens, footnotes: footnotes.includes('<dt>') ? footnotes : '' }
}

const maxOutput = 512 * 1024

// What the next flowchart is laid out with, and what became of the last one.
const flow: { sides: Sides; layout: LayoutModel | null } = { sides: {}, layout: null }

// Mermaid is large, and only needed by notes with diagrams.
let loading: Promise<typeof import('mermaid')> | undefined
const mermaid = () =>
  (loading ??= Promise.all([import('mermaid'), import('../diagrams/flowLayout')])
    .then(([mermaid, { layoutFlowchart }]) => {
      mermaid.registerLayoutLoaders([
        {
          name: 'folio',
          supports: ['pin'],
          loader: async () => (graph, context) => (flow.layout = layoutFlowchart(graph, flow.sides, context)),
        },
      ])
      return mermaid
    })
    .catch((error) => {
      loading = undefined
      throw error
    }))

const katex = () => import('katex')

// Loads the heavy part that a job needs. A table should never load the diagram engine or the
// TeX engine.
async function prepare({ kind }: Job | FlowJob | SequenceJob | PrintJob) {
  if (kind === 'mermaid' || kind === 'flowchart' || kind === 'sequence') await mermaid()
  else if (kind === 'math' || kind === 'inlineMath') await katex()
}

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

const partSize = 16_000
const tags = /<(\/?)(?:article|aside|blockquote|details|div|dl|figure|footer|ol|section|table|ul)\b/gi

function print({ source, fragment }: PrintJob) {
  const parts: string[] = []
  let part: Token[] = []
  let size = 0
  // How many elements are open whose content is Markdown again. They stay in one part.
  let open = 0
  const end = () => part.length && parts.push(printer.parser(part))
  const { tokens, footnotes } = read(source, fragment)
  for (const token of tokens) {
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
  if (footnotes) parts.push(footnotes)
  return parts
}

async function render({ kind, source, dark, fragment }: Job) {
  if (kind === 'mermaid') return diagram(source, dark)
  if (kind === 'math' || kind === 'inlineMath') {
    const { renderToString } = await katex()
    return renderToString(source, {
      displayMode: kind === 'math',
      trust: false,
      strict: 'error',
      throwOnError: true,
      maxExpand: 256,
      maxSize: 20,
    })
  }
  if (kind === 'note') {
    const { tokens, footnotes } = read(source, fragment)
    return printer.parser(tokens) + footnotes
  }
  // The rows of a table in a quote or a list still have its marks and spaces.
  return parser.parser(lex(parser, source.replace(/^[ \t]*(?:>[ \t]?)*[ \t]*/gm, '')))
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
    await prepare(data)
    // From here on it is the source that takes the time, and no longer the network.
    self.postMessage({ started: true })
    if (data.kind === 'print') return self.postMessage({ result: print(data) })
    const output = await result(data)
    if ((typeof output === 'string' ? output : output.svg).length > maxOutput)
      throw new Error('Preview is too large')
    self.postMessage({ result: output })
  } catch (err) {
    self.postMessage({ error: forEditor ? mistakeOf(err) : messageOf(err) })
  }
}
