/** The ID of a model. Where there is little room, the provider in front of its name goes first. */
export function ModelName({ id }: { id: string }) {
  const name = id.lastIndexOf('/') + 1
  return (
    <span className="model-name" title={id}>
      {name > 0 && <span className="muted">{id.slice(0, name)}</span>}
      <span>{id.slice(name)}</span>
    </span>
  )
}
