import DOMPurify from 'dompurify'
import { Marked, Renderer, type TokenizerAndRendererExtension, type Tokens } from 'marked'
import type { Entry, Passage } from '../api'
import { blockTools, copyButton } from '../editor/parts/blockTools'
import { htmlPreview, iframePreview } from '../editor/media/htmlPreview'
import { tagMarkup } from '../markdown/tags'
import type { Vault } from '../sync/types'
import { findPage } from '../vault/address'
import { resolve } from '../vault/links'
import { attachments, mentions, passageMentions, type ContextFiles } from './context'
import { labelSource } from './sources'

// How the Markdown of a message becomes elements. Whatever a model or a person
// wrote goes through sanitize(). Only what is added after it can be active.

/** What to put in a message: its plain text when the Markdown cannot be shown. */
type Content = Node | string

const prose =
  'p strong em del h1 h2 h3 h4 h5 h6 pre code ul ol li blockquote br hr table thead tbody tr th td'.split(' ')

function sanitize(html: string, tags: string[] = [], attributes: string[] = []): DocumentFragment | null {
  return DOMPurify.sanitize(html, {
    RETURN_DOM_FRAGMENT: true,
    ALLOWED_TAGS: [...prose, ...tags],
    ALLOWED_ATTR: ['start', ...attributes],
    ALLOW_DATA_ATTR: false,
    ALLOW_ARIA_ATTR: false,
  })
}

const literal = (value: string) =>
  value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')

// Links as notes write them. A model that has read notes writes them too.
const wikiMarkup: TokenizerAndRendererExtension = {
  name: 'wiki',
  level: 'inline',
  start: (src) => src.search(/!?\[\[/),
  tokenizer(src) {
    const match = !this.lexer.state.inLink && /^!?\[\[([^[\]\n|]+)(?:\|([^[\]\n]*))?\]\]/.exec(src)
    if (match) return { type: 'wiki', raw: match[0], target: match[1], text: match[2] || match[1] }
  },
  renderer: ({ target, text }) =>
    `<a data-wiki data-note="${literal(target).replaceAll('"', '&quot;')}">${literal(text)}</a>`,
}

// The end of an answer that is still being written can be a link without its end:
// "[Name", "[Name](address" or '[Name](address "words of the source'. An address with
// spaces or a closing bracket too many can't become one any more.
const unfinishedName = /(?:[^[\]()\n]|\([^[\]()\n]*(?:\)|$))*/
const unfinishedAddress = /(?:<[^<>\n]*>?|(?:[^\s()<]|\([^\s()]*(?:\)|$))*)/
const unfinishedTitle = /(?:\s+(?:"(?:\\.|[^"\\])*\\?(?:"\s*)?)?)?/
const unfinishedLink = new RegExp(
  `^!?\\[(${unfinishedName.source})(?:\\]\\(${unfinishedAddress.source}${unfinishedTitle.source})?$`,
)
const unfinishedWiki = /^!?\[\[([^[\]\n|]*)(?:\|([^[\]\n]*))?\]?$/

/** Shows only the name of such a link, as the finished one does. */
const unfinishedMarkup: TokenizerAndRendererExtension = {
  name: 'unfinished',
  level: 'inline',
  start: (src) => src.search(/!?\[/),
  tokenizer(src) {
    const wiki = unfinishedWiki.exec(src)
    const name = wiki ? wiki[2] || wiki[1] : unfinishedLink.exec(src)?.[1]
    if (name !== undefined) return { type: 'unfinished', raw: src, tokens: this.lexer.inlineTokens(name) }
  },
  renderer({ tokens = [] }) {
    return this.parser.parseInline(tokens)
  },
}

// Partial replies are display-only. Never fetch images, follow links or
// instantiate an interactive preview while a tool call can still replace text.
const partialMarkdown = new Marked({
  gfm: true,
  extensions: [wikiMarkup, unfinishedMarkup],
  renderer: {
    html: () => '',
    image: ({ text }) => literal(text),
    link({ tokens }) {
      return this.parser.parseInline(tokens)
    },
  },
})

/** The answer so far, while it is still being written. */
export function renderPartial(text: string): Content {
  try {
    return sanitize(partialMarkdown.parse(text, { async: false })) ?? text
  } catch {
    return text
  }
}

const answerMarkdown = new Marked({ gfm: true, extensions: [tagMarkup, wikiMarkup] })

class AnswerRenderer extends Renderer {
  readonly previews: HTMLIFrameElement[] = []

  // Only a numbered marker goes through the sanitizer, never active HTML.
  private embed(frame: HTMLIFrameElement) {
    return `<pre title="preview-${this.previews.push(frame) - 1}"></pre>`
  }

  override code(token: Tokens.Code) {
    if (token.lang === 'html-embed') {
      const fence = /^ {0,3}(`{3,}|~{3,})/.exec(token.raw)?.[1]
      const close = /\n {0,3}(`{3,}|~{3,})[ \t]*\n*$/.exec(token.raw)?.[1]
      if (fence && close?.startsWith(fence)) return this.embed(htmlPreview(token.text))
    }
    return super.code(token)
  }

  override html(token: Tokens.HTML | Tokens.Tag) {
    const frame = token.block && iframePreview(token.raw)
    return frame ? this.embed(frame) : ''
  }
}

/** A finished answer. Its links and pictures of the vault wait for connectFiles(). */
export function renderAnswer(
  text: string,
  { onTag, onError }: { onTag: (name: string) => void; onError: (message: string) => void },
): Content {
  const renderer = new AnswerRenderer()
  const content = sanitize(
    answerMarkdown.parse(text, { async: false, renderer }),
    ['a', 'img', 'input'],
    ['href', 'alt', 'src', 'title', 'type', 'disabled', 'checked', 'data-tag', 'data-note', 'data-wiki'],
  )
  if (!content) return text
  for (const link of content.querySelectorAll<HTMLAnchorElement>('a[data-tag]')) {
    const tag = document.createElement('button')
    tag.type = 'button'
    tag.className = 'folio-tag'
    tag.textContent = link.textContent
    tag.onclick = () => onTag(link.dataset.tag!)
    link.replaceWith(tag)
  }
  for (const link of content.querySelectorAll<HTMLAnchorElement>('a[href]')) {
    const href = link.getAttribute('href')!
    if (/^(https?:\/\/|mailto:)/i.test(href)) {
      link.target = '_blank'
      link.rel = 'noreferrer noopener'
    } else if (!/^\/n\/[^/]+/.test(href)) {
      link.dataset.note = href
    }
    if (link.title) labelSource(link)
    if (link.dataset.note) link.removeAttribute('href')
  }
  for (const image of content.querySelectorAll('img')) {
    const src = image.getAttribute('src') ?? ''
    image.removeAttribute('src')
    image.loading = 'lazy'
    image.referrerPolicy = 'no-referrer'
    if (/^https?:\/\//i.test(src) && URL.canParse(src)) {
      const url = new URL(src)
      if (url.origin !== location.origin && !url.username && !url.password) image.src = url.href
    } else if (src) image.dataset.asset = src
  }
  for (const pre of content.querySelectorAll('pre')) {
    if (pre.title.startsWith('preview-')) {
      const frame = renderer.previews[Number(pre.title.slice(8))]
      if (frame) pre.replaceWith(frame)
      continue
    }
    const code = pre.querySelector('code')!
    pre.prepend(blockTools('code', { primary: [copyButton('code', () => code.textContent, onError)] }))
  }
  return content
}

const pageAddress = (entry: Entry) => '/n/' + encodeURIComponent(entry.id)

// Where a link to a file of the vault leads, with the heading it points at.
function fileAddress(entry: Entry, target: string) {
  const heading = target.indexOf('#')
  return pageAddress(entry) + (heading < 0 ? '' : target.slice(heading))
}

/** Points the links and pictures of an answer at the files that have those names now. */
export function connectFiles(
  answer: HTMLElement,
  path: string,
  entries: Entry[],
  assetURL: Vault['assetURL'],
) {
  for (const link of answer.querySelectorAll<HTMLAnchorElement>('a[data-note], a[href^="/n/"]')) {
    let entry: Entry | undefined
    if (link.dataset.note) {
      const matches = resolve(link.dataset.note, 'wiki' in link.dataset, path, entries)
      if (matches.length === 1) {
        entry = matches[0]
        link.href = fileAddress(entry, link.dataset.note)
      } else link.removeAttribute('href')
    } else {
      entry = findPage(link.pathname.split('/')[2], entries)
    }
    if (entry?.kind === 'note' && !entry.deleted) link.dataset.preview = entry.path
    else delete link.dataset.preview
  }
  for (const image of answer.querySelectorAll<HTMLImageElement>('img[data-asset]')) {
    const [entry] = resolve(image.dataset.asset!, false, path, entries)
    if (entry?.kind !== 'asset') {
      image.removeAttribute('src')
      delete image.dataset.version
      continue
    }
    const version = `${entry.id}:${entry.hash}`
    if (image.dataset.version === version) continue
    image.dataset.version = version
    void assetURL(entry.id).then(
      (url) => {
        if (image.isConnected && image.dataset.version === version) image.src = url
      },
      () => {
        if (image.dataset.version === version) {
          image.removeAttribute('src')
          delete image.dataset.version
        }
      },
    )
  }
}

// Prompt Markdown never uses the answer renderer: neither HTML examples nor
// remote image references should cause any work outside the conversation.
const questionMarkdown = new Marked({
  gfm: true,
  breaks: true,
  renderer: {
    html: ({ raw }) => (raw === '<u>' || raw === '</u>' ? raw : literal(raw)),
    image: ({ raw }) => literal(raw),
  },
})

const passageLink = (id: number) => `#passage-${id}`
const serverLink = (name: string) => `#server-${name}`

/** Makes links of the files, passages and servers a sent prompt refers to, and lists the files. */
export function linkMentions(text: string, passages?: Passage[], index?: ContextFiles) {
  const { ranges: files, servers } = index ? mentions(text, index) : { ranges: [], servers: [] }
  let markdown = text
  const all = [...files, ...servers, ...passageMentions(text, passages)]
  for (const mention of all.sort((a, b) => b.from - a.from)) {
    const { from, to } = mention
    let link: string
    if ('passage' in mention) link = `[${text.slice(from, to)}](${passageLink(mention.passage.id)})`
    else if ('server' in mention) link = `[${text.slice(from, to)}](${serverLink(text.slice(from + 1, to))})`
    else {
      const name = mention.entry.path.split('/').at(-1)!
      link = `[@${name.replace(/[\\[\]*_`~<>&|]/g, '\\$&')}](${pageAddress(mention.entry)})`
    }
    markdown = markdown.slice(0, from) + link + markdown.slice(to)
  }
  return { markdown, files: attachments(files).entries }
}

/**
 * A sent prompt or comment, from the Markdown and files that linkMentions() gives.
 * Null when that Markdown cannot be shown.
 */
export function renderQuestion(
  { markdown, files }: { markdown: string; files: Entry[] },
  {
    path,
    entries,
    passages,
    onPassage,
  }: { path: string; entries: Entry[]; passages?: Passage[]; onPassage: (passage: Passage) => void },
) {
  const content = sanitize(questionMarkdown.parse(markdown, { async: false }), ['a', 'u'], ['href'])
  if (!content) return null
  for (const link of content.querySelectorAll<HTMLAnchorElement>('a[href]')) {
    const href = link.getAttribute('href')!
    const passage = passages?.find((p) => href === passageLink(p.id))
    if (passage) {
      const button = document.createElement('button')
      button.type = 'button'
      button.className = 'ai-passage'
      button.dataset.preview = passage.quote.slice(0, 500)
      button.textContent = link.textContent
      button.onclick = () => onPassage(passage)
      link.replaceWith(button)
      continue
    }
    if (href.startsWith(serverLink('')) && link.textContent === '@' + href.slice(serverLink('').length)) {
      const server = document.createElement('span')
      server.className = 'ai-server'
      server.textContent = link.textContent
      link.replaceWith(server)
      continue
    }
    const file = files.find(
      (f) => href === pageAddress(f) && link.textContent === '@' + f.path.split('/').at(-1),
    )
    if (file) {
      link.className = 'ai-mention'
      link.dataset.preview = file.path
      link.setAttribute('aria-label', file.path)
    }
    if (!/^(https?:\/\/|mailto:|\/n\/)/i.test(href)) {
      const [entry] = resolve(href, false, path, entries)
      if (entry) link.href = fileAddress(entry, href)
      else link.removeAttribute('href')
    }
    // A note or a file opens in the app, as from an answer.
    if (link.getAttribute('href')?.startsWith('/n/')) continue
    link.target = '_blank'
    link.rel = 'noreferrer noopener'
  }
  return content
}
