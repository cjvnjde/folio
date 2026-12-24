import { stringify } from 'yaml'

/** A value the way YAML writes it on one line, with quotes only where it needs them. */
export function inlineYAML(value: unknown) {
  const text = stringify([value], { collectionStyle: 'flow', flowCollectionPadding: false, lineWidth: 0 })
    .trimEnd()
    .slice(1, -1)
  return text.includes('\n') ? JSON.stringify(value) : text
}
