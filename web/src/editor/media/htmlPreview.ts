import { htmlLimit } from '../../markdown/htmlLimit'
import { home } from '../../vault/address'
import { tooLarge } from '../parts/blockTools'
import './htmlPreview.css'

// Parse the wrapper in an inert document. Never adopt this iframe or copy its
// attributes (especially src, sandbox, style or event handlers) to the page.
function wrapper(raw: string) {
  if (raw.length > htmlLimit || !/^\s*<iframe\s/i.test(raw) || !/<\/iframe\s*>\s*$/i.test(raw)) return
  const template = document.createElement('template')
  template.innerHTML = raw.trim()
  const frame = template.content.firstChild
  if (frame instanceof HTMLIFrameElement && !frame.nextSibling && frame.hasAttribute('srcdoc')) return frame
}

function theme() {
  const style = getComputedStyle(document.documentElement)
  return {
    'color-scheme': style.colorScheme,
    'font-family': style.fontFamily,
    'font-size': style.fontSize,
    '--folio-bg': style.getPropertyValue('--bg'),
    '--folio-fg': style.getPropertyValue('--fg'),
    '--folio-accent': style.getPropertyValue('--accent'),
    '--folio-line': style.getPropertyValue('--line'),
    '--folio-raised': style.getPropertyValue('--raised'),
    '--folio-hover': style.getPropertyValue('--hover'),
    '--folio-tint': style.getPropertyValue('--tint'),
  }
}

// One root observer, no list retaining disconnected editor or chat previews.
const channels = new WeakMap<HTMLIFrameElement, MessagePort>()
let watchingTheme = false

function syncTheme() {
  const palette = theme()
  for (const preview of document.querySelectorAll<HTMLIFrameElement>('iframe.fr-html-preview'))
    channels.get(preview)?.postMessage(palette)
}

type ConnectData = () => MessagePort | undefined

// The HTML that the owner clicked or typed in last, with the port for its data, until they work
// outside of it. HTML can take the focus on its own, but it can't click or type in itself.
let used: { frame: HTMLIFrameElement; data?: MessagePort } | undefined
function leave() {
  used = undefined
}

/** Whether the owner works in the HTML that got this port. */
export const isUsed = (data: MessagePort) => used?.data === data && document.activeElement === used.frame

function connect(
  frame: HTMLIFrameElement,
  folioHTML: string,
  connectData: ConnectData | undefined,
  answers: boolean,
) {
  const target = frame.contentWindow
  if (!target) return
  if (!watchingTheme) {
    new MutationObserver(syncTheme).observe(document.documentElement, { attributeFilter: ['data-theme'] })
    watchingTheme = true
  }

  // Keep measurement, source gestures and note data on separate ports.
  const { port1, port2 } = new MessageChannel()
  channels.set(frame, port1)
  const auto = !frame.style.height
  if (auto) {
    port1.onmessage = ({ data }) => {
      if (!Number.isSafeInteger(data) || data < 0) return
      frame.style.setProperty('--fr-content-height', `${Math.min(data, 16384)}px`)
      frame.classList.remove('fr-measuring')
    }
  }
  // What the owner does has its own send-only capability in the bootstrap, never
  // shared with the measurement or theme callbacks in the untrusted document.
  const gesture = new MessageChannel()
  gesture.port1.onmessage = ({ data: what }) => {
    if (what === 'used') {
      used = { frame, data }
      // The window gets the focus back when it leaves the frame.
      window.addEventListener('focus', leave, { once: true })
    } else if (document.activeElement === frame && navigator.userActivation.isActive)
      frame.dispatchEvent(new Event('folio-edit-source'))
  }
  const ports = [port2, gesture.port2]
  const data = connectData?.()
  if (data) ports.push(data)
  target.postMessage({ folioHTML, theme: theme(), auto, answers }, '*', ports)
}

// /embed.html has its own restrictive CSP. A srcdoc/blob frame would instead
// inherit the application's CSP. The opaque sandbox origin requires '*'; only
// send to this exact window on its first load, never again after navigation.
export function htmlPreview(source: string, connectData?: ConnectData, answers = false) {
  const frame = document.createElement('iframe')
  frame.title = 'Interactive HTML preview'
  // Until the page says how high it is.
  frame.className = 'fr-html-preview fr-measuring'
  frame.sandbox.add('allow-scripts')
  frame.referrerPolicy = 'no-referrer'
  frame.src = home + 'embed.html'
  const folioHTML = source.length > htmlLimit ? tooLarge('page').message : source
  frame.addEventListener('load', () => connect(frame, folioHTML, connectData, answers), { once: true })
  return frame
}

/** HTML in which the owner sets the answer to a question. It gets no data, and can only say what is set. */
export function answerView(source: string, set: (text: string) => void) {
  const connect = () => {
    const { port1, port2 } = new MessageChannel()
    port1.onmessage = ({ data }) => {
      if (typeof data === 'string' && data.length <= 16_384) set(data.trim())
    }
    return port2
  }
  return htmlPreview(source, connect, true)
}

export function iframePreview(raw: string, connectData?: ConnectData) {
  const original = wrapper(raw)
  if (!original) return
  const frame = htmlPreview(original.getAttribute('srcdoc')!, connectData)
  if (original.title) frame.title = original.title
  for (const key of ['width', 'height'] as const) {
    const size = original.getAttribute(key)
    if (!size || !/^\d{1,4}$/.test(size)) continue
    frame.style[key] = `${Number(size)}px`
    if (key === 'width') frame.classList.add('fr-has-width')
    else frame.classList.remove('fr-measuring')
  }
  return frame
}
