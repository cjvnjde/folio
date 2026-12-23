import { StateEffect, StateField, type Facet } from '@codemirror/state'
import { showTooltip, type Tooltip } from '@codemirror/view'
import type { Span } from './gallery'
import './toolbar.css'

/**
 * The toolbar of something that is open for editing. The part that edits it shows the
 * toolbar once it is there, and it goes away when that closes.
 */
export function toolbarFor(opened: Facet<Span | null, Span | null>) {
  const show = StateEffect.define<Tooltip>()
  const field = StateField.define<Tooltip | null>({
    create: () => null,
    update(value, tr) {
      for (const effect of tr.effects) if (effect.is(show)) value = effect.value
      const open = value && tr.state.facet(opened)
      if (!open) return null
      return value!.pos === open.from ? value : { ...value!, pos: open.from }
    },
    provide: (field) => showTooltip.from(field),
  })
  return { show, field }
}
