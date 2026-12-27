import DOMPurify from 'dompurify'

// No active SVG, external references, stylesheet, SMIL, use or foreignObject.
// The result is never mounted in the page, only decoded in an image context.
const svgTags =
  'svg g defs desc title path rect circle ellipse polyline polygon line text tspan marker linearGradient radialGradient stop clipPath'.split(
    ' ',
  )
const svgAttrs = (
  'xmlns id viewBox width height preserveAspectRatio transform x y x1 y1 x2 y2 cx cy r rx ry dx dy d points ' +
  'fill fill-opacity fill-rule clip-rule clip-path stroke stroke-width stroke-dasharray stroke-dashoffset stroke-linecap stroke-linejoin stroke-miterlimit stroke-opacity ' +
  'opacity color font-family font-size font-weight font-style text-anchor dominant-baseline text-decoration letter-spacing xml:space ' +
  'marker-start marker-mid marker-end markerWidth markerHeight refX refY orient offset stop-color stop-opacity gradientUnits gradientTransform'
).split(' ')

/** The largest SVG that shows. Each one is checked and cleaned first. */
export const largestSvg = 768 * 1024

/** An SVG without anything that could run or load something. It is for an image only. */
export function cleanSvg(source: string) {
  if (source.length > largestSvg) throw new Error('SVG is too large to preview')
  let elements = 0
  for (let i = 0; i < source.length; i++) {
    if (source[i] === '<' && ++elements > 6000) throw new Error('SVG is too complex to preview')
  }
  const template = document.createElement('template')
  template.innerHTML = source
  const fragment = DOMPurify.sanitize(template.content, {
    ALLOWED_TAGS: svgTags,
    ALLOWED_ATTR: svgAttrs,
    ALLOW_DATA_ATTR: false,
    ALLOW_ARIA_ATTR: false,
    RETURN_DOM_FRAGMENT: true,
  })
  const svg = fragment?.firstElementChild
  if (!(svg instanceof SVGSVGElement)) throw new Error('Cannot preview this SVG')
  for (const node of [svg, ...svg.querySelectorAll('*')]) {
    for (const attr of Array.from(node.attributes)) {
      if (/[\\/]|url\s*\(/i.test(attr.value) && !/^url\(#[\w.-]+\)$/.test(attr.value)) {
        node.removeAttribute(attr.name)
      }
    }
  }
  svg.setAttribute('xmlns', 'http://www.w3.org/2000/svg')
  return new XMLSerializer().serializeToString(svg)
}

export function svgImage(source: string, signal: AbortSignal) {
  signal.throwIfAborted()
  const url = URL.createObjectURL(new Blob([cleanSvg(source)], { type: 'image/svg+xml' }))
  signal.addEventListener('abort', () => URL.revokeObjectURL(url), { once: true })
  return url
}
