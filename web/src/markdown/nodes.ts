import type { SyntaxNode } from '@lezer/common'

// Groups of nodes in the syntax tree, by their names in grammar.ts. A new kind of
// block or span has to be sorted into them here.
const group = (...names: string[]) => {
  const set = new Set(names.flatMap((list) => list.split(' ')))
  return (name: string) => set.has(name)
}

const code = 'FencedCode CodeBlock FrameCode FrameBlock'
const comments = 'Comment CommentBlock NoteComment'
const spans = 'InlineCode InlineMath HTMLTag URL Autolink Wiki WikiEmbed'

// Blocks that hold lines of text. A style or a link ends with its block.
export const isTextBlock = group(
  'Paragraph Task ATXHeading1 ATXHeading2 ATXHeading3 ATXHeading4 ATXHeading5 ATXHeading6',
  'SetextHeading1 SetextHeading2',
)

// Blocks with a syntax of their own. No list, heading or quote starts in them.
export const isOwnBlock = group(code, 'HTMLBlock DisplayMath Table')

// Blocks and spans whose text is taken as written: a backslash in it would show,
// or change where a link leads.
export const isRaw = group(code, comments, spans, 'HTMLBlock DisplayMath Frontmatter')

// What is no part of the text: links in it are only examples or notes.
export const isInert = group(code, comments, 'InlineCode Frontmatter')

/** The address that a link or picture leads to. Its text can hold a URL as well, as in [a.com](b.md). */
export function linkUrl(node: SyntaxNode) {
  const end = node.getChildren('LinkMark')[1]
  return end && node.getChildren('URL').find(({ from }) => from >= end.to)
}

// The innermost node around this one, or the node itself, that is in a group.
export function enclosing(node: SyntaxNode | null, test: (name: string) => boolean) {
  while (node && !test(node.name)) node = node.parent
  return node
}
