import './htmlPreview.css'

export const htmlLimit = 2 * 1024 * 1024

// Parse the wrapper in an inert document. Never adopt this iframe or copy its
// attributes (especially src, sandbox, style or event handlers) to the page.
function wrapper(raw: string) {
  if (raw.length > htmlLimit || !/^\s*<iframe\s/i.test(raw) || !/<\/iframe\s*>\s*$/i.test(raw)) return
  const template = document.createElement('template')
  template.innerHTML = raw.trim()
  const frame = template.content.firstChild
  if (frame instanceof HTMLIFrameElement && !frame.nextSibling && frame.hasAttribute('srcdoc')) return frame
}

export function iframeSource(raw: string) {
  return wrapper(raw)?.getAttribute('srcdoc') ?? undefined
}

// /embed.html has its own restrictive CSP. A srcdoc/blob frame would instead
// inherit the application's CSP. The opaque sandbox origin requires '*'; only
// send to this exact window on its first load, never again after navigation.
export function htmlPreview(source: string) {
  const frame = document.createElement('iframe')
  frame.title = 'Interactive HTML preview'
  frame.className = 'fr-html-preview'
  frame.sandbox.add('allow-scripts')
  frame.referrerPolicy = 'no-referrer'
  frame.src = '/embed.html'
  const folioHTML = source.length > htmlLimit ? 'HTML is too large to preview' : source
  frame.addEventListener('load', () => frame.contentWindow?.postMessage({ folioHTML }, '*'), { once: true })
  return frame
}

export function iframePreview(raw: string) {
  const original = wrapper(raw)
  if (!original) return
  const frame = htmlPreview(original.getAttribute('srcdoc')!)
  if (original.title) frame.title = original.title
  for (const key of ['width', 'height'] as const) {
    const size = original.getAttribute(key)
    if (size && /^\d{1,4}$/.test(size)) frame.style[key] = `${Number(size)}px`
  }
  return frame
}
