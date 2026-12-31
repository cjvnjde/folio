import { useRef, type ReactNode } from 'react'
import { Collapsible } from '@base-ui/react/collapsible'
import { ChevronRight, Star, X } from 'lucide-react'
import type { ModelSettings, ProviderInfo } from '../api'
import { byName } from '../lib/text'
import { ModelName } from './ModelName'
import { ModelPicker } from './ModelPicker'
import type { ModelUse } from './models'
import type { Catalog } from './useCatalog'

interface Props {
  use: ModelUse
  choices: ModelSettings
  change: (choices: ModelSettings) => void
  endpoint: string
  providers?: readonly ProviderInfo[]
  catalog: Catalog
  /** A choice in the row of a model. */
  row?: (id: string) => ReactNode
  /** What a click on the name of a model opens below it. */
  more?: (id: string) => ReactNode
  /** What belongs to these models, below their list. */
  children?: ReactNode
  settingId?: string
}

/** The models that are on for one use, with a plus for another one. */
export function ModelGroup({
  use,
  choices,
  change,
  endpoint,
  providers,
  catalog,
  row,
  more,
  children,
  settingId,
}: Props) {
  const group = useRef<HTMLElement>(null)
  const ids = use.on(choices).toSorted(byName)
  function remove(id: string) {
    change(use.remove(choices, id))
    // The button that had the focus goes away.
    group.current!.querySelector<HTMLElement>('.model-head button')!.focus()
  }
  return (
    <section
      className="settings-part model-group"
      aria-label={use.name}
      ref={group}
      data-setting-id={settingId}
    >
      <div className="model-head">
        {use.name}
        <ModelPicker
          {...{ use, endpoint, providers, catalog }}
          taken={ids}
          add={(model) => change(use.add(choices, model))}
        />
      </div>
      <ul>
        {ids.map((id) => {
          const standard = use.standard?.get(choices) === id
          return (
            <Collapsible.Root key={id} render={<li />}>
              <div className="model-row">
                {more ? (
                  <Collapsible.Trigger className="settings-unfold">
                    <ChevronRight size={14} />
                    <ModelName id={id} providers={providers} />
                  </Collapsible.Trigger>
                ) : (
                  <ModelName id={id} providers={providers} />
                )}
                {use.standard && (
                  <span className="model-default-slot">
                    <button
                      type="button"
                      className={standard ? 'model-default' : 'icon'}
                      aria-pressed={standard}
                      aria-label={`Default: ${id}`}
                      title={standard ? undefined : 'Make it the default'}
                      onClick={() => !standard && change(use.standard!.set(choices, id))}
                    >
                      {standard ? 'Default' : <Star />}
                    </button>
                  </span>
                )}
                {row?.(id)}
                <button
                  type="button"
                  className="icon"
                  aria-label={`Remove ${id}`}
                  title="Remove"
                  onClick={() => remove(id)}
                >
                  <X />
                </button>
              </div>
              {more && (
                <Collapsible.Panel className="settings-fold model-more">
                  <div>{more(id)}</div>
                </Collapsible.Panel>
              )}
            </Collapsible.Root>
          )
        })}
      </ul>
      {children}
    </section>
  )
}
