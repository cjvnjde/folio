// Shows the callouts of GitHub, such as `> [!NOTE]`, in the way the app shows them.
const icons = {
  note: '<circle cx="12" cy="12" r="10"/><path d="M12 16v-4"/><path d="M12 8h.01"/>',
  tip: '<path d="M15 14c.2-1 .7-1.7 1.5-2.5 1-.9 1.5-2.2 1.5-3.5A6 6 0 0 0 6 8c0 1 .2 2.2 1.5 3.5.7.7 1.3 1.5 1.5 2.5"/><path d="M9 18h6"/><path d="M10 22h4"/>',
  important:
    '<path d="M22 17a2 2 0 0 1-2 2H6.828a2 2 0 0 0-1.414.586l-2.202 2.202A.71.71 0 0 1 2 21.286V5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2z"/><path d="M12 15h.01"/><path d="M12 7v4"/>',
  warning:
    '<path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3"/><path d="M12 9v4"/><path d="M12 17h.01"/>',
  caution: '<circle cx="12" cy="12" r="10"/><path d="M12 8v4"/><path d="M12 16h.01"/>',
}
const icon = (type) =>
  `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${icons[type]}</svg>`
const element = (hName, className, children, more) => ({
  type: 'paragraph',
  data: { hName, hProperties: { class: className, ...more } },
  children,
})

export const callouts = {
  name: 'callouts',
  blockquote(node) {
    const [first, ...others] = node.children
    const [marker, ...inline] = first?.type === 'paragraph' ? first.children : []
    const [all, name] = (marker?.type === 'text' && /^\[!(\w+)\]\s*/.exec(marker.value)) || []
    const type = name?.toLowerCase()
    if (!type || !(type in icons)) return
    const title = type[0].toUpperCase() + type.slice(1)
    const text = marker.value.slice(all.length)
    // The line break behind the marker is no part of the text.
    if (!text && inline[0]?.type === 'break') inline.shift()
    const opening = [...(text ? [{ type: 'text', value: text }] : []), ...inline]
    return element(
      'aside',
      `callout is-${type}`,
      [
        element('p', 'callout-title', [
          { type: 'html', value: icon(type) },
          { type: 'text', value: title },
        ]),
        ...(opening.length ? [{ type: 'paragraph', children: opening }] : []),
        ...others,
      ],
      { 'aria-label': title },
    )
  },
}
