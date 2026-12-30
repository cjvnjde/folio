const SEP = '::'

export interface NamedProvider {
  id: string
  name: string
}

/** Splits a qualified model ID ("providerId::model") into its provider ID and raw model ID. */
export function splitModelRef(id: string): { providerId: string; model: string } {
  const at = id.indexOf(SEP)
  if (at === -1) return { providerId: '', model: id }
  return { providerId: id.slice(0, at), model: id.slice(at + SEP.length) }
}

/** Resolves a provider ID to its display name, if known. */
export function providerNameOf(providerId: string, providers?: readonly NamedProvider[]): string {
  const found = providers?.find((p) => p.id === providerId)
  if (found) return found.name
  return providerId.startsWith('env_') ? providerId.slice(4) : providerId
}

/** Readable model label, prefixing the provider name when more than one provider exists. */
export function formatModelLabel(id: string, providers?: readonly NamedProvider[]): string {
  const { providerId, model } = splitModelRef(id)
  const multi = (providers?.length ?? 0) > 1
  if (!multi && !providerId) return model
  const name = providerNameOf(providerId, providers)
  return name ? `${name} · ${model}` : model
}

/** Short display name (without provider or vendor prefix) for compact summaries. */
export function shortModelName(id: string): string {
  const { model } = splitModelRef(id)
  return model.split('/').at(-1) ?? model
}
