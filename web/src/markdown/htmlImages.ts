import { parser } from '@lezer/html'

// Keep offsets into the original string. Serializing a DOM node would rewrite
// quoting, entities and whitespace, and could target the wrong repeated image.
export function htmlImages(source: string) {
  const images: { from: number; to: number; start: number; end: number; src: string }[] = []
  if (source.length > 64000 || !/<img\b/i.test(source)) return images
  parser.parse(source).iterate({
    enter(ref) {
      if (ref.name !== 'SelfClosingTag') return
      const tag = ref.node
      const name = tag.getChild('TagName')
      if (!name || source.slice(name.from, name.to).toLowerCase() !== 'img') return
      const attrs = tag.getChildren('Attribute').filter((attr) => {
        const key = attr.getChild('AttributeName')
        return key && source.slice(key.from, key.to).toLowerCase() === 'src'
      })
      if (attrs.length !== 1 || !tag.getChild('EndTag')) return
      const value = attrs[0].getChild('AttributeValue') ?? attrs[0].getChild('UnquotedAttributeValue')
      if (!value) return
      const quoted = value.name === 'AttributeValue'
      const start = value.from + Number(quoted)
      const end = value.to - Number(quoted)
      if (end <= start || (quoted && source[value.from] !== source[end])) return
      const raw = source.slice(start, end)
      // Don't resolve an entity as a different literal filename.
      if (/&(?!amp;)(?:#|\w+;)/.test(raw)) return
      images.push({ from: ref.from, to: ref.to, start, end, src: raw.replaceAll('&amp;', '&') })
    },
  })
  return images
}
