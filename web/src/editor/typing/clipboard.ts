import type { ChangeDesc, EditorState } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import TurndownService from 'turndown'
import { enclosing, isRaw } from '../../markdown/nodes'
import {
  HIGHLIGHT_COLORS,
  TEXT_COLORS,
  highlightColorId,
  safeStyleColor,
  textColorId,
} from '../../markdown/textColors'
import { shortcutLetter } from '../../ui/shortcuts'
import { imagePath } from '../../vault/fileTypes'
import { pasteAddress } from '../marks/linkEditor'
import { imageTarget } from '../media/imageReference'
import { primePicture } from '../media/picture'
import { readGoogleDocs } from './googleDocs'
import { placeMedia } from './input'
import { editLeft } from '../text/leftNote'
import { treeTo } from '../text/syntax'
import { serializeTable, setCell } from '../tables/tableModel'
import type { Span } from '../text/textChanges'
import type { EditorProps } from '../types'

const markdown = new TurndownService({
  headingStyle: 'atx',
  codeBlockStyle: 'fenced',
  bulletListMarker: '-',
  emDelimiter: '*',
})
markdown.addRule('strike', { filter: ['del', 's'], replacement: (content) => `~~${content}~~` })
markdown.addRule('underline', { filter: 'u', replacement: (content) => `<u>${content}</u>` })
markdown.addRule('highlight', {
  filter: 'mark',
  replacement(content, node) {
    const color = (node as Element).getAttribute('data-folio-hl')
    return color ? `<mark style="background:${color}">${content}</mark>` : `==${content}==`
  },
})
markdown.addRule('textColor', {
  filter: (node) => node.nodeName === 'SPAN' && node.hasAttribute('data-folio-color'),
  replacement(content, node) {
    if (!content) return ''
    const color = (node as Element).getAttribute('data-folio-color')
    return `<span style="color:${color}">${content}</span>`
  },
})
markdown.addRule('aligned', {
  filter: (node) => node.nodeName === 'DIV' && node.hasAttribute('data-folio-align'),
  replacement(content, node) {
    const body = content.trim()
    if (!body) return ''
    const align = (node as Element).getAttribute('data-folio-align')
    return `\n\n<div align="${align}">\n\n${body}\n\n</div>\n\n`
  },
})
// HTML in a line is shown as it is, so there is no Markdown in it, not even a backslash.
markdown.addRule('raised', {
  filter: (node) => !!node.closest('sup,sub'),
  replacement(content, { nodeName }) {
    if (!/^SU[BP]$/.test(nodeName)) return content
    const tag = nodeName.toLowerCase()
    const text = content.replace(/\\(.)/g, (_, char: string) =>
      /[-+.#>]/.test(char) ? char : `&#${char.charCodeAt(0)};`,
    )
    return `<${tag}>${text}</${tag}>`
  },
})
// Turndown's own rule puts four columns before the text.
markdown.addRule('item', {
  filter: 'li',
  replacement(content, node) {
    const list = node.parentElement
    const number = list instanceof HTMLOListElement && list.start + Array.from(list.children).indexOf(node)
    const mark = number === false ? '- ' : `${number}. `
    const box = node.querySelector('input[type="checkbox"]')
    const task = box?.closest('li') !== node ? '' : box.hasAttribute('checked') ? '[x] ' : '[ ] '
    const text = content.trim().replace(/\n(?=.)/g, '\n' + ' '.repeat(mark.length))
    return mark + task + text + (content.endsWith('\n') ? '\n' : '') + (node.nextSibling ? '\n' : '')
  },
})
// What each cell of a table became, until its table is written.
const cellText = new WeakMap<Node, string>()
markdown.addRule('cell', {
  filter: ['th', 'td'],
  replacement(content, cell) {
    cellText.set(cell, content)
    return `\n\n${content}\n\n`
  },
})
// Markdown has no table without a header, so the first row is one.
markdown.addRule('table', {
  filter: 'table',
  replacement(content, node) {
    const table = node as HTMLTableElement
    // A cell stays in its column when one before it or above it covers several.
    const rows = Array.from(table.rows, (): string[] => [])
    const aligns: string[][] = []
    let width = 0
    for (const [line, row] of Array.from(table.rows).entries())
      for (const cell of row.cells) {
        let column = 0
        while (rows[line][column] !== undefined) column++
        width = Math.max(width, column + 1)
        for (const covered of rows.slice(line, line + (cell.rowSpan || rows.length)))
          for (let i = 0; i < cell.colSpan; i++) covered[column + i] ??= ''
        const text = (cellText.get(cell) ?? '').trim().replace(/\s*\n\s*/g, '\n')
        setCell(rows[line], column, text)
        if (text) (aligns[column] ??= []).push(cell.getAttribute('align') ?? '')
      }
    // One cell is text that was copied out of a table. A table in a table is the layout of a page.
    if (rows.length * width < 2 || table.querySelector('table')) return content
    const columns = [...Array(width).keys()]
    const rules = columns.map((column) => {
      const [align, ...others] = new Set(aligns[column])
      return (!others.length && { right: '---:', center: ':---:' }[align]) || '---'
    })
    const cells = rows.map((row) => columns.map((column) => row[column] ?? ''))
    return `\n\n${serializeTable({ rows: cells, rules, indent: '' })}\n\n`
  },
})

const escapeText = markdown.escape.bind(markdown)
// A backslash in an address would be a part of it. The rest is what only Folio or HTML takes
// for more than text.
markdown.escape = (text) =>
  text
    .split(/((?:https?:\/\/|www\.)[^\s<>]+)/)
    .map((part, i) =>
      i % 2
        ? part
        : escapeText(part).replace(/<(?=[a-z/!?])|&(?=#?\w+;)|~(?=~)|=(?==)|%(?=%)|\{(?=\{)/gi, '\\$&'),
    )
    .join('')

// How much HTML becomes Markdown, which takes about a second for this much. Google Docs
// writes 25 times as much HTML as there is text.
export const longestHtml = 5_000_000

const blocks =
  'address,article,aside,blockquote,dd,div,dl,dt,figcaption,figure,footer,h1,h2,h3,h4,h5,h6,header,li,ol,p,pre,section,table,td,th,ul'

/** A link around a whole card goes around its first line, because in Markdown a link is in a line. */
function linkFirstLine(link: Element) {
  const lines = [...link.querySelectorAll(blocks)].filter((el) => !el.querySelector(blocks))
  if (!lines.length) return
  const line = lines.find((el) => el.textContent?.trim()) ?? lines[0]
  const inner = link.cloneNode() as Element
  inner.append(...line.childNodes)
  line.append(inner)
  link.replaceWith(...link.childNodes)
}

/** Some programs put a nested list beside the item that it belongs to, and not into it. */
function nestList(list: Element) {
  const around = list.parentElement
  if (!around?.matches('ul,ol')) return
  const item = list.previousElementSibling
  if (item) item.append(list)
  // What was copied starts in the nested list.
  else if (around.tagName === list.tagName) list.replaceWith(...list.childNodes)
  else around.before(list)
  if (!around.childElementCount) around.remove()
}

/** The character right before or after an element in its line, or nothing. */
function charBeside(el: Element, side: 'before' | 'after') {
  const ends = `${blocks},br`
  for (
    let node: Element | null = el;
    node && (node === el || !node.matches(ends));
    node = node.parentElement
  ) {
    let next: Node | null = node
    while ((next = side === 'after' ? next.nextSibling : next.previousSibling)) {
      if (next instanceof Element && next.matches(ends)) return ''
      const text = next.textContent ?? ''
      if (text) return Array.from(text).at(side === 'after' ? 0 : -1)!
    }
  }
  return ''
}

/** Changes styles that Markdown could not read, as in "**a****b**" and "**Note:**text". */
function readableStyles(root: DocumentFragment) {
  // Neighbors with the same style become one.
  for (const style of ['b,strong', 'i,em', 'del,s', 'mark'])
    for (const el of root.querySelectorAll(style))
      while (
        el.nextSibling instanceof Element &&
        el.nextSibling.matches(style) &&
        (el.tagName !== 'MARK' ||
          el.getAttribute('data-folio-hl') === el.nextSibling.getAttribute('data-folio-hl'))
      ) {
        el.append(...el.nextSibling.childNodes)
        el.nextSibling.remove()
      }
  // Punctuation at an edge goes outside when a word touches it.
  for (const el of root.querySelectorAll('b,strong,i,em,del,s'))
    for (const side of ['before', 'after'] as const) {
      if (!/[\p{L}\p{N}]/u.test(charBeside(el, side))) continue
      let node: Node | null = el
      while (node instanceof Element && !node.matches('a,code'))
        node = side === 'after' ? node.lastChild : node.firstChild
      if (!(node instanceof Text)) continue
      const [marks] = (side === 'after' ? /[\p{P}\p{S}]*$/u : /^[\p{P}\p{S}]*/u).exec(node.data)!
      node.deleteData(side === 'after' ? node.length - marks.length : 0, marks.length)
      el[side](marks)
    }
}

/** Google leads links in documents and mails over an address of its own. */
function directAddress(address: string) {
  if (!/^https?:\/\/(?:www\.)?google\.[a-z.]+\/url\?/i.test(address)) return address
  const { searchParams } = new URL(address)
  const target = searchParams.get('q') ?? searchParams.get('url')
  return target && /^(?:https?|mailto):/i.test(target) ? target : address
}

/** Wraps aligned blocks (and consecutive siblings with the same alignment) for Turndown. */
function wrapAligned(root: DocumentFragment) {
  const skip = 'td,th,li,blockquote,pre'
  const alignOf = (node: Node) => {
    if (!(node instanceof Element) || !/^(?:DIV|P|H[1-6])$/.test(node.tagName)) return ''
    const value = node.getAttribute('align')?.trim().toLowerCase() ?? ''
    return value === 'center' || value === 'right' ? value : ''
  }
  const elements = [...root.querySelectorAll('[align]')].filter(
    (el) => alignOf(el) && !el.closest(skip) && !el.parentElement?.closest('[data-folio-align],[align]'),
  )
  for (const el of elements) {
    const align = alignOf(el)
    if (!align || !el.parentNode) continue
    const group: Element[] = [el]
    for (let next = el.nextSibling; next;) {
      if (next.nodeType === Node.TEXT_NODE && !next.textContent?.trim()) {
        next = next.nextSibling
        continue
      }
      if (alignOf(next) === align) {
        group.push(next as Element)
        next = next.nextSibling
        continue
      }
      break
    }
    const wrapper = el.ownerDocument.createElement('div')
    wrapper.setAttribute('data-folio-align', align)
    el.before(wrapper)
    for (const member of group) {
      member.removeAttribute('align')
      wrapper.append(member)
    }
  }
}

const folioInkHex = new Map<string, string>(
  TEXT_COLORS.filter((s) => s.hex).map((s) => [`folio-ink-${s.id}`, s.hex]),
)
const folioHlHex = new Map<string, string>(
  HIGHLIGHT_COLORS.filter((s) => s.hex.startsWith('#')).map((s) => [`folio-hl-${s.id}`, s.hex]),
)

function markInlineColors(root: DocumentFragment) {
  for (const el of root.querySelectorAll('mark')) {
    const fromClass = [...el.classList].map((cls) => folioHlHex.get(cls)).find(Boolean)
    const fromStyle = safeStyleColor(el.getAttribute('style'), 'background')
    const color = fromClass ?? (fromStyle && highlightColorId(fromStyle) !== 'yellow' ? fromStyle : null)
    if (color) el.setAttribute('data-folio-hl', color)
  }
  for (const el of root.querySelectorAll('span')) {
    const fromClass = [...el.classList].map((cls) => folioInkHex.get(cls)).find(Boolean)
    const fromStyle = safeStyleColor(el.getAttribute('style'), 'color')
    const color = fromClass ?? (fromStyle && textColorId(fromStyle) ? fromStyle : null)
    if (color) el.setAttribute('data-folio-color', color)
  }
}

export function asMarkdown(html: string) {
  // Use an inert template, never a live DOM or a detached document that can
  // start remote requests. Turndown only sees cleaned, inert elements.
  const template = document.createElement('template')
  template.innerHTML = html
  const root = template.content
  if (root.querySelector('.cm-content,.cm-line')) return ''
  root
    .querySelectorAll('head,style,script,iframe,form,object,embed,svg,link,meta,template')
    .forEach((el) => el.remove())
  // A code editor copies its lines in one box that keeps their spaces. As Markdown they
  // would lose the indentation and get a backslash before every "_" and "*".
  const [box] = root.children
  if (root.children.length === 1 && box instanceof HTMLElement && box.style.whiteSpace === 'pre') return ''
  // A heading is one line in Markdown.
  root.querySelectorAll('h1 br,h2 br,h3 br,h4 br,h5 br,h6 br').forEach((el) => el.replaceWith(' '))
  readGoogleDocs(root)
  markInlineColors(root)
  // Google Docs puts everything it copies in a <b> that isn't bold.
  for (const el of root.querySelectorAll<HTMLElement>('b,strong'))
    if (/^(?:normal|400)$/.test(el.style.fontWeight)) el.replaceWith(...el.childNodes)
  readableStyles(root)
  for (const el of root.querySelectorAll('sup,sub'))
    if (el.querySelector('a,img')) el.replaceWith(...el.childNodes)
  root.querySelectorAll('ul,ol').forEach(nestList)
  for (const el of root.querySelectorAll('*')) {
    for (const attr of [...el.attributes]) {
      const key = attr.name
      if (key === 'alt' || key === 'title') continue
      // The language of code, and the first number of a list.
      if ((key === 'class' && el.tagName === 'CODE') || (key === 'start' && el.tagName === 'OL')) continue
      if ((key === 'type' || key === 'checked') && el.tagName === 'INPUT') continue
      if (/^(?:align|colspan|rowspan)$/.test(key) && /^T[DH]$/.test(el.tagName)) continue
      if (key === 'data-folio-hl' && el.tagName === 'MARK') continue
      if (key === 'data-folio-color' && el.tagName === 'SPAN') continue
      if (
        key === 'align' &&
        /^(?:DIV|P|H[1-6])$/.test(el.tagName) &&
        /^(?:center|right)$/i.test(attr.value.trim())
      )
        continue
      if (
        (key === 'href' || key === 'src') &&
        !/^(?!(?:https?|mailto):)[a-z][\w+.\-]*:|^\/\/|[\u0000-\u001f]/i.test(attr.value.trim())
      )
        continue
      el.removeAttribute(key)
    }
    if (el.tagName === 'IMG' && !el.hasAttribute('src')) el.replaceWith(el.getAttribute('alt') ?? '')
  }
  for (const link of root.querySelectorAll('a[href]')) {
    link.setAttribute('href', directAddress(link.getAttribute('href')!))
    linkFirstLine(link)
  }
  wrapAligned(root)
  return markdown.turndown(root)
}

/** Whether a copied page says nothing: it is only the picture that came with it. */
function wordless(html: string) {
  const template = document.createElement('template')
  template.innerHTML = html
  template.content.querySelectorAll('head,title,style,script,template').forEach((el) => el.remove())
  return !template.content.textContent?.trim()
}

/**
 * The files that a paste is about. A spreadsheet or a text program copies a picture of what is
 * selected along with its text. Then the text is what was meant.
 */
export function pastedFiles(data: DataTransfer) {
  if (!data.files.length) return []
  const html = data.getData('text/html')
  return !html || wordless(html) ? Array.from(data.files) : []
}

/** Whether text at a position is taken as written, as in code, a formula or the properties. */
export function takenAsWritten(state: EditorState, pos: number) {
  const tree = treeTo(state, pos)
  return ([-1, 1] as const).every((side) => enclosing(tree.resolveInner(pos, side), isRaw))
}

// Loads new pictures, so that they show as soon as the note has them.
async function loadPictures(markdown: string, { doc, entries, assetURL }: EditorProps) {
  const pictures = markdown.split(/(?<=\)) (?=!\[)/).map(async (source) => {
    const entry = imageTarget(source, doc.path, entries, imagePath)?.entry
    if (entry) await primePicture(await assetURL(entry.id))
  })
  // The page shows what is wrong with one.
  await Promise.allSettled(pictures)
}

export function clipboard(props: () => EditorProps) {
  const uploads = new Set<Span>()
  /** Uploads files into a part of the note, or lets `arrive` put them there. */
  async function upload(
    view: EditorView,
    files: File[],
    { from, to }: Span,
    arrive?: (markdown: string, span: Span) => void,
  ) {
    const span = { from, to }
    uploads.add(span)
    try {
      const insert = await props().onFiles(files)
      if (!insert) return
      if (arrive && view.dom.isConnected) await loadPictures(insert, props())
      if (!view.dom.isConnected) {
        // The span can be a picture that they go beside.
        const { changes } = placeMedia(view.state, arrive ? span.to : span.from, span.to, insert)
        return await editLeft(view, files.map(({ name }) => name).join(', '), changes)
      }
      if (arrive) return arrive(insert, span)
      const follow = view.hasFocus && view.state.selection.main.head === span.to
      const placed = placeMedia(view.state, span.from, span.to, insert)
      view.dispatch({
        changes: placed.changes,
        userEvent: 'input.upload',
        selection: follow ? { anchor: placed.anchor } : undefined,
        scrollIntoView: follow,
      })
    } catch (error) {
      props().onError(error instanceof Error ? error.message : 'Could not upload files')
    } finally {
      uploads.delete(span)
    }
  }
  function remap(changes: ChangeDesc) {
    for (const span of uploads) {
      const changed = changes.touchesRange(span.from, span.to)
      span.to = changes.mapPos(span.to, 1)
      span.from = changed ? span.to : changes.mapPos(span.from, -1)
    }
  }
  let plainPaste = false
  const extension = [
    EditorView.updateListener.of((update) => {
      if (update.docChanged && uploads.size) remap(update.changes)
    }),
    EditorView.domEventHandlers({
      keydown(event) {
        plainPaste = event.shiftKey && (event.ctrlKey || event.metaKey) && shortcutLetter(event) === 'v'
      },
      keyup() {
        plainPaste = false
      },
      paste(event, view) {
        const data = event.clipboardData
        if (!data) return false
        const { main } = view.state.selection
        const files = pastedFiles(data)
        if (files.length) {
          void upload(view, files, main)
          return true
        }
        if (plainPaste) return false
        const relinked = pasteAddress(view.state, data.getData('text/plain').trim())
        if (relinked) {
          view.dispatch(relinked)
          return true
        }
        // Markdown made of a web page would show its marks and backslashes in code.
        if (takenAsWritten(view.state, main.from)) return false
        let insert = data.getData('text/markdown')
        if (!insert) {
          const html = data.getData('text/html')
          if (!html || html.length > longestHtml) return false
          insert = asMarkdown(html)
        }
        if (!insert) return false
        view.dispatch({
          ...view.state.replaceSelection(insert),
          userEvent: 'input.paste',
          scrollIntoView: true,
        })
        return true
      },
    }),
  ]
  return { extension, upload }
}
