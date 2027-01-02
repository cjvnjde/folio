import { __iconData as alignCenter } from 'lucide-react/icons/text-align-center'
import { __iconData as alignLeft } from 'lucide-react/icons/text-align-start'
import { __iconData as alignRight } from 'lucide-react/icons/text-align-end'
import { __iconData as arrowDown } from 'lucide-react/icons/arrow-down'
import { __iconData as arrowLeft } from 'lucide-react/icons/arrow-left'
import { __iconData as arrowRight } from 'lucide-react/icons/arrow-right'
import { __iconData as exchange } from 'lucide-react/icons/arrow-right-left'
import { __iconData as arrowUp } from 'lucide-react/icons/arrow-up'
import { __iconData as rowAbove } from 'lucide-react/icons/between-horizontal-start'
import { __iconData as rowBelow } from 'lucide-react/icons/between-horizontal-end'
import { __iconData as columnLeft } from 'lucide-react/icons/between-vertical-start'
import { __iconData as columnRight } from 'lucide-react/icons/between-vertical-end'
import { __iconData as chart } from 'lucide-react/icons/chart-column'
import { __iconData as check } from 'lucide-react/icons/check'
import { __iconData as chevronLeft } from 'lucide-react/icons/chevron-left'
import { __iconData as chevronRight } from 'lucide-react/icons/chevron-right'
import { __iconData as code } from 'lucide-react/icons/code'
import { __iconData as copy } from 'lucide-react/icons/copy'
import { __iconData as file } from 'lucide-react/icons/file'
import { __iconData as fileCode } from 'lucide-react/icons/file-code'
import { __iconData as note } from 'lucide-react/icons/file-text'
import { __iconData as fit } from 'lucide-react/icons/arrows-to-axis-dashed-vertical'
import { __iconData as download } from 'lucide-react/icons/download'
import { __iconData as open } from 'lucide-react/icons/external-link'
import { __iconData as film } from 'lucide-react/icons/film'
import { __iconData as fitAll } from 'lucide-react/icons/fullscreen'
import { __iconData as globe } from 'lucide-react/icons/globe'
import { __iconData as hash } from 'lucide-react/icons/hash'
import { __iconData as heading } from 'lucide-react/icons/letter-h'
import { __iconData as heading1 } from 'lucide-react/icons/heading-1'
import { __iconData as heading2 } from 'lucide-react/icons/heading-2'
import { __iconData as heading3 } from 'lucide-react/icons/heading-3'
import { __iconData as image } from 'lucide-react/icons/image'
import { __iconData as info } from 'lucide-react/icons/info'
import { __iconData as lightbulb } from 'lucide-react/icons/lightbulb'
import { __iconData as link } from 'lucide-react/icons/link'
import { __iconData as bullets } from 'lucide-react/icons/list'
import { __iconData as checklist } from 'lucide-react/icons/list-checks'
import { __iconData as collapsible } from 'lucide-react/icons/list-collapse'
import { __iconData as filter } from 'lucide-react/icons/list-filter'
import { __iconData as numbers } from 'lucide-react/icons/list-ordered'
import { __iconData as maximize } from 'lucide-react/icons/maximize-2'
import { __iconData as chat } from 'lucide-react/icons/message-circle'
import { __iconData as important } from 'lucide-react/icons/message-square-exclamation-point'
import { __iconData as comment } from 'lucide-react/icons/message-square-text'
import { __iconData as minimize } from 'lucide-react/icons/minimize-2'
import { __iconData as divider } from 'lucide-react/icons/minus'
import { __iconData as caution } from 'lucide-react/icons/octagon-exclamation-point'
import { __iconData as microphone } from 'lucide-react/icons/mic'
import { __iconData as paperclip } from 'lucide-react/icons/paperclip'
import { __iconData as draw } from 'lucide-react/icons/pen-line'
import { __iconData as play } from 'lucide-react/icons/play'
import { __iconData as plug } from 'lucide-react/icons/plug'
import { __iconData as plus } from 'lucide-react/icons/plus'
import { __iconData as quote } from 'lucide-react/icons/quote'
import { __iconData as radical } from 'lucide-react/icons/radical'
import { __iconData as shapes } from 'lucide-react/icons/shapes'
import { __iconData as sheet } from 'lucide-react/icons/sheet'
import { __iconData as sigma } from 'lucide-react/icons/sigma'
import { __iconData as sliders } from 'lucide-react/icons/sliders-horizontal'
import { __iconData as smile } from 'lucide-react/icons/face-slightly-smiling'
import { __iconData as source } from 'lucide-react/icons/code-xml'
import { __iconData as sparkles } from 'lucide-react/icons/sparkles'
import { __iconData as frame } from 'lucide-react/icons/square-dashed-mouse-pointer'
import { __iconData as codeBlock } from 'lucide-react/icons/square-code'
import { __iconData as fold } from 'lucide-react/icons/arrows-to-axis-dashed-horizontal'
import { __iconData as footnote } from 'lucide-react/icons/superscript'
import { __iconData as table } from 'lucide-react/icons/table-2'
import { __iconData as template } from 'lucide-react/icons/layout-template'
import { __iconData as trash } from 'lucide-react/icons/trash'
import { __iconData as unfold } from 'lucide-react/icons/arrows-from-axis-dashed-horizontal'
import { __iconData as warning } from 'lucide-react/icons/triangle-exclamation-point'
import { __iconData as type } from 'lucide-react/icons/type'
import { __iconData as workflow } from 'lucide-react/icons/workflow'
import { __iconData as close } from 'lucide-react/icons/x'
import { __iconData as zoomIn } from 'lucide-react/icons/zoom-in'
import type { LucideIconData, LucideIconNode } from 'lucide-react/types'

// The package exports the shape of each icon next to its component, but only
// has types for the component. They all share one declaration file. Files that
// just rename an icon, such as trash-2, don't have the shape.
declare module 'lucide-react/icons/info' {
  export const __iconData: LucideIconData
}

// The same icons as in the React menus, for what the editor draws itself.
export const icons = {
  alignCenter,
  alignLeft,
  alignRight,
  arrowDown,
  arrowLeft,
  arrowRight,
  arrowUp,
  bullets,
  caution,
  chart,
  chat,
  check,
  checklist,
  chevronLeft,
  chevronRight,
  close,
  code,
  codeBlock,
  collapsible,
  columnLeft,
  columnRight,
  comment,
  copy,
  divider,
  download,
  draw,
  exchange,
  file,
  fileCode,
  film,
  filter,
  fit,
  fitAll,
  fold,
  footnote,
  frame,
  globe,
  hash,
  heading,
  heading1,
  heading2,
  heading3,
  image,
  important,
  info,
  lightbulb,
  link,
  maximize,
  microphone,
  minimize,
  note,
  numbers,
  open,
  paperclip,
  play,
  plug,
  plus,
  quote,
  radical,
  rowAbove,
  rowBelow,
  shapes,
  sheet,
  sigma,
  sliders,
  smile,
  source,
  sparkles,
  table,
  template,
  trash,
  type,
  unfold,
  warning,
  workflow,
  zoomIn,
}
export type IconName = keyof typeof icons

function shape(name: string, attributes: Record<string, unknown>, children: readonly LucideIconNode[] = []) {
  const element = document.createElementNS('http://www.w3.org/2000/svg', name)
  for (const [key, value] of Object.entries(attributes))
    if (key !== 'key') element.setAttribute(key, String(value))
  for (const [child, props, inner] of children) element.append(shape(child, props, inner))
  return element
}

export function icon(name: IconName) {
  return shape(
    'svg',
    {
      viewBox: '0 0 24 24',
      width: 17,
      height: 17,
      fill: 'none',
      stroke: 'currentColor',
      'stroke-width': 1.75,
      'stroke-linecap': 'round',
      'stroke-linejoin': 'round',
      'aria-hidden': true,
    },
    icons[name].node,
  )
}
