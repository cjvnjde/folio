/** What the panel on the right shows about the open page. */
export type ReviewPanel = 'Backlinks' | 'History' | 'Comments'
export type RightPanel = ReviewPanel | 'Chat'
/** Every panel of a page. A small screen shows them in one sheet. */
export type PagePanel = RightPanel | 'Contents'

export const panelTitle = (kind: PagePanel) => (kind === 'History' ? 'Version history' : kind)

export function panelClass(kind: PagePanel) {
  if (kind === 'Contents') return 'outline-panel'
  if (kind === 'Chat') return 'chat-panel'
  return `review-panel ${kind.toLowerCase()}-panel`
}
