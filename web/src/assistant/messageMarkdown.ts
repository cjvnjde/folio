import DOMPurify from 'dompurify'
import { Marked } from 'marked'
import type { Entry, Passage } from '../api'
import { highlight } from '../markdown/noteSyntax'
import { findPage } from '../vault/address'
import { resolve } from '../vault/links'
import { attachments, mentions, type ContextFiles } from './context'
import { partKey } from '../markdown/passages'
import { partButton, partMentions, partName } from './parts'

// How the Markdown that the owner sent becomes elements. All of it goes through
// sanitize(). Only what is added after it can be active. See drawAnswer.ts for answers.

const prose =
  'p strong em del mark h1 h2 h3 h4 h5 h6 pre code ul ol li blockquote br hr table thead tbody tr th td'.split(
    ' ',
  )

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

const pageAddress = (entry: Entry) => '/n/' + encodeURIComponent(entry.id)

// Where a link to a file of the vault leads, with the heading it points at.
function fileAddress(entry: Entry, target: string) {
  const heading = target.indexOf('#')
  return pageAddress(entry) + (heading < 0 ? '' : target.slice(heading))
}

/** Points the links of an answer at the files that have those names now. */
export function connectFiles(answer: HTMLElement, path: string, entries: Entry[]) {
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
}

// Prompt Markdown never uses the answer renderer: neither HTML examples nor
// remote image references should cause any work outside the conversation.
const questionMarkdown = new Marked({
  gfm: true,
  breaks: true,
  extensions: [highlight],
  renderer: {
    html: ({ raw }) => (raw === '<u>' || raw === '</u>' ? raw : literal(raw)),
    image: ({ raw }) => literal(raw),
    checkbox: ({ checked }) => `<input type="checkbox" disabled${checked ? ' checked' : ''}>`,
  },
})

const partLink = (part: Passage) => `#${partKey(part)}`
const serverLink = (name: string) => `#server-${name}`

/** Makes links of the files, parts and servers a sent prompt refers to, and lists the files. */
export function linkMentions(text: string, passages?: Passage[], index?: ContextFiles) {
  const { ranges: files, servers } = index ? mentions(text, index) : { ranges: [], servers: [] }
  let markdown = text
  const all = [...files, ...servers, ...partMentions(text, passages)]
  for (const mention of all.sort((a, b) => b.from - a.from)) {
    const { from, to } = mention
    let link: string
    if ('passage' in mention) link = `[${partName(mention.passage)}](${partLink(mention.passage)})`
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
  { path, entries, passages }: { path: string; entries: Entry[]; passages?: Passage[] },
) {
  const content = sanitize(
    questionMarkdown.parse(markdown, { async: false }),
    ['a', 'u', 'input'],
    ['href', 'type', 'disabled', 'checked'],
  )
  if (!content) return null
  for (const box of content.querySelectorAll('input')) {
    box.className = 'folio-task'
    box.setAttribute('aria-label', box.checked ? 'Completed task' : 'Incomplete task')
  }
  for (const link of content.querySelectorAll<HTMLAnchorElement>('a[href]')) {
    const href = link.getAttribute('href')!
    const passage = passages?.find((p) => href === partLink(p))
    if (passage) {
      link.replaceWith(partButton(passage))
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
