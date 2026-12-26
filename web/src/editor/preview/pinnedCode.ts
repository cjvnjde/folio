import { syntaxTree } from '@codemirror/language'
import { ViewPlugin } from '@codemirror/view'
import { enclosing } from '../../markdown/nodes'
import { blockTools } from '../parts/blockTools'
import { passage } from '../text/buffer'
import { barSpace } from '../parts/pageSize'
import { touchesSelection } from './previewRanges'
import type { EditorProps } from '../types'

// The comment button of a long block of code whose first line is out of sight.
// CodeMirror can recycle that line while the rest of the code is on screen, so
// the button is a single one of its own. The toolbars of other blocks stick
// inside their frame in CSS.
export function pinnedCodeComment(props: () => EditorProps) {
  return ViewPlugin.define((view) => {
    const touch = matchMedia('(hover: none)')
    const top = () => barSpace(view) + 2

    // The code that is under the bar at the top.
    function current() {
      if (props().source) return null
      const at = view.lineBlockAtHeight(
        view.scrollDOM.getBoundingClientRect().top + top() - view.documentTop,
      ).from
      const { node } = view.domAtPos(at)
      const line = (node instanceof Element ? node : node.parentElement)?.closest('.folio-code-line')
      if (!line || line.classList.contains('folio-code-head') || line.classList.contains('folio-code-tail'))
        return null
      const code = enclosing(syntaxTree(view.state).resolveInner(at, 1), (name) => name === 'FencedCode')
      // Without a pointer to hover with, only the code in use shows its actions.
      return code && (!touch.matches || touchesSelection(view.state, code.from, code.to)) ? code : null
    }

    const button = blockTools('code', {
      comment: () => {
        const code = current()
        if (code) props().onMediaComment(passage(view.state, code.from, code.to), false)
      },
    })
    button.classList.add('folio-pinned-comment')
    button.hidden = true
    view.dom.append(button)

    let frame = 0
    function position() {
      frame = 0
      if (!view.dom.isConnected) return
      button.hidden = !current()
      if (button.hidden) return
      const { offsetLeft, clientWidth } = view.contentDOM
      button.style.left = `${offsetLeft + clientWidth - button.offsetWidth - 16}px`
      button.style.top = `${view.scrollDOM.offsetTop + top()}px`
    }
    const pin = () => {
      if (!frame) frame = requestAnimationFrame(position)
    }
    const resize = new ResizeObserver(pin)
    resize.observe(view.contentDOM)
    view.scrollDOM.addEventListener('scroll', pin, { passive: true })
    return {
      update({ selectionSet }) {
        if (selectionSet) pin()
      },
      destroy() {
        button.remove()
        resize.disconnect()
        view.scrollDOM.removeEventListener('scroll', pin)
        cancelAnimationFrame(frame)
      },
    }
  })
}
