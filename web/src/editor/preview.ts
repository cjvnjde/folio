import { syntaxTree } from '@codemirror/language'
import {
  countColumn,
  EditorSelection,
  StateEffect,
  StateField,
  type EditorState,
  type Range,
  type Text,
} from '@codemirror/state'
import { Decoration, EditorView, keymap, ViewPlugin, WidgetType } from '@codemirror/view'
import { IterMode, type SyntaxNode, type Tree } from '@lezer/common'
import type { EditorProps, LayoutEdit } from './types'
import { blankAt } from '../markdown/blank'
import { inLink } from '../markdown/noteTags'
import { properties } from '../markdown/properties'
import { keys } from '../ui/shortcuts'
import { isTemplate } from '../vault/templates'
import { BlankWidget } from './blanks'
import { buffer, passage } from './buffer'
import { blockTools } from './blockTools'
import { calloutMark, calloutStyle } from './callouts'
import { missing, resolve } from '../vault/links'
import { galleryAt, stepPicture, type Picture } from './gallery'
import { commitLayout, dimensions, layouts, sizesFor } from './layout'
import { namedTable, tableInput } from './liveData'
import { parseTable } from './tableModel'
import { markdownSupport } from '../markdown/grammar'
import { isLocalTarget, openHint } from './noteHover'
import { CodeHeader } from './CodeHeader'
import { fenceAt, type Fence, type Hidden } from './edges'
import { drawnHeader, formatting, type InlineSpan, type Link } from './presentation'
import { foldMotion } from './foldMotion'
import {
  collapsed,
  folding,
  FRAME_ROOM,
  parsed,
  SectionEnd,
  sectionTags,
  SectionToggle,
  shownSections,
} from './folds'
import { Hint } from './hints'
import { equationSource } from './equation'
import { redraw, revealBlock } from './reveal'
import { PreviewSizes } from './resize'
import { stillSize, type Still } from './video'
import { CalloutIcon, Checkbox, marginClicks, OpenLink, Rendered, SymbolWidget } from './widgets'
import { PropertyTable } from './PropertyTable'

// Selection-only transactions keep the same immutable CodeMirror text.
const headers = new WeakMap<EditorState['doc'], ReturnType<typeof properties>>()
// Live Preview draws list indentation in fixed Markdown columns, so nested
// items, continuation lines and media line up with their item's text.
const COLUMN = 0.75
const BULLETS = ['•', '◦', '▪']
// Characters that the title of a collapsible block spells out, being HTML.
const CHARACTERS: Record<string, string> = { lt: '<', gt: '>', amp: '&', quot: '"', '#39': "'" }

// The column where a list item's own content starts, as CommonMark counts it.
export function itemColumn(doc: Text, item: SyntaxNode) {
  const line = doc.lineAt(item.from)
  const offset = item.from - line.from
  const mark = /^[ \t]*(?:[-+*]|\d{1,9}[.)])/.exec(line.text.slice(offset))
  if (!mark) return 0
  const end = offset + mark[0].length
  const space = /^[ \t]*/.exec(line.text.slice(end))![0].length
  const markEnd = countColumn(line.text, 4, end)
  const gap = countColumn(line.text, 4, end + space) - markEnd
  return markEnd + (gap < 1 || gap > 4 || end + space === line.length ? 1 : gap)
}

function innerItem(node: SyntaxNode | null) {
  for (; node; node = node.parent) {
    if (node.name === 'ListItem') return node
    if (
      /^(?:Blockquote|FencedCode|CodeBlock|HTMLBlock|Table|FrameBlock|FrameCode|DisplayMath)$/.test(node.name)
    )
      return null
  }
  return null
}

// The content column of the list item that holds pos, or 0 outside lists.
export function listColumn(tree: Tree, doc: Text, pos: number) {
  const item = innerItem(tree.resolve(pos, 1))
  if (!item) return 0
  const line = doc.lineAt(item.from)
  return /^[ \t]*$/.test(doc.sliceString(line.from, item.from)) ? itemColumn(doc, item) : 0
}

export const composing = StateEffect.define<boolean>()
const focus = StateEffect.define<boolean>()
const viewport = StateEffect.define<{ from: number; to: number }>()
interface Region {
  from: number
  to: number
  focused: boolean
  ime: boolean
  revealed: { from: number; to: number } | null
}

function decorate(
  state: EditorState,
  region: Region,
  props: EditorProps,
  open: EditorProps['onLink'],
  sizes: PreviewSizes,
  // Whether to leave out what is collapsed.
  folded = true,
  tree = parsed(state),
) {
  const { doc, selection } = state,
    live = !props.source,
    formatted = live && !props.revealMarkup
  const ranges: Range<Decoration>[] = [],
    hidden: Range<Decoration>[] = [],
    escapes: Range<Decoration>[] = [],
    links: Link[] = []
  let revealed = region.revealed
  const blocks = new Set<number>()
  const folds = folded ? collapsed(state) : [],
    tags = sectionTags(state)
  // Whether a position is in collapsed text. Ask in document order.
  function skipper() {
    let i = 0
    return (pos: number) => {
      while (i < folds.length && folds[i].to < pos) i++
      return i < folds.length && folds[i].from <= pos ? folds[i] : null
    }
  }
  const skip = skipper()
  let edge = false
  let header = 0
  let covered = -1,
    references: Map<string, string> | undefined
  const focused = (from: number, to: number) =>
    selection.ranges.some((range) =>
      range.empty
        ? region.focused && range.head >= from && range.head <= to
        : range.from < to && range.to > from,
    )
  const active = (from: number, to: number) => !live || (!formatted && focused(from, to))
  const text = (node: SyntaxNode) => doc.sliceString(node.from, node.to)
  // How far the frames of collapsible blocks move each line in.
  const insets = new Map<number, number>()
  if (live && folded)
    for (const { section, open } of shownSections(state)) {
      const { from, to, line, head, details } = section
      if (!details) continue
      if (from > region.to) break
      if (to < region.from) continue
      const raw = !formatted && focused(from, to)
      // The tags inside another block aren't lines on the page.
      if (!raw)
        for (const pos of insets.keys())
          if ((pos >= from && pos < line) || (open && pos >= details.tail && pos <= to)) insets.delete(pos)
      const end = Math.min(region.to, raw ? to : open ? details.tail - 1 : head)
      for (let pos = Math.max(region.from, raw ? from : line); pos <= end; pos = doc.lineAt(pos).to + 1)
        insets.set(doc.lineAt(pos).from, (details.depth + 1) * FRAME_ROOM)
    }
  function replace(
    from: number,
    to: number,
    widget?: WidgetType,
    block = false,
    guard?: InlineSpan | 'prefix',
    // Set on what edges.ts keeps the caret and ordinary keys out of.
    hides?: { part: Hidden['part']; fence?: Fence },
  ) {
    if (from >= to) return
    const range = Decoration.replace({ widget, block, guard, ...hides }).range(from, to)
    ranges.push(range)
    if (formatted) hidden.push(range)
  }
  function pair(from: number, start: number, end: number, to: number) {
    const span = { from, start, end, to }
    replace(from, start, undefined, false, span)
    replace(end, to, undefined, false, span)
  }
  function prefix(from: number, to: number, widget?: WidgetType) {
    if (formatted && /[ \t]/.test(doc.sliceString(to, to + 1))) ++to
    replace(from, to, widget, false, 'prefix')
  }
  function mark(from: number, to: number, name: string, attributes?: Record<string, string>) {
    if (from < to) ranges.push(Decoration.mark({ class: `folio-${name}`, attributes }).range(from, to))
  }
  function lines(from: number, to: number, name: string) {
    const start = doc.lineAt(Math.max(region.from, from)).number,
      end = doc.lineAt(Math.min(region.to, to)).number
    const style = Decoration.line({ class: `folio-${name}` })
    for (let i = start; i <= end; ++i) ranges.push(style.range(doc.line(i).from))
  }
  function render(
    from: number,
    to: number,
    kind: Rendered['kind'],
    source: string,
    target?: string,
    pictures: Picture[] = [],
  ) {
    const explicit = revealed !== null && revealed.from >= from && revealed.from <= to
    if (explicit) revealed = { from, to }
    const { main } = selection
    // Media alone on an indented or lazy list line is a block of that item.
    const line = doc.lineAt(from)
    const media = kind === 'embed' || kind === 'gallery' || kind === 'html'
    const lead =
      media && line.to === to && from > line.from && /^[ \t]+$/.test(doc.sliceString(line.from, from))
        ? from - line.from
        : 0
    const indent = media && (lead || line.from === from) ? listColumn(tree, doc, from) : 0
    const selected =
      !main.empty &&
      (((kind === 'embed' || kind === 'mermaid' || kind === 'math') &&
        main.from === from &&
        main.to === to) ||
        (kind === 'table' && main.from >= from && main.to <= to) ||
        (kind === 'gallery' && pictures.some((one) => main.from === one.from && main.to === one.to)) ||
        (kind === 'html' &&
          main.from >= from &&
          main.to <= to &&
          /^<img\b/i.test(doc.sliceString(main.from, main.from + 5))))
    const editing = explicit || (!selected && active(from, to))
    const block = kind !== 'inlineMath' && (line.from === from || lead > 0) && doc.lineAt(to).to === to
    // The native caret can't sit beside a block widget. Draw it on the media.
    const caret =
      block && !editing && region.focused && main.empty && selection.ranges.length === 1
        ? main.head === from - lead
          ? 'start'
          : main.head === to
            ? 'end'
            : null
        : null
    if (caret) edge = true
    const widget = new Rendered(
      kind,
      source,
      block,
      props,
      sizes,
      from,
      to - from,
      editing,
      selected ? main.from - from : null,
      target,
      editing ? 0 : lead,
      block ? indent : 0,
      caret,
      block ? insets.get(line.from) : 0,
      pictures.map((one) => ({ ...one, from: one.from - from, to: one.to - from })),
    )
    // Keep the same preview alongside the actual editable Markdown, after
    // any inline controls (such as the Open link button).
    if (editing) ranges.push(Decoration.widget({ widget, block, side: 2 }).range(to))
    else {
      replace(from - lead, to, widget, block, undefined, block ? { part: 'block' } : undefined)
      if (block) blocks.add(line.from)
    }
    covered = to
    return editing
  }
  function link(from: number, to: number, labelFrom: number, labelTo: number, target: string, wiki: boolean) {
    if (!target) return
    const editing = active(from, to)
    links.push({ from, to, start: labelFrom, end: labelTo, target, wiki })
    const lost = isLocalTarget(target) && missing(target, wiki, props.doc.path, props.entries)
    // A native title would cover the note preview, which includes the shortcut.
    mark(from, to, lost ? 'link is-missing' : 'link', {
      'data-folio-link': target,
      'data-wiki': String(wiki),
      [isLocalTarget(target) ? 'aria-description' : 'title']: `${openHint} ${target}`,
    })
    if (editing) {
      if (live && selection.main.empty)
        ranges.push(Decoration.widget({ widget: new OpenLink(target, wiki, open), side: 1 }).range(to))
    } else if (labelFrom < labelTo) {
      pair(from, labelFrom, labelTo, to)
    }
  }
  function embed(from: number, to: number, source: string, target: string, wiki: boolean) {
    const pictures = live && galleryAt(tree, doc, from)
    if (pictures) {
      const end = pictures.at(-1)!.to
      if (render(from, end, 'gallery', doc.sliceString(from, end), undefined, pictures))
        for (const one of pictures) link(one.from, one.to, one.from, one.to, one.target, one.wiki)
      return
    }
    if (!live || render(from, to, 'embed', source, target)) link(from, to, from, to, target, wiki)
  }
  function reference(label: string) {
    if (!references) {
      references = new Map()
      tree.iterate({
        mode: IterMode.IgnoreMounts,
        enter(ref) {
          if (ref.name === 'LinkReference') {
            const key = ref.node.getChild('LinkLabel'),
              url = ref.node.getChild('URL')
            if (key && url) {
              const name = text(key).slice(1, -1).trim().replace(/\s+/g, ' ').toLowerCase()
              if (!references!.has(name)) references!.set(name, text(url))
            }
          }
          return (
            ref.type.is('Block') || /^(Document|Blockquote|BulletList|OrderedList|ListItem)$/.test(ref.name)
          )
        },
      })
    }
    return references.get(label.trim().replace(/\s+/g, ' ').toLowerCase())
  }
  // An equation being typed keeps its preview while it isn't valid Markdown.
  const equation = live && revealed && equationSource(doc, revealed) !== null ? revealed : null
  if (equation) {
    const { from, to } = equation
    // The color that the syntax highlighter gives a valid one.
    ranges.push(Decoration.mark({ class: 'tok-string2' }).range(from, to))
    render(from, to, 'inlineMath', equationSource(doc, equation)!.trim())
    covered = -1
  }
  tree.iterate({
    from: region.from,
    to: region.to,
    mode: IterMode.IgnoreMounts,
    enter(ref) {
      const { from, to, name } = ref
      if (equation && from >= equation.from && to <= equation.to) return false
      if (from < covered || from >= to || skip(from)) return false
      const node = ref.node
      if (/^(?:ATX|Setext)Heading/.test(name)) {
        if (!live) return
        // A bare "#" is still being typed, or is just a hash. Keep it plain
        // text until a space makes it a heading the writer can see.
        const marker = node.firstChild
        if (
          name.startsWith('ATX') &&
          marker?.name === 'HeaderMark' &&
          marker.from === from &&
          !doc.sliceString(marker.to, doc.lineAt(from).to)
        ) {
          mark(from, to, 'plain')
          return
        }
        lines(from, to, `heading folio-h${name.at(-1)}`)
        if (!active(from, to))
          for (const delimiter of node.getChildren('HeaderMark')) {
            let end = delimiter.to
            if (delimiter.from === from && /[ \t]/.test(doc.sliceString(end, end + 1))) ++end
            replace(delimiter.from, end, undefined, false, delimiter.from === from ? 'prefix' : undefined)
          }
        return
      }
      switch (name) {
        case 'Frontmatter':
          if (live) {
            const raw = doc.sliceString(from, to)
            if (!active(from, to) && raw.length <= 65536) {
              const data = headers.get(doc) ?? properties(raw)
              headers.set(doc, data)
              if (!data.error) {
                replace(from, to, new PropertyTable(raw, data), true, undefined, { part: 'block' })
                if (formatted) header = to
                return false
              }
            }
            lines(from, to, 'frontmatter')
          }
          return false
        case 'CodeBlock':
          if (live) lines(from, to, 'code-line')
          return false
        case 'FencedCode': {
          if (!live) return false
          const head = doc.lineAt(from),
            close = node.getChildren('CodeMark')[1]
          const info = node.getChild('CodeInfo')
          const description = info ? text(info).trim() : ''
          const language = description.split(/\s/, 1)[0]
          const tail = close && doc.lineAt(close.from)
          const html =
            node.parent?.name === 'Document' &&
            /^html-embed(?:[ \t]+table=(previous|[1-9]\d{0,5}))?$/i.exec(description)
          const diagram = /^mermaid$/i.test(language) && head.from === from
          const dynamic =
            description === 'folio-view' && head.from === from && node.parent?.name === 'Document'
          if (tail && (html || diagram || dynamic)) {
            const source = doc.sliceString(head.to + 1, Math.max(head.to + 1, tail.from - 1))
            const input = html ? tableInput(tree, from, html[1]) : undefined
            if (!render(head.from, to, dynamic ? 'view' : html ? 'interactive' : 'mermaid', source, input))
              return false
          }
          // Only the delimiters are widgets. Never replace the code or change
          // its geometry as a pointer selection grows through the block.
          lines(from, to, 'code-line')
          const used = selected(state, from, to) ? ' is-used' : ''
          ranges.push(Decoration.line({ class: 'folio-code-head' + used }).range(head.from))
          const empty = head.to >= to || tail?.from === head.to + 1
          const first = empty ? head : doc.line(head.number + 1)
          const fence: Fence = {
            from,
            to,
            // Code in a list item starts below its fence, not at the margin.
            start: empty
              ? to
              : first.from + Math.min(/^[ \t]*/.exec(first.text)![0].length, from - head.from),
            end: tail ? tail.from - 1 : to,
            empty,
          }
          if (!selection.main.empty || !active(from + 1, head.to))
            replace(
              from,
              head.to,
              new CodeHeader(language, props.onError, props.onMediaComment),
              false,
              undefined,
              {
                part: 'head',
                fence,
              },
            )
          if (tail) {
            const raw = selection.main.empty && active(tail.from, tail.to)
            let style = raw ? '' : empty ? ' folio-code-empty' : ' folio-code-end'
            // Below code that ends the note, the caret has no line of its own.
            if (formatted && region.focused && selection.main.empty && selection.main.head === tail.to) {
              edge = true
              style += ' folio-code-caret'
            }
            ranges.push(Decoration.line({ class: 'folio-code-tail' + style }).range(tail.from))
            if (!raw) replace(close.from, tail.to, undefined, false, undefined, { part: 'tail', fence })
          } else {
            ranges.push(Decoration.line({ class: 'folio-code-tail' }).range(doc.lineAt(to).from))
          }
          return false
        }
        case 'FrameCode':
          if (live) {
            lines(from, to, 'code-line')
            if (!active(from, to))
              for (const mark of node.getChildren('CodeMark')) replace(mark.from, mark.to)
          }
          return false
        case 'Table':
        case 'FrameBlock':
        case 'HTMLBlock': {
          if (!live || (name === 'HTMLBlock' && tags.has(from))) return false
          const incompleteFrame =
            name === 'HTMLBlock' && /^<iframe\b/i.test(doc.lineAt(from).text.trimStart())
          const kind = name === 'Table' ? 'table' : name === 'FrameBlock' ? 'srcdoc' : 'html'
          if (incompleteFrame || render(from, to, kind, text(node))) lines(from, to, 'code-line')
          return false
        }
        case 'HTMLTag': {
          if (!live) return false
          const tag = /^<([a-z][\w-]*)\b/i.exec(text(node))?.[1]?.toLowerCase()
          if (!tag || tag === 'iframe') return false
          if (/^(img|br|hr|wbr)$/.test(tag) || text(node).endsWith('/>')) render(from, to, 'html', text(node))
          else {
            let depth = 1
            for (let next = node.nextSibling; next && next.from - from < 32_768; next = next.nextSibling) {
              if (next.name !== 'HTMLTag') continue
              const token = /^<(\/?)([a-z][\w-]*)\b/i.exec(text(next))
              if (token?.[2].toLowerCase() !== tag) continue
              depth += token[1] ? -1 : 1
              if (!depth) {
                render(from, next.to, 'html', doc.sliceString(from, next.to))
                break
              }
            }
          }
          return false
        }
        case 'InlineMath':
        case 'DisplayMath': {
          if (!live) return false
          const raw = text(node).trim(),
            display = raw.startsWith('$$'),
            n = display ? 2 : 1
          if (raw.length > 2 * n && raw.endsWith('$'.repeat(n)))
            render(from, to, display ? 'math' : 'inlineMath', raw.slice(n, -n).trim())
          return false
        }
        case 'WikiEmbed': {
          const source = text(node)
          embed(from, to, source, source.slice(3, -2).split('|', 1)[0].trim(), true)
          return false
        }
        case 'Wiki': {
          const value = text(node).slice(2, -2),
            pipe = value.indexOf('|')
          const target = pipe === -1 ? value : value.slice(0, pipe)
          link(from, to, from + 2 + pipe + 1, to - 2, target.trim(), true)
          return false
        }
        case 'Link':
        case 'Image': {
          const marks = node.getChildren('LinkMark')
          if (marks.length < 2) return false
          const a = marks[0].to,
            b = marks[1].from,
            label = doc.sliceString(a, b)
          const quote = name === 'Link' && label.startsWith('!') && node.parent?.parent
          if (quote && quote.name === 'Blockquote' && /^>[ \t]*$/.test(doc.sliceString(quote.from, from))) {
            const mark = calloutMark.exec(`[${label}]`)
            if (live && mark) {
              ranges.push(Decoration.mark({ class: 'callout-label' }).range(from, to))
              ranges.push(
                Decoration.widget({ widget: new CalloutIcon(calloutStyle(mark[1]).icon), side: -1 }).range(
                  from,
                ),
              )
              if (!active(from, to)) {
                ranges.push(Decoration.mark({ class: 'callout-name' }).range(a + 1, b))
                pair(from, a + 1, b, to)
              }
            }
            return false
          }
          const url = node.getChild('URL'),
            key = node.getChild('LinkLabel')
          const target = url ? text(url) : reference((key && text(key).slice(1, -1)) || label)
          if (!target) return false
          const path = target.replace(/^<|>$/g, '').replace(/\\([\\()])/g, '$1')
          if (name === 'Image') {
            embed(from, to, url ? text(node) : `![${label}](${target})`, path, false)
            return false
          }
          link(from, to, a, b, path, false)
          return
        }
        case 'URL':
        case 'Autolink': {
          if (name === 'URL' && /^(Link|Image|LinkReference)$/.test(node.parent?.name ?? '')) return false
          const n = name === 'Autolink' ? 1 : 0,
            raw = doc.sliceString(from + n, to - n)
          const target = /^www\./i.test(raw) ? `https://${raw}` : /^[^:/]+@/.test(raw) ? `mailto:${raw}` : raw
          link(from, to, from + n, to - n, target, false)
          return false
        }
        case 'Tag':
          if (!inLink(node))
            mark(from, to, 'tag', {
              'data-tag': doc.sliceString(from + 1, to),
              ...(live ? {} : { title: `${keys('Mod-click')} to show notes with this tag` }),
            })
          return false
        case 'Blank': {
          const { main } = selection
          const selected = main.from === from && main.to === to
          // The words of a blank in a template are ordinary text.
          if (!isTemplate(props.doc.path) && live && (selected || !active(from, to)))
            replace(from, to, new BlankWidget(blankAt(text(node), 0)![1], selected))
          else mark(from, to, 'field')
          return false
        }
        case 'LinkReference':
          if (live) lines(from, to, 'reference')
          return false
        case 'Footnote':
          if (live) {
            mark(from, to, 'footnote', { 'data-footnote': text(node) })
            if (!active(from, to)) {
              pair(from, from + 2, to - 1, to)
            }
          }
          return false
      }
      if (!live) return
      switch (name) {
        case 'StrongEmphasis':
        case 'Emphasis':
        case 'Strikethrough':
        case 'Underline':
        case 'InlineCode':
        case 'Highlight': {
          mark(from, to, name)
          if (!active(from, to) && node.firstChild && node.lastChild) {
            pair(from, node.firstChild.to, node.lastChild.from, to)
          }
          return name !== 'InlineCode'
        }
        case 'Escape':
          if (!active(from, to)) {
            replace(from, from + 1)
            // Text typed after the hidden backslash would take its place in front
            // of the character.
            if (formatted) escapes.push(Decoration.mark({}).range(from, to))
            mark(from, to, 'plain')
          }
          break
        case 'HorizontalRule':
          if (!active(from, to)) {
            // The browser draws no caret on a line without any text.
            const { empty, head } = selection.main
            const caret =
              !formatted || !region.focused || !empty
                ? ''
                : head === from
                  ? 'start'
                  : head === to
                    ? 'end'
                    : ''
            if (caret) edge = true
            const rule = new SymbolWidget(caret ? `rule folio-rule-${caret}` : 'rule', '')
            const top = doc.lineAt(from).from === from
            replace(from, to, rule, false, undefined, top ? { part: 'rule' } : undefined)
          }
          break
        case 'NoteComment':
        case 'Comment':
        case 'CommentBlock':
          if (!focused(from, to)) {
            const id = name === 'CommentBlock' && namedTable(doc, node.nextSibling)
            replace(from, to, new SymbolWidget('comment', id ? 'Shared table · ' + id : '···'))
          } else mark(from, to, 'comment-source')
          return false
        case 'Blockquote': {
          const start = /^>[ \t]*/.exec(doc.sliceString(from, Math.min(from + 80, to)))
          const mark = start && calloutMark.exec(start.input.slice(start[0].length))
          if (mark) {
            lines(from, to, `callout callout callout-${calloutStyle(mark[1]).kind}`)
            lines(from, from, 'callout-head')
            lines(to, to, 'callout-tail')
          } else lines(from, to, 'quote')
          break
        }
        case 'QuoteMark':
          if (!active(from, to)) prefix(from, to)
          break
        case 'ListMark': {
          const content = node.nextSibling
          const end =
            content && (content.name === 'Task' || content.firstChild?.name === 'TaskShorthand')
              ? content.from
              : to
          const line = doc.lineAt(from)
          const plain = /^[ \t]*$/.test(doc.sliceString(line.from, from))
          let start = to + /^[ \t]*/.exec(doc.sliceString(to, line.to))![0].length
          if (start - to > 4) start = to + 1
          // The marker fills the columns up to the item's text, so wrapped and
          // continuation lines align with it.
          const width = plain
            ? (countColumn(line.text, 4, start - line.from) - countColumn(line.text, 4, from - line.from)) *
              COLUMN
            : 0
          let depth = 0
          for (let up = node.parent; up; up = up.parent) if (up.name === 'ListItem') depth++
          if (!active(from, end) && end > to) replace(from, end, undefined, false, 'prefix')
          else if (!active(from, to) && to === from + 1)
            replace(
              from,
              width ? start : to,
              new SymbolWidget('bullet', BULLETS[(depth - 1) % BULLETS.length], width),
              false,
              'prefix',
            )
          else if (formatted)
            replace(from, width ? start : to, new SymbolWidget('number', text(node), width), false, 'prefix')
          break
        }
        case 'TaskShorthand':
        case 'TaskMarker': {
          const done = /x/i.test(text(node))
          if (!active(from, to) || (selection.main.empty && selection.main.head === to))
            prefix(from, to, new Checkbox(done))
          if (done) mark(to, name === 'TaskMarker' ? node.parent!.to : doc.lineAt(to).to, 'completed')
          break
        }
      }
    },
  })
  if (live && folded) {
    let framed = 0
    for (const { section, open } of shownSections(state)) {
      const { from, to, line, head, hide, details } = section
      if (from > region.to) break
      if (to < region.from) continue
      const button = new SectionToggle(open, !!details)
      if (!details || (!formatted && focused(from, to)))
        ranges.push(Decoration.widget({ widget: button, side: -1 }).range(line))
      if (!details) {
        if (from < framed) ranges.push(Decoration.line({ class: 'folio-framed' }).range(line))
        continue
      }
      framed = Math.max(framed, to)
      ranges.push(Decoration.line({ class: 'folio-details-title' }).range(line))
      if (!formatted && focused(from, to)) continue
      if (from < line) replace(from, line - 1, undefined, true)
      replace(line, details.title, button, false, 'prefix')
      if (head === details.title)
        ranges.push(Decoration.widget({ widget: new Hint('Title'), side: 1 }).range(head))
      for (const code of doc.sliceString(details.title, head).matchAll(/&(lt|gt|amp|quot|#39);/g)) {
        const at = details.title + code.index
        replace(at, at + code[0].length, new SymbolWidget('character', CHARACTERS[code[1]]))
      }
      replace(head, open ? details.body - 1 : hide - 1)
      if (open) replace(details.tail, to, new SectionEnd(), true)
    }
  }
  if (live) {
    const last = doc.lineAt(region.to).number
    const skip = skipper()
    for (let n = doc.lineAt(region.from).number; n <= last; n++) {
      const line = doc.line(n)
      const fold = skip(line.from)
      if (fold) {
        n = doc.lineAt(fold.to).number
        continue
      }
      if (blocks.has(line.from)) continue
      const inset = insets.get(line.from)
      if (inset)
        ranges.push(
          Decoration.line({ class: 'folio-inset', attributes: { style: `--inset:${inset}px` } }).range(
            line.from,
          ),
        )
      const space = /^[ \t]*/.exec(line.text)![0].length
      if (space === line.length) continue
      const item = innerItem(tree.resolve(line.from + space, 1))
      if (!item || !/^[ \t]*$/.test(doc.sliceString(doc.lineAt(item.from).from, item.from))) continue
      const column = itemColumn(doc, item)
      const indent = countColumn(line.text, 4, space)
      const hang = item.from >= line.from ? column : Math.min(indent, column)
      if (space) mark(line.from, line.from + space, 'indent', { style: `width:${indent * COLUMN}em` })
      // The indentation before a nested marker belongs to that marker.
      if (formatted && space && item.from >= line.from)
        hidden.push(Decoration.replace({ guard: 'prefix' }).range(line.from, line.from + space))
      ranges.push(
        Decoration.line({
          class: 'folio-li',
          attributes: { style: `--li-pad:${column * COLUMN}em;--li-hang:${-hang * COLUMN}em` },
        }).range(line.from),
      )
    }
  }
  return {
    ranges: Decoration.set(ranges, true),
    hidden: formatted ? Decoration.set(hidden, true) : null,
    escapes: Decoration.set(escapes, true),
    links,
    revealed,
    edge,
    header,
  }
}

// Resolve the provider's exact excerpt with the same parser and block
// boundaries used by Live Preview, including blocks outside the viewport.
export function applyLayout(view: EditorView, props: EditorProps, base: string, edits: LayoutEdit[]) {
  const { state } = view
  const source = state.field(buffer),
    sizes = sizesFor.get(view)
  if (!sizes || base !== source.text || !edits.length || edits.length > 128) return false
  const seen = new Set<number>()
  const updates = []
  let tree = syntaxTree(state)
  const hosts = new Map(
    Array.from(
      view.contentDOM.querySelectorAll<HTMLElement>('.folio-rendered, .folio-inline-rendered'),
      (host) => [view.posAtDOM(host), host],
    ),
  )
  for (const { from, to, quote, layout } of edits) {
    if (!quote || base.slice(from, to) !== quote) return false
    const start = source.cm(from),
      end = source.cm(to)
    if (tree.length < end) tree = markdownSupport.language.parser.parse(state.doc.toString())
    const region = { from: start, to: end, focused: false, ime: false, revealed: null }
    const { ranges } = decorate(
      state,
      region,
      { ...props, source: false, revealMarkup: false },
      props.onLink,
      sizes,
      false,
      tree,
    )
    const matches: Rendered[] = []
    ranges.between(start, end, (a, b, range) => {
      if (range.spec.widget instanceof Rendered && a <= start && b >= end) matches.push(range.spec.widget)
    })
    const block = matches[0]
    if (matches.length !== 1 || seen.has(block.from)) return false
    seen.add(block.from)
    const kind = block.kind,
      before = sizes.get(block.from, kind)
    const anchor = { from: block.from, to: block.from + block.length, kind }
    const model = kind === 'table' ? parseTable(block.source) : undefined
    if ((kind === 'table' && !model) || kind === 'gallery') return false
    const frame = hosts.get(block.from)?.querySelector<HTMLElement>(model ? '.fr-grid' : '.fr-frame')
    const measured = frame?.getBoundingClientRect() ?? {
      width: before?.width || view.contentDOM.clientWidth,
      height:
        before?.height ||
        sizes.measure(block.source) ||
        (model ? model.rows.length * 40 : kind === 'mermaid' ? Math.min(window.innerHeight * 0.6, 432) : 0),
    }
    const fullWidth = Math.round(
      parseFloat(getComputedStyle(view.scrollDOM).getPropertyValue('--ed-full')) || measured.width,
    )
    const request = layout.fullWidth ? { ...layout, width: fullWidth } : layout
    const after = layout.reset
      ? undefined
      : { ...anchor, ...dimensions(request, measured, before, model?.rules.length) }
    if (after && !model) {
      if (!after.width) after.width = Math.round(measured.width)
      // An image's natural aspect ratio can differ from its previous
      // frame. Let the browser determine the height after decoding it.
      const image = frame?.querySelector<Still>(
        '.fr-body > .fr-embed:only-child .fr-picture > :is(img, video)',
      )
      const [wide, high] = image ? stillSize(image) : [0, 0]
      const picture = image || (!frame && (kind === 'embed' || /^<img\b/i.test(block.source)))
      if (picture && (request.width || request.widthScale)) after.height = 0
      else if (high && after.height) {
        after.width = Math.min(8192, Math.round((after.height * wide) / high))
        after.height = 0
        after.fullWidth = false
      } else if (!after.height && measured.width)
        after.height = Math.min(8192, Math.round((measured.height * after.width) / measured.width))
    }
    updates.push({ ...anchor, before, after })
  }
  commitLayout(view, updates)
  return true
}

const selected = ({ selection }: EditorState, from: number, to: number) =>
  selection.ranges.some((range) => range.to >= from && range.from <= to)

// CodeMirror can recycle the first line of a long fence while the rest of
// the code is on screen. Keep a single independent comment action for it.
function pinnedCodeComment(view: EditorView, props: () => EditorProps) {
  const touch = matchMedia('(hover: none)')
  // Just below the bar that floats over the note.
  const top = () => (parseFloat(getComputedStyle(view.dom).getPropertyValue('--bar-space')) || 0) + 2
  function fence() {
    if (props().source) return
    const at = view.lineBlockAtHeight(
      view.scrollDOM.getBoundingClientRect().top + top() - view.documentTop,
    ).from
    const { node } = view.domAtPos(at)
    const line = (node instanceof Element ? node : node.parentElement)?.closest('.folio-code-line')
    if (!line || line.classList.contains('folio-code-head') || line.classList.contains('folio-code-tail'))
      return
    let block = syntaxTree(view.state).resolve(at, 1)
    while (block.parent && block.name !== 'FencedCode') block = block.parent
    // Without a pointer to hover with, only the code in use shows its actions.
    if (block.name === 'FencedCode' && (!touch.matches || selected(view.state, block.from, block.to)))
      return block
  }
  const button = blockTools('code', {
    comment: () => {
      const block = fence()
      if (block) props().onMediaComment(passage(view.state, block.from, block.to), false)
    },
  })
  button.classList.add('folio-pinned-comment')
  button.hidden = true
  view.dom.append(button)
  return {
    position() {
      const visible = !!fence()
      button.hidden = !visible
      if (visible) {
        button.style.left =
          view.contentDOM.offsetLeft + view.contentDOM.clientWidth - button.offsetWidth - 16 + 'px'
        button.style.top = view.scrollDOM.offsetTop + top() + 'px'
      }
    },
    destroy() {
      button.remove()
    },
  }
}

// Replacements spanning line breaks must come directly from state, not a
// ViewPlugin. Expand the window as the user reads, up to a bounded size.
export function preview(props: () => EditorProps, previous?: EditorView['viewport']) {
  const open = (target: string, wiki: boolean) => props().onLink(target, wiki)
  const exists = (target: string) => resolve(target, false, props().doc.path, props().entries).length > 0
  const { id, text } = props().doc
  const sizes = new PreviewSizes(id, text.length)
  const field = StateField.define({
    create(state) {
      let end = previous ? previous.to + 2400 : 6000
      // Collapsed text takes no room on the first screen.
      if (!previous) for (const { from, to } of collapsed(state)) if (from < end) end += to - from
      const region = {
        from: previous ? Math.max(0, previous.from - 2400) : 0,
        to: Math.min(state.doc.length, end),
        focused: false,
        ime: false,
        revealed: null,
      }
      return { ...region, ...decorate(state, region, props(), open, sizes) }
    },
    update(value, tr) {
      let { from, to, focused, ime, revealed } = value
      let changed =
        tr.docChanged ||
        tr.selection != null ||
        syntaxTree(tr.startState) !== syntaxTree(tr.state) ||
        shownSections(tr.startState) !== shownSections(tr.state)
      if (tr.docChanged) {
        from = tr.changes.mapPos(from, -1)
        to = tr.changes.mapPos(to, 1)
        if (revealed) {
          const start = tr.changes.mapPos(revealed.from, 1)
          const end = tr.changes.mapPos(revealed.to, -1)
          revealed = start > end ? null : { from: start, to: end }
        }
      }
      if (revealed && tr.selection && !tr.docChanged) {
        const { head } = tr.selection.main
        if (head < revealed.from || head > revealed.to) revealed = null
      }
      for (const effect of tr.effects) {
        if (effect.is(viewport)) ({ from, to } = effect.value)
        else if (effect.is(focus)) focused = effect.value
        else if (effect.is(composing)) ime = effect.value
        else if (effect.is(revealBlock))
          revealed = effect.value === null ? null : { from: effect.value, to: effect.value }
        else if (!effect.is(redraw)) continue
        changed = true
      }
      if (!changed) return value
      if (props().source) revealed = null
      const region = { from, to, focused, ime, revealed }
      if (ime)
        return {
          ...value,
          ...region,
          ranges: value.ranges.map(tr.changes),
          hidden: value.hidden?.map(tr.changes) ?? null,
          escapes: value.escapes.map(tr.changes),
          header: tr.changes.mapPos(value.header, -1),
        }
      return { ...region, ...decorate(tr.state, region, props(), open, sizes) }
    },
    provide: (field) => [
      EditorView.decorations.from(field, (v) => v.ranges),
      EditorView.atomicRanges.of((view) => view.state.field(field).hidden ?? Decoration.none),
      EditorView.atomicRanges.of((view) => view.state.field(field).escapes),
      EditorView.contentAttributes.from(field, (v): Record<string, string> =>
        v.edge ? { class: 'folio-media-caret' } : {},
      ),
      drawnHeader.from(field, (v) => v.header),
      formatting.from(field, (v) =>
        v.hidden && !v.ime
          ? { hidden: v.hidden, links: v.links, focused: v.focused, revealed: v.revealed, open, exists }
          : null,
      ),
    ],
  })
  function step(view: EditorView, forward: boolean) {
    const { hidden, ime } = view.state.field(field)
    const selection = hidden && !ime ? stepPicture(view.state, forward) : null
    if (!selection) return false
    // Like a click on the picture. Selected text would bring up the text tools.
    view.dispatch({ selection, userEvent: selection.main.empty ? 'select' : 'media', scrollIntoView: true })
    return true
  }
  function enterBlock(view: EditorView, down: boolean) {
    const { selection, doc } = view.state
    const { ranges, ime, hidden } = view.state.field(field)
    const { main } = selection
    if (ime || selection.ranges.length !== 1) return false
    // From a selected picture of a gallery, leave the whole gallery.
    const within =
      !!hidden &&
      !main.empty &&
      galleryAt(syntaxTree(view.state), doc, main.from)?.some(
        (one) => one.from === main.from && one.to === main.to,
      )
    if (!main.empty && !within) return false
    const line = doc.lineAt(main.head)
    const head = within ? (down ? line.to : line.from) : main.head
    // Formatted pictures are one row: the caret stops at their near edge, where
    // it is drawn, and the next press leaves them.
    const media = (widget: unknown) =>
      !!hidden && widget instanceof Rendered && widget.block && /^(?:embed|gallery|html)$/.test(widget.kind)
    let leave: number | undefined
    ranges.between(line.from, line.to, (from, to, decoration) => {
      if (
        media(decoration.spec.widget) &&
        from === line.from &&
        to === line.to &&
        (head === from || head === to)
      )
        leave = down ? to : from
    })
    if (leave !== undefined) {
      const target = view.moveVertically(EditorSelection.cursor(leave), down)
      if (target.head === leave) return false
      view.dispatch({ selection: target, userEvent: 'select', scrollIntoView: true })
      return true
    }
    if (hidden) {
      // Pass over hidden code fences and keep the column.
      let target = view.moveVertically(selection.main, down)
      if (fenceAt(view.state, target.head)) {
        for (let i = 0; i < 4 && fenceAt(view.state, target.head); i++)
          target = view.moveVertically(target, down)
        // At the end of the note there may be nothing to move on to. The
        // blockEdges filter then finds the nearest place for the caret.
        view.dispatch({ selection: target, userEvent: 'select', scrollIntoView: true })
        return true
      }
    }
    const boundary = down ? line.to : line.from
    let next = boundary + (down ? 1 : -1)
    // The row below collapsed text is the next one.
    if (down) for (const { from, to } of collapsed(view.state)) if (from === next) next = to + 1
    if (next < 0 || next > doc.length) return false
    let anchor: number | undefined,
      reveal = false
    ranges.between(next, next, (from, to, decoration) => {
      const widget = decoration.spec.widget
      if (!(widget instanceof Rendered) || !widget.block || from >= to || (down ? from : to) !== next) return
      if (media(widget)) anchor = down ? from : to
      else if (!hidden || widget.kind === 'mermaid') {
        anchor = widget.sourceEdge(doc, from + widget.lead, down)
        reveal = !!hidden
      }
    })
    // Let CodeMirror handle wrapped lines until the last visual row.
    if (anchor === undefined || view.moveToLineBoundary(selection.main, down, true).head !== boundary)
      return false
    view.dispatch({
      selection: { anchor },
      effects: reveal ? revealBlock.of(anchor) : undefined,
      userEvent: 'select',
      scrollIntoView: true,
    })
    return true
  }
  let pending = 0
  return [
    folding(props),
    foldMotion,
    field,
    layouts(sizes),
    ViewPlugin.define((view) => {
      const outside = (event: MouseEvent) => {
        const { revealed } = view.state.field(field)
        if (!revealed) return
        const target = event.target as Element
        if (view.contentDOM.contains(target)) {
          const widget = target.closest('.folio-rendered, .folio-inline-rendered')
          if (!widget || view.posAtDOM(widget) === revealed.to) return
        } else if (!target.isConnected || target.closest('.folio-language-layer')) return
        view.dispatch({ effects: revealBlock.of(null) })
      }
      // Only fenced code needs a substitute when CodeMirror unmounts its
      // opening line. Widget toolbars stick inside their own frame in CSS.
      const code = pinnedCodeComment(view, props)
      let frame = 0
      const position = () => {
        frame = 0
        if (view.dom.isConnected) code.position()
      }
      const pin = () => {
        if (!frame) frame = requestAnimationFrame(position)
      }
      const resize = new ResizeObserver(pin)
      resize.observe(view.contentDOM)
      view.scrollDOM.addEventListener('scroll', pin, { passive: true })
      document.addEventListener('click', outside, true)
      window.addEventListener('pagehide', sizes.flush)
      return {
        update({ selectionSet }) {
          if (selectionSet) pin()
        },
        destroy() {
          code.destroy()
          resize.disconnect()
          view.scrollDOM.removeEventListener('scroll', pin)
          cancelAnimationFrame(frame)
          cancelAnimationFrame(pending)
          document.removeEventListener('click', outside, true)
          window.removeEventListener('pagehide', sizes.flush)
          sizes.flush()
        },
      }
    }),
    EditorView.focusChangeEffect.of((state, focused) => {
      // Switching windows leaves the editor as the active element. Don't
      // collapse/recreate active previews on the way out and back in.
      if (!focused && !document.hasFocus()) return null
      return state.field(field).focused === focused ? null : focus.of(focused)
    }),
    EditorView.updateListener.of(({ view, viewportChanged, docChanged }) => {
      if ((!viewportChanged && !docChanged) || pending) return
      const region = view.state.field(field)
      if (
        region.from <= view.viewport.from &&
        region.to >= view.viewport.to &&
        region.to - region.from < 128000
      )
        return
      // Coalesce layout changes to a frame. A microtask loop here can starve
      // paint when a tall widget alternates between measured and source height.
      pending = requestAnimationFrame(() => {
        pending = 0
        if (!view.dom.isConnected) return
        const { from, to } = view.viewport
        let start = Math.max(0, from - 4000),
          end = Math.min(view.state.doc.length, to + 4000)
        const old = view.state.field(field)
        // Reuse decorated blocks on the way back. Bound the work for large notes.
        if (Math.max(old.to, end) - Math.min(old.from, start) <= 128000) {
          start = Math.min(start, old.from)
          end = Math.max(end, old.to)
        }
        if (start !== old.from || end !== old.to)
          view.dispatch({ effects: viewport.of({ from: start, to: end }) })
      })
    }),
    marginClicks,
    keymap.of([
      { key: 'ArrowDown', run: (view) => enterBlock(view, true) },
      { key: 'ArrowUp', run: (view) => enterBlock(view, false) },
      { key: 'ArrowRight', run: (view) => step(view, true) },
      { key: 'ArrowLeft', run: (view) => step(view, false) },
      {
        key: 'Mod-Enter',
        run(view) {
          const pos = view.state.selection.main.head
          const tag = [-1, 1]
            .map((side) => syntaxTree(view.state).resolveInner(pos, side as -1 | 1))
            .find((node) => node.name === 'Tag')
          if (tag) {
            props().onTag(view.state.sliceDoc(tag.from + 1, tag.to))
            return true
          }
          const link = view.state.field(field).links.find((l) => l.from <= pos && pos <= l.to)
          if (!link) return false
          open(link.target, link.wiki)
          return true
        },
      },
    ]),
    EditorView.domEventHandlers({
      mousedown(event, view) {
        const empty = (event.target as Element).closest('.folio-code-empty')
        if (empty && event.button === 0) {
          event.preventDefault()
          const from = view.posAtDOM(empty)
          view.dispatch({ changes: { from, insert: '\n' }, selection: { anchor: from }, userEvent: 'input' })
          view.focus()
          return true
        }
        if (
          !(event.ctrlKey || event.metaKey) ||
          !(event.target as Element).closest('[data-folio-link],[data-tag]')
        )
          return false
        event.preventDefault()
        return true
      },
      click(event, view) {
        const element = (event.target as Element).closest<HTMLElement>(
          '.folio-tag,[data-folio-link],[data-footnote]',
        )
        if (!element) return false
        if (element.dataset.tag) {
          const { source, onTag } = props()
          if (source ? !(event.ctrlKey || event.metaKey) : !view.state.selection.main.empty) return false
          onTag(element.dataset.tag)
          return true
        }
        if (element.dataset.footnote && view.state.selection.main.empty) {
          const anchor = view.state.doc.toString().indexOf(`${element.dataset.footnote}:`)
          if (anchor < 0) return false
          view.dispatch({
            selection: { anchor },
            effects: EditorView.scrollIntoView(anchor, { y: 'center' }),
          })
          return true
        }
        if (!(event.ctrlKey || event.metaKey) || !element.dataset.folioLink) return false
        open(element.dataset.folioLink, element.dataset.wiki === 'true')
        return true
      },
    }),
  ]
}
