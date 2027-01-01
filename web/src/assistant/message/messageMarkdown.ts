import DOMPurify from 'dompurify'
import { Marked } from 'marked'
import type { Entry, Passage } from '../../api'
import { chatAt } from '../../chats/links'
import { emStrong } from '../../markdown/emphasis'
import { highlight } from '../../markdown/noteSyntax'
import { findPage } from '../../vault/address'
import { resolve } from '../../vault/links'
import { skillNotes } from '../../vault/noteFolders'
import { basename } from '../../vault/paths'
import { chatLabel, chatMentions } from './chatLabel'
import { attachments, mentions, skillMentions, type ContextFiles } from './context'
import { partKey } from '../../markdown/passages'
import { labelText, partButton, partMentions, partName } from './parts'

// How the Markdown that the owner sent becomes elements. All of it goes through
// sanitize(). Only what is added after it can be active. See drawAnswer.ts for answers,
// which have the same labels for files and servers.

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

// Answers often link to notes by their path from the root of the vault without a leading slash,
// even when the chat belongs to a folder or a note inside one.
function resolveInChat(target: string, wiki: boolean, path: string, entries: Entry[]) {
  const matches = resolve(target, wiki, path, entries)
  if (matches.length || wiki || !path || /^(?:#|\.{1,2}\/|\/)/.test(target.trim())) return matches
  return resolve(target, false, '', entries)
}

/** Points the links of an answer at the files that have those names now. */
export function connectFiles(answer: HTMLElement, path: string, entries: Entry[]) {
  for (const link of answer.querySelectorAll<HTMLAnchorElement>('a[data-note], a[href^="/n/"]')) {
    if (chatAt(link.getAttribute('href'))) continue
    let entry: Entry | undefined
    if (link.dataset.note) {
      const matches = resolveInChat(link.dataset.note, 'wiki' in link.dataset, path, entries)
      if (matches.length === 1) {
        entry = matches[0]
        link.href = fileAddress(entry, link.dataset.note)
      } else link.removeAttribute('href')
    } else {
      entry = findPage(link.pathname.split('/')[2], entries)
    }
    const shown = entry?.kind === 'note' || link.classList.contains('ai-mention')
    if (entry && shown && !entry.deleted) link.dataset.preview = entry.path
    else delete link.dataset.preview
  }
}

/** The label of a file, for a link to it. */
function markFile(link: HTMLAnchorElement, { path }: Entry) {
  link.className = 'ai-mention'
  link.dataset.preview = path
  link.setAttribute('aria-label', path)
}

/** The label of an MCP server, or of something else that a press doesn't open. */
function serverLabel(text: string) {
  const label = document.createElement('span')
  label.className = 'ai-server'
  label.textContent = text
  return label
}

/** The label of a folder. It has no page to open. */
function folderLabel({ path }: Entry) {
  const label = serverLabel('@' + basename(path))
  label.dataset.preview = path
  return label
}

/** Makes labels of the files, folders and servers that an answer names, as in what the owner sent. */
export function labelNames(content: Node, named: ContextFiles) {
  labelText(content, (text) => {
    const { ranges, servers } = mentions(text, named, true)
    const files = ranges.map(({ from, to, entry }) => ({
      from,
      to,
      label() {
        if (entry.kind === 'folder') return folderLabel(entry)
        const link = document.createElement('a')
        link.href = pageAddress(entry)
        link.textContent = '@' + basename(entry.path)
        markFile(link, entry)
        return link
      },
    }))
    const others = servers.map(({ from, to }) => ({
      from,
      to,
      label: () => serverLabel(text.slice(from, to)),
    }))
    return [...files, ...others].sort((a, b) => a.from - b.from)
  })
}

// Prompt Markdown never uses the answer renderer: neither HTML examples nor
// remote image references should cause any work outside the conversation.
const questionMarkdown = new Marked({
  gfm: true,
  breaks: true,
  extensions: [highlight],
  tokenizer: { emStrong },
  renderer: {
    html: ({ raw }) => (raw === '<u>' || raw === '</u>' ? raw : literal(raw)),
    image: ({ raw }) => literal(raw),
    checkbox: ({ checked }) => `<input type="checkbox" disabled${checked ? ' checked' : ''}>`,
  },
})

const partLink = (part: Passage) => `#${partKey(part)}`
const serverLink = (name: string) => `#server-${name}`
const folderLink = ({ id }: Entry) => `#folder-${encodeURIComponent(id)}`

const inMarkdown = (name: string) => name.replace(/[\\[\]*_`~<>&|]/g, '\\$&')

/** Makes links of the files, folders, parts, chats, servers and skills a sent prompt refers to, and lists the files. */
export function linkMentions(text: string, passages?: Passage[], index?: ContextFiles) {
  const { ranges: files, servers } = index ? mentions(text, index) : { ranges: [], servers: [] }
  const skills = index ? skillMentions(text, index) : []
  let markdown = text
  const all = [...files, ...servers, ...skills, ...chatMentions(text), ...partMentions(text, passages)]
  for (const mention of all.sort((a, b) => b.from - a.from)) {
    const { from, to } = mention
    let link: string
    if ('passage' in mention) link = `[${partName(mention.passage)}](${partLink(mention.passage)})`
    else if ('address' in mention) link = `[@${inMarkdown(mention.title)}](${mention.address})`
    else if ('server' in mention) link = `[${text.slice(from, to)}](${serverLink(text.slice(from + 1, to))})`
    else if ('skill' in mention)
      link = `[/${inMarkdown(mention.skill.name)}](${pageAddress(mention.skill.entry)})`
    else {
      const name = mention.entry.path.split('/').at(-1)!
      const address = mention.entry.kind === 'folder' ? folderLink : pageAddress
      link = `[@${inMarkdown(name)}](${address(mention.entry)})`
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
      link.replaceWith(serverLabel(link.textContent))
      continue
    }
    const folder = files.find((one) => one.kind === 'folder' && href === folderLink(one))
    if (folder && link.textContent === '@' + basename(folder.path)) {
      link.replaceWith(folderLabel(folder))
      continue
    }
    if (chatAt(href)) {
      const { textContent: name } = link
      if (name.startsWith('@')) link.replaceWith(chatLabel({ title: name.slice(1), address: href }))
      continue
    }
    const file = files.find(
      (f) => href === pageAddress(f) && link.textContent === '@' + f.path.split('/').at(-1),
    )
    if (file) markFile(link, file)
    else if (href.startsWith('/n/') && link.textContent?.startsWith('/')) {
      const entry = findPage(href.slice(3), entries)
      if (entry && !entry.deleted && skillNotes.has(entry.path)) markFile(link, entry)
    }
    if (!/^(https?:\/\/|mailto:|\/n\/)/i.test(href)) {
      const [entry] = resolveInChat(href, false, path, entries)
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
