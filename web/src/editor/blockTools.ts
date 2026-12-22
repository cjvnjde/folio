export function glyph(path: string) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  svg.setAttribute('viewBox', '0 0 24 24')
  svg.setAttribute('aria-hidden', 'true')
  const stroke = document.createElementNS(svg.namespaceURI, 'path')
  stroke.setAttribute('d', path)
  svg.append(stroke)
  return svg
}

export function iconButton(label: string, path: string, click: () => void) {
  const button = document.createElement('button')
  button.type = 'button'
  button.title = label
  button.setAttribute('aria-label', label)
  button.onclick = click
  // Keep the editor's selection and widget stable until the click lands.
  button.onmousedown = (event) => event.preventDefault()
  button.append(glyph(path))
  return button
}

function commentButton(subject: string, click: () => void) {
  return iconButton(
    'Comment on ' + subject,
    'M21 15a3 3 0 0 1-3 3H9l-5 4v-4a2 2 0 0 1-2-2V6a3 3 0 0 1 3-3h13a3 3 0 0 1 3 3zM7 9h9M7 13h6',
    click,
  )
}

interface BlockActions {
  comment?: () => void
  primary?: HTMLButtonElement
  draw?: () => void
  edit?: () => void
  editing?: boolean
}

// A single order and pointer/focus policy for every rendered block. The table
// editor refines the comment target once the grid is ready for interaction.
export function blockTools(subject: string, { comment, primary, draw, edit, editing }: BlockActions) {
  const tools = document.createElement('span')
  tools.className = 'fr-block-tools'
  tools.setAttribute('role', 'group')
  tools.setAttribute('aria-label', subject[0].toUpperCase() + subject.slice(1) + ' actions')
  if (comment) {
    const button = commentButton(subject, comment)
    button.className = 'fr-comment'
    tools.append(button)
  }
  if (primary) tools.append(primary)
  if (draw) {
    const button = iconButton(
      'Draw on image',
      'M12 20h9M16.38 3.62a1 1 0 0 1 3 3L7.37 18.64a2 2 0 0 1-.86.5l-2.87.84a.5.5 0 0 1-.62-.62l.84-2.87a2 2 0 0 1 .5-.86z',
      draw,
    )
    button.className = 'fr-draw'
    tools.append(button)
  }
  // A picture has little room, so its source opens from the right-click menu.
  if (edit && (!/^(?:image|video)$/.test(subject) || editing)) {
    const label = editing ? 'Hide source' : 'Show source'
    const button = iconButton(label, 'M7 7l-5 5 5 5M17 7l5 5-5 5M14 4l-4 16', edit)
    button.className = 'fr-source'
    button.setAttribute('aria-expanded', String(!!editing))
    tools.append(button)
  }
  return tools
}
