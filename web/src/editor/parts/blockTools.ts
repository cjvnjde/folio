import { errorMessage } from '../../lib/errors'
import { copyText } from '../../ui/clipboard'
import { icon, type IconName } from './icons'
import './blockTools.css'

// Change what a button is called, and its icon if that changes as well.
export function relabel(button: HTMLElement, label: string, name?: IconName) {
  button.title = label
  button.setAttribute('aria-label', label)
  if (name) button.replaceChildren(icon(name))
}

// The icon button of the React components, for what the editor draws itself.
export function iconButton(label: string, name: IconName, click: () => void) {
  const button = document.createElement('button')
  button.type = 'button'
  button.className = 'icon'
  button.onclick = click
  // Keep the editor's selection and widget stable until the click lands.
  button.onmousedown = (event) => event.preventDefault()
  relabel(button, label, name)
  return button
}

// A button with its label written out, inside a block.
export function action(label: string, click: () => void) {
  const button = document.createElement('button')
  button.type = 'button'
  button.textContent = label
  button.className = 'fr-action'
  button.onclick = click
  return button
}

/** Why a file does not show. The subject is what its tools call it. */
export const tooLarge = (subject: string) => new Error(`This ${subject} is too large to show.`)
export const unavailable = (subject: string) => new Error(`This ${subject} is unavailable.`)

/** Takes the place of what could not be drawn. */
export function showError(host: HTMLElement, err: unknown) {
  const message = document.createElement('span')
  message.className = 'fr-error'
  message.role = 'status'
  message.textContent = errorMessage(err)
  host.replaceChildren(message)
}

// Shows for a moment that the text was copied.
export function copyButton(subject: string, text: () => string, onError: (message: string) => void) {
  const label = 'Copy ' + subject
  let timer = 0
  const button = iconButton(label, 'copy', async () => {
    if (!(await copyText(text(), onError)) || !button.isConnected) return
    relabel(button, 'Copied', 'check')
    window.clearTimeout(timer)
    timer = window.setTimeout(() => {
      if (button.isConnected) relabel(button, label, 'copy')
    }, 1500)
  })
  return button
}

/**
 * Opens a file or a note, whose name shows nowhere else, and downloads it. One that can be
 * expanded opens over the note instead.
 */
export function fileButtons(
  name: string,
  open?: () => void,
  download?: () => void,
  expand?: { subject: string; act: () => void },
) {
  const buttons: HTMLElement[] = []
  if (expand) buttons.push(iconButton('Expand ' + expand.subject, 'maximize', expand.act))
  else if (open) buttons.push(iconButton(`Open original (${name})`, 'open', open))
  if (download) buttons.push(iconButton('Download', 'download', download))
  return buttons
}

interface BlockActions {
  comment?: () => void
  /** Takes a picture to the chat. */
  chat?: () => void
  /** The same for a part of it, which gets a frame first. */
  frame?: () => void
  // Shows a link instead of what is in the file.
  asLink?: () => void
  primary?: HTMLElement[]
  draw?: () => void
  edit?: () => void
  editing?: boolean
}

// A single order and pointer/focus policy for every block, in a note and in the
// chat. The table editor refines the comment target once the grid is ready for
// interaction.
export function blockTools(
  subject: string,
  { comment, chat, frame, asLink, primary = [], draw, edit, editing }: BlockActions,
) {
  const tools = document.createElement('span')
  tools.className = 'fr-block-tools'
  tools.setAttribute('role', 'group')
  tools.setAttribute('aria-label', subject[0].toUpperCase() + subject.slice(1) + ' actions')
  if (comment) {
    const button = iconButton('Comment on ' + subject, 'comment', comment)
    button.classList.add('fr-comment')
    tools.append(button)
  }
  if (chat) {
    const button = iconButton('Add to chat', 'chat', chat)
    button.classList.add('fr-chat')
    tools.append(button)
  }
  if (frame) {
    const button = iconButton('Frame a part for the chat', 'frame', frame)
    button.classList.add('fr-frame-part')
    tools.append(button)
  }
  if (asLink) tools.append(iconButton('Show as link', 'link', asLink))
  tools.append(...primary)
  if (draw) {
    const button = iconButton('Edit image', 'draw', draw)
    button.classList.add('fr-draw')
    tools.append(button)
  }
  // A picture has little room, so its source opens from the right-click menu.
  if (edit && (!/^(?:image|video)$/.test(subject) || editing)) {
    const button = iconButton(editing ? 'Hide source' : 'Show source', 'source', edit)
    button.classList.add('fr-source')
    button.setAttribute('aria-expanded', String(!!editing))
    tools.append(button)
  }
  return tools
}

/** Shows the tools of a block, with these buttons between the ones that all blocks have. */
export type ShowTools = (subject: string, ...buttons: HTMLElement[]) => void

/**
 * Shows the tools of a file or a note while the mouse is over it. One that another block shows
 * has them in its own corner.
 */
export function showTools(
  host: HTMLElement,
  show: ShowTools | undefined,
  subject: string,
  buttons: HTMLElement[],
) {
  if (show) return show(subject, ...buttons)
  host.querySelector(':scope > .fr-block-tools')?.remove()
  host.prepend(blockTools(subject, { primary: buttons }))
}
