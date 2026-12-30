import type { ProviderInfo } from '../api'
import { formatModelLabel, providerNameOf, splitModelRef } from '../lib/modelName'

/** The ID of a model. Where there is little room, the provider in front of its name goes first. */
export function ModelName({
  id,
  providers,
  provider,
}: {
  id: string
  providers?: readonly ProviderInfo[]
  provider?: string
}) {
  const { providerId, model } = splitModelRef(id)
  const multi = (providers?.length ?? 0) > 1
  const tag = provider ?? (multi || providerId ? providerNameOf(providerId, providers) : '')
  const name = model.lastIndexOf('/') + 1
  return (
    <span className="model-name" title={formatModelLabel(id, providers)}>
      {tag && <span className="model-provider">{tag}</span>}
      {name > 0 && <span className="muted">{model.slice(0, name)}</span>}
      <span>{model.slice(name)}</span>
    </span>
  )
}
