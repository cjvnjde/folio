import { useEffect, useRef, useState, type RefObject } from 'react'
import { Popover } from '@base-ui/react/popover'
import { Tooltip } from '@base-ui/react/tooltip'
import { Check } from 'lucide-react'
import { formatModelLabel, providerNameOf, splitModelRef } from '../lib/modelName'
import { BackCloses } from '../ui/BackCloses'
import { whileResting } from '../ui/rest'
import { ContextDetails, ContextRing, useContextUsage } from './ContextIndicator'
import type { PromptDraft } from './drafts'
import { modelInUse } from './models'
import { effortChoices, modelChoices } from './promptChoices'
import type { Surface } from './types'

interface Props extends Surface {
  /** Where the popover opens, and who gets the focus after it. */
  menu: { side?: 'top' | 'bottom'; refocus?: () => void; onOpenChange?: (open: boolean) => void }
}

/**
 * Quiet unified header trigger for the active model, thinking effort, and context window.
 * Shows only the model name (plus a compact effort badge when overridden, and an inline
 * context ring once usage reaches 15%), opening one popover for all three.
 */
export function ModelMenus({ book, page, doc, options, menu }: Props) {
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState<'compact' | 'handoff' | null>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)

  const { ai } = options.session
  const { prompt } = page.drafts
  const use = modelInUse(options, prompt)
  const usage = useContextUsage({ page, options })
  if (!ai.configured || !use.model) return null

  const choose = (values: Partial<PromptDraft>) => book.prompt(doc.id, values)
  const { providerId, model } = splitModelRef(use.model)
  const multi = (ai.providers?.length ?? 0) > 1
  const providerPrefix = multi || providerId ? `${providerNameOf(providerId, ai.providers)} · ` : ''
  // The provider goes first where there is little room.
  const name = model.lastIndexOf('/') + 1
  const fullModel = formatModelLabel(use.model, ai.providers)
  const effortLabel = use.levels.length ? (use.effort ?? 'Default') : undefined
  const tooltipText = [fullModel, effortLabel, usage?.showRing && usage.summaryText]
    .filter(Boolean)
    .join(' · ')
  const triggerClass = ['ai-menu-trigger', 'ai-model-trigger', usage?.showRing && usage.warm && 'is-warm']
    .filter(Boolean)
    .join(' ')

  function toggle(next: boolean) {
    if (busy && !next) return
    setOpen(next)
    menu.onOpenChange?.(next)
    if (!next) menu.refocus?.()
  }

  function closeNow() {
    setOpen(false)
    menu.onOpenChange?.(false)
    menu.refocus?.()
  }

  const models = modelChoices(ai, use, prompt, choose)
  const efforts = effortChoices(use, choose)

  return (
    <div className="ai-models">
      <Popover.Root open={open} onOpenChange={toggle}>
        <Popover.Trigger
          ref={triggerRef}
          className={triggerClass}
          aria-label={
            usage?.showRing
              ? `Model and context: ${fullModel}, ${usage.summaryText}`
              : `Change model (${fullModel})`
          }
        >
          {usage?.showRing && <ContextRing clampedPct={usage.clampedPct} warm={usage.warm} />}
          <span className="ai-provider">{providerPrefix + model.slice(0, name)}</span>
          <span className="ai-model-name">{model.slice(name)}</span>
          {use.chosenEffort && <span className="ai-effort-badge">{use.chosenEffort}</span>}
        </Popover.Trigger>
        <Popover.Portal>
          <Popover.Positioner
            className="ai-menu-anchor"
            side={menu.side ?? 'bottom'}
            align="end"
            sideOffset={6}
            collisionPadding={8}
          >
            <Popover.Popup className="menu ai-model-menu" aria-label="Model, effort, and context">
              <div className="ai-pop-sec">Model</div>
              <div className="ai-model-list" role="group" aria-label="Change model">
                {models.map(({ label, hint, selected, choose: pick }) => (
                  <button
                    key={label}
                    type="button"
                    className="ai-pop-item"
                    aria-pressed={selected || undefined}
                    onClick={() => {
                      pick()
                      toggle(false)
                    }}
                  >
                    <span>{label}</span>
                    {hint && <small>{hint}</small>}
                    {selected && <Check className="ml-auto" size={15} />}
                  </button>
                ))}
              </div>
              {!!use.levels.length && (
                <>
                  <div className="ai-context-sep" />
                  <div className="ai-pop-sec">Effort</div>
                  <div className="ai-effort-row" role="group" aria-label="Change effort">
                    {efforts.map(({ label, hint, selected, choose: pick }) => (
                      <button
                        key={label}
                        type="button"
                        aria-pressed={selected}
                        title={hint ? `Default (${hint})` : undefined}
                        onClick={pick}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </>
              )}
              {usage && (
                <>
                  <div className="ai-context-sep" />
                  <ContextDetails {...{ book, page, doc, options, usage, busy, setBusy }} close={closeNow} />
                </>
              )}
              <BackCloses />
            </Popover.Popup>
          </Popover.Positioner>
        </Popover.Portal>
      </Popover.Root>
      <ModelTip button={triggerRef} side={menu.side ?? 'bottom'} text={tooltipText} hidden={open} />
    </div>
  )
}

/** Says all of what the button has room for only in part, while the mouse rests on it or a key brought the focus. */
function ModelTip({
  button,
  side,
  text,
  hidden,
}: {
  button: RefObject<HTMLButtonElement | null>
  side: 'top' | 'bottom'
  text: string
  hidden: boolean
}) {
  const [open, setOpen] = useState(false)
  useEffect(() => {
    const element = button.current!
    const ends = new AbortController()
    const { signal } = ends
    const close = () => setOpen(false)
    whileResting(
      element,
      (_at, shown) => {
        setOpen(true)
        shown.addEventListener('abort', close, { once: true })
      },
      signal,
    )
    // A tap focuses it too. What shows up then could move the page away under the finger.
    element.addEventListener('focus', () => element.matches(':focus-visible') && setOpen(true), { signal })
    element.addEventListener('blur', close, { signal })
    return () => ends.abort()
  }, [button])
  return (
    <Tooltip.Root open={open && !hidden} disableHoverablePopup>
      <Tooltip.Portal>
        <Tooltip.Positioner
          className="ai-menu-anchor"
          anchor={button}
          side={side}
          align="end"
          sideOffset={6}
          collisionPadding={8}
        >
          <Tooltip.Popup className="ai-context-tooltip" role="tooltip">
            {text}
          </Tooltip.Popup>
        </Tooltip.Positioner>
      </Tooltip.Portal>
    </Tooltip.Root>
  )
}
