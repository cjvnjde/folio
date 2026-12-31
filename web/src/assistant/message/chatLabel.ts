import { parser } from '@lezer/markdown'
import { chatAt, chatLinks, type ChatLink } from '../../chats/links'
import { codeAt } from './codeAt'

/** The other chats that a message points at. In Markdown, one in an example of code is none. */
export function chatMentions(text: string) {
  const found = chatLinks(text)
  if (!found.length) return found
  const tree = parser.parse(text)
  return found.filter(({ from }) => !codeAt(tree, from + 1))
}

/** The label of a chat. A click opens it: the app follows the links to its own pages. */
export function chatLabel({ title, address }: Pick<ChatLink, 'title' | 'address'>) {
  const link = document.createElement('a')
  link.className = 'ai-mention'
  link.href = address
  link.textContent = '@' + title
  return link
}

/** Makes labels of the chats that an answer names as the owner does. */
export function labelChats(content: Node & ParentNode) {
  for (const link of content.querySelectorAll('a[href]')) {
    const address = link.getAttribute('href')!
    const before = link.previousSibling
    if (!chatAt(address) || !(before instanceof Text) || !before.data.endsWith('@')) continue
    before.data = before.data.slice(0, -1)
    link.replaceWith(chatLabel({ title: link.textContent, address }))
  }
}
