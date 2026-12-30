import type { ComponentProps } from 'react'
import { Menu } from '@base-ui/react/menu'
import { Check } from 'lucide-react'
import { formatModelLabel, providerNameOf, splitModelRef } from '../lib/modelName'
import { Popup } from '../ui/Popup'
import type { PromptDraft } from './drafts'
import { modelInUse } from './models'
import { effortChoices, modelChoices, type Choice } from './promptChoices'
import type { Surface } from './types'

interface Props extends Surface {
  /** Where the menus open, and who gets the focus after them. */
  menu: Pick<ComponentProps<typeof Popup>, 'side' | 'refocus' | 'onOpenChange'>
}

const items = (choices: Choice[]) =>
  choices.map(({ label, hint, selected, choose }) => (
    <Menu.Item key={label} onClick={choose}>
      <span>{label}</span>
      {hint && <small>{hint}</small>}
      {selected && <Check className="ml-auto" size={15} />}
    </Menu.Item>
  ))

/** The model and the thinking level of the next prompt, to see and to change. */
export function ModelMenus({ book, page, doc, options, menu }: Props) {
  const { ai } = options.session
  const { prompt } = page.drafts
  const use = modelInUse(options, prompt)
  if (!ai.configured || !use.model) return null
  const choose = (values: Partial<PromptDraft>) => book.prompt(doc.id, values)
  const { providerId, model } = splitModelRef(use.model)
  const multi = (ai.providers?.length ?? 0) > 1
  const providerPrefix = multi || providerId ? `${providerNameOf(providerId, ai.providers)} · ` : ''
  // The provider goes first where there is little room.
  const name = model.lastIndexOf('/') + 1
  return (
    <div className="ai-models">
      <Popup
        {...menu}
        label="Change model"
        title={formatModelLabel(use.model, ai.providers)}
        trigger={
          <>
            <span className="ai-provider">{providerPrefix + model.slice(0, name)}</span>
            <span>{model.slice(name)}</span>
          </>
        }
      >
        {items(modelChoices(ai, use, prompt, choose))}
      </Popup>
      {!!use.levels.length && (
        <Popup {...menu} label="Change effort" trigger={<span>{use.effort ?? 'Default'}</span>}>
          {items(effortChoices(use, choose))}
        </Popup>
      )}
    </div>
  )
}
