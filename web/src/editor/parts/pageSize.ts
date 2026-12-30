import type { EditorView } from '@codemirror/view'

// The height of the bar that floats over the top of the note.
export const barSpace = (view: EditorView) =>
  parseFloat(getComputedStyle(view.dom).getPropertyValue('--bar-space')) || 0

function readSize(view: EditorView, heading: HTMLElement) {
  const scroller = view.scrollDOM,
    body = view.contentDOM
  const left = body.offsetLeft
  const width = body.offsetWidth
  const style = getComputedStyle(scroller)
  const reserve = parseFloat(style.paddingRight)
  const rail = body.closest('.document-area')?.querySelector('.ai-margin')
  const right = rail
    ? rail.getBoundingClientRect().left - scroller.getBoundingClientRect().left - 16
    : scroller.clientWidth - reserve
  // A margin thread changes the available space, and the comments
  // sidebar also changes the scroller itself. Keep the same canvas in
  // both cases and let the individual block scroll when necessary.
  const panel = scroller.closest('.workspace')?.querySelector<HTMLElement>(':scope > .review-panel')
  const panelStyle = panel && getComputedStyle(panel)
  const panelWidth =
    panel && panelStyle && panelStyle.position === 'static'
      ? panel.offsetWidth + parseFloat(panelStyle.marginRight)
      : 0
  const edge = parseFloat(style.paddingLeft) + parseFloat(style.getPropertyValue('--ed-gutter'))
  const inset = Math.max(0, left - edge)
  return {
    left,
    // None where it floats over the note and hides again.
    scrollbar: scroller.offsetWidth - scroller.clientWidth,
    // What the editor's CSS lays out blocks and pictures with.
    variables: {
      '--ed-full': Math.min(8192, Math.max(width, scroller.clientWidth + panelWidth - 2 * edge)),
      '--ed-text': width,
      '--ed-inset': inset,
      '--ed-visible': Math.max(width + inset, right - edge),
      '--ed-margin': edge,
      // A gallery goes past the page's margins, up to its edges or the comments.
      '--ed-bleed': rail ? right : scroller.clientWidth,
      '--ed-title-height': heading.offsetHeight,
    },
  }
}

// Keeps the page's measurements in CSS, and the heading in line with the text. The
// heading is a sibling of the editable content and scrolls with it, without
// putting synthetic offsets into the document, selections or undo history.
export function followPageSize(view: EditorView, heading: HTMLElement) {
  const page = view.dom.closest<HTMLElement>('.page')
  let lastLeft: string | undefined
  let lastWidth: string | undefined
  let lastScrollbar: string | undefined
  const lastVars = new Map<string, string>()
  const size = {
    read: () => readSize(view, heading),
    write({ left, scrollbar, variables }: ReturnType<typeof readSize>) {
      const nextScrollbar = `${scrollbar}px`
      if (nextScrollbar !== lastScrollbar) {
        lastScrollbar = nextScrollbar
        page?.style.setProperty('--scrollbar', nextScrollbar)
      }
      for (const [name, value] of Object.entries(variables)) {
        const next = `${value}px`
        if (lastVars.get(name) !== next) {
          lastVars.set(name, next)
          view.scrollDOM.style.setProperty(name, next)
        }
      }
      const nextLeft = `${left}px`
      if (nextLeft !== lastLeft) {
        lastLeft = nextLeft
        heading.style.left = nextLeft
      }
      const nextWidth = `${variables['--ed-text']}px`
      if (nextWidth !== lastWidth) {
        lastWidth = nextWidth
        heading.style.width = nextWidth
      }
    },
  }
  // While a panel slides in, the page has another size in each frame. This comes before the
  // frame shows. Measured for the next one, the heading would swing beside the text.
  const follow = () => size.write(size.read())
  follow()
  const resize = new ResizeObserver(follow)
  for (const element of [heading, view.contentDOM, view.scrollDOM]) resize.observe(element)
  const rail = new MutationObserver(() => view.requestMeasure(size))
  const layer = view.dom.closest('.document-area')?.querySelector('.ai-layer')
  if (layer) rail.observe(layer, { childList: true })
  return () => {
    rail.disconnect()
    resize.disconnect()
    page?.style.removeProperty('--scrollbar')
  }
}
