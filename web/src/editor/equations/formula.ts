import DOMPurify from 'dompurify'
import { hasGap } from './equation'

/** Shows a formula that KaTeX turned into HTML. */
export async function formula(host: HTMLElement, html: string, signal: AbortSignal) {
  // The font bundle is only needed on pages with formulas.
  await import('katex/dist/katex.min.css')
  signal.throwIfAborted()
  // KaTeX generates its own trusted presentation styles (trust:false). No
  // note-authored HTML goes through this broader math/graphics profile.
  const math = DOMPurify.sanitize(html, {
    USE_PROFILES: { html: true, mathMl: true, svg: true },
    RETURN_DOM_FRAGMENT: true,
    FORBID_TAGS: ['a', 'style', 'img', 'video', 'audio', 'image', 'use', 'foreignObject'],
    FORBID_ATTR: ['href', 'xlink:href', 'src', 'srcset'],
  })
  if (!math) throw new Error('Cannot display this formula')
  // An equation can be left unfinished. The boxes of what is missing are faint.
  // KaTeX puts the LaTeX into the HTML as well.
  if (hasGap(html))
    for (const symbol of math.querySelectorAll('.mord'))
      if (symbol.textContent === '□' && !symbol.childElementCount) symbol.classList.add('is-missing')
  host.replaceChildren(math)
  const formula = host.firstElementChild
  if (!(formula instanceof HTMLElement) || !host.classList.contains('fr-body')) return
  // Measure unscaled KaTeX, including changes when its fonts finish loading.
  // Transforming it doesn't change either observed layout box.
  const observer = new ResizeObserver(() => {
    if (!host.parentElement?.classList.contains('fr-sized')) return
    const scale = Math.min(host.clientWidth / formula.offsetWidth, host.clientHeight / formula.offsetHeight)
    if (Number.isFinite(scale)) formula.style.setProperty('--fr-scale', String(scale))
  })
  observer.observe(host)
  observer.observe(formula)
  signal.addEventListener('abort', () => observer.disconnect(), { once: true })
}
