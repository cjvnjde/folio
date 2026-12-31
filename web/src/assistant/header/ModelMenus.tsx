import { useRef, useState, type MouseEvent } from 'react'
import { Popover } from '@base-ui/react/popover'
import { Toggle } from '@base-ui/react/toggle'
import { ToggleGroup } from '@base-ui/react/toggle-group'
import { Check, LoaderCircle } from 'lucide-react'
import { arrowKeys } from '../../editor/parts/ViewMenu'
import { formatModelLabel, providerNameOf, splitModelRef } from '../../lib/modelName'
import { BackCloses } from '../../ui/BackCloses'
import { isLeft } from '../../ui/takeFocus'
import { useKeyboardOpen } from '../../ui/typing'
import { ContextDetails, ContextRing, summaryNames, useContextUsage } from './ContextIndicator'
import type { PromptDraft } from '../message/drafts'
import { modelInUse } from '../state/models'
import { ModelTip } from './ModelTip'
import { effortChoices, modelChoices } from '../field/promptChoices'
import type { Surface } from '../state/types'

interface Props extends Surface {
  /** Where the popover opens, and who gets the focus after it. */
  menu: { side?: 'top' | 'bottom'; refocus?: () => void; onOpenChange?: (open: boolean) => void }
}

/**
 * Quiet unified header trigger for the active model, thinking effort, and context window.
 * Shows only the model name (after its provider if several have models, plus a compact effort
 * badge when overridden, and an inline context ring once usage reaches 15%), opening one
 * popover for all three.
 */
export function ModelMenus({ book, page, doc, options, menu }: Props) {
  const [open, setOpen] = useState(false)
  const triggerRef = useRef<HTMLButtonElement>(null)
  // As with the menus of the chat (see Popup), a touch keyboard stays open meanwhile.
  const typing = useKeyboardOpen()
  const press = (event: MouseEvent) => {
    if (typing && !(event.target as Element).closest('input')) event.preventDefault()
  }

  const { ai } = options.session
  const { prompt } = page.drafts
  const use = modelInUse(options, prompt)
  const usage = useContextUsage({ page, options })
  // It goes on while the popover is closed.
  const summary = page.summarizing[page.conversationId ?? '']
  if (!ai.configured || !use.model) return null

  const choose = (values: Partial<PromptDraft>) => book.prompt(doc.id, values)
  const { providerId, model } = splitModelRef(use.model)
  const several = new Set(Object.keys(ai.models).map((id) => splitModelRef(id).providerId)).size > 1
  const providerPrefix = several ? `${providerNameOf(providerId, ai.providers)} · ` : ''
  // The provider goes first where there is little room.
  const name = model.lastIndexOf('/') + 1
  const fullModel = formatModelLabel(use.model, ai.providers)
  const effortLabel = use.levels.length ? (use.effort ?? 'Default') : undefined
  const tooltipText = [
    fullModel,
    effortLabel,
    usage?.showRing && usage.summaryText,
    summary && summaryNames[summary],
  ]
    .filter(Boolean)
    .join(' · ')
  const triggerClass = ['ai-menu-trigger', 'ai-model-trigger', usage?.showRing && usage.warm && 'is-warm']
    .filter(Boolean)
    .join(' ')

  function toggle(next: boolean) {
    setOpen(next)
    menu.onOpenChange?.(next)
  }

  const models = modelChoices(ai, use, prompt, choose)
  const efforts = effortChoices(use, choose)

  return (
    <div className="ai-models">
      <Popover.Root
        open={open}
        onOpenChange={toggle}
        onOpenChangeComplete={(open) => {
          if (!open && isLeft(triggerRef.current, '.ai-model-menu')) menu.refocus?.()
        }}
      >
        <Popover.Trigger
          ref={triggerRef}
          className={triggerClass}
          onMouseDown={press}
          aria-label={
            (usage?.showRing
              ? `Model and context: ${fullModel}, ${usage.summaryText}`
              : `Change model (${fullModel})`) + (summary ? `. ${summaryNames[summary]}` : '')
          }
        >
          {summary ? (
            <LoaderCircle size={13} className="spinner ai-context-busy" />
          ) : (
            usage?.showRing && <ContextRing clampedPct={usage.clampedPct} warm={usage.warm} />
          )}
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
            <Popover.Popup
              className="menu ai-model-menu"
              aria-label="Model, effort, and context"
              initialFocus={(way) => way !== 'touch' || !typing}
              finalFocus={false}
              onMouseDown={press}
              onKeyDown={arrowKeys}
            >
              <div className="ai-pop-sec">Model</div>
              <div className="ai-model-list" role="group" aria-label="Change model">
                {models.map(({ label, hint, selected, choose: pick }) => (
                  <button
                    key={label}
                    type="button"
                    className="ai-pop-item"
                    data-choice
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
                  <ToggleGroup
                    className="ai-effort-row"
                    aria-label="Change effort"
                    value={efforts.filter(({ selected }) => selected).map(({ label }) => label)}
                    onValueChange={([next]) => efforts.find(({ label }) => label === next)?.choose()}
                  >
                    {efforts.map(({ label, hint }) => (
                      <Toggle
                        key={label}
                        value={label}
                        data-choice
                        title={hint ? `Default (${hint})` : undefined}
                      >
                        {label}
                      </Toggle>
                    ))}
                  </ToggleGroup>
                </>
              )}
              {usage && (
                <>
                  <div className="ai-context-sep" />
                  <ContextDetails
                    key={usage.chat.id}
                    {...{ book, page, doc, options, usage }}
                    close={() => toggle(false)}
                  />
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
