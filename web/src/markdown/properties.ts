import { isMap, isScalar, isSeq, parseDocument, visit } from 'yaml'
import type { Patch } from './passages'

export type PropertyType = 'Text' | 'Date' | 'Number' | 'Checkbox' | 'List'
export interface Field {
  name: string
  type: PropertyType
  value: string
  // The name this field has in the file, when the name is being changed.
  was?: string
}
type Stored = Field & {
  start: number
  key: number
  from: number
  to: number
  end: number
  /** The value has lines of its own below the name. */
  block?: boolean
}
// Only a key or a comment after the opening line makes it a YAML header.
// Otherwise the note starts with a rule.
const yamlStart = /^[ \t]*(?:#|(?:[\w.-]+|".+?"|'.+?')[ \t]*:)/
const opened = /^\uFEFF?---[ \t]*(\r\n|\n|\r)/
const closed = /^(?:---|\.\.\.)[ \t]*$/m
/** How many characters a header can have. */
export const headerLimit = 65536
const invalid = 'Edit this YAML header in Source mode before changing properties.'

// What an input for numbers can show.
const decimal = /^-?(?:\d+(?:\.\d+)?|\.\d+)(?:e[-+]?\d+)?$/i

const isPlain = (value: unknown): value is string | number | boolean | null | undefined =>
  value == null || ['string', 'boolean', 'number'].includes(typeof value)

// Work with source spans, never serialize the entire mapping. Unknown fields,
// whitespace, comments and the Markdown body survive unrelated property edits.
export function properties(text: string) {
  const opening = opened.exec(text)
  const rawStart = opening?.[0].length ?? 0
  const afterOpen = opening ? text.slice(rawStart, rawStart + headerLimit) : ''
  const isHeader =
    !!opening && (yamlStart.test(afterOpen) || /^(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/.test(afterOpen))
  const start = isHeader ? rawStart : text.startsWith('\uFEFF') ? 1 : 0
  const newline = (isHeader ? opening?.[1] : undefined) ?? /\r\n?|\n/.exec(text)?.[0] ?? '\n'
  const close = isHeader ? closed.exec(afterOpen) : null
  const end = start + (close?.index ?? 0)
  const fields: Stored[] = []
  const keys = new Set<string>()
  const references: { from: number; text: string }[] = []
  const result = { fields, keys, references, start, end, newline, existing: isHeader, error: '' }
  if (!isHeader) return result
  if (!close) return { ...result, error: invalid }
  const body = text.slice(start, end)
  try {
    const doc = parseDocument(body, { logLevel: 'silent' })
    const map = doc.contents
    if (doc.errors.length || (map && (!isMap(map) || map.flow))) return { ...result, error: invalid }
    if (!map) return result
    visit(doc, {
      Scalar(key, node) {
        if (
          key !== 'key' &&
          node.range &&
          typeof node.value === 'string' &&
          /^!?\[/.test(node.value) &&
          (node.type === 'QUOTE_SINGLE' || node.type === 'QUOTE_DOUBLE') &&
          body.slice(node.range[0] + 1, node.range[1] - 1) === node.value
        )
          references.push({ from: start + node.range[0] + 1, text: node.value })
      },
    })
    for (const { key, value } of map.items) {
      if (!isScalar(key) || !key.range || typeof key.value !== 'string') return { ...result, error: invalid }
      const name = key.value
      keys.add(name)
      if (
        (!isScalar(value) && !isSeq(value)) ||
        !value.range ||
        value.anchor ||
        value.tag ||
        key.anchor ||
        key.tag
      )
        continue
      const literal = isScalar(value) && (value.type === 'BLOCK_LITERAL' || value.type === 'BLOCK_FOLDED')
      const block = isSeq(value) && !value.flow
      const line = start + key.range[0]
      if (line > start && !/[\n\r]/.test(text[line - 1])) continue
      const startValue = start + value.range[0]
      const from = block ? start + key.range[1] + 1 : startValue
      const to =
        block || literal
          ? start +
            value.range[1] -
            (/(?:\r\n?|\n)$/.exec(text.slice(startValue, start + value.range[1]))?.[0]?.length ?? 0)
          : start + value.range[1]
      const raw = text.slice(from, to)
      if (
        (block ? /#/.test(raw) || text[from - 1] !== ':' : !literal && /[\r\n]/.test(raw)) ||
        !/^:\s*$/.test(text.slice(start + key.range[1], startValue)) ||
        !/^[ \t]*(?:#.*)?(?:\r\n?|\n|$)/.test(text.slice(to))
      )
        continue
      let field: Field
      if (isSeq(value)) {
        if (
          value.items.some(
            (v) => !isScalar(v) || v.anchor || v.tag || typeof v.value !== 'string' || v.value.includes(','),
          )
        )
          continue
        field = { name, type: 'List', value: value.items.map((v) => (isScalar(v) ? v.value : '')).join(', ') }
      } else if (literal) {
        field = { name, type: 'Text', value: String(value.value).replace(/\n+$/, '') }
      } else {
        const v = value.value
        if (!isPlain(v)) continue
        const type =
          typeof v === 'number'
            ? 'Number'
            : typeof v === 'boolean'
              ? 'Checkbox'
              : typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v)
                ? 'Date'
                : 'Text'
        // 1.10 can be a version, and a long id has more digits than a number keeps.
        const written = type === 'Number' && decimal.test(raw) ? raw : v
        field = { name, type, value: String(written ?? '') }
      }
      const stop = to + /^[^\r\n]*(?:\r\n?|\n|$)/.exec(text.slice(to))![0].length
      fields.push({
        ...field,
        ...(literal && { block: true }),
        start: line,
        key: start + key.range[1],
        from,
        to,
        end: stop,
      })
    }
    return result
  } catch {
    return { ...result, error: invalid }
  }
}

export function encodeValue(field: Field) {
  const { type, value } = field
  if (type === 'Checkbox') return String(value === 'true')
  if (type === 'Number') {
    if (!value.trim() || !Number.isFinite(Number(value))) throw new Error('Enter a number for ' + field.name)
    return value.trim()
  }
  if (type === 'List')
    return JSON.stringify(
      value
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean),
    )
  return JSON.stringify(value.replace(/\n+$/, ''))
}

// Text with several lines stays readable in the file.
function written(field: Field, newline: string) {
  const lines = field.value.replace(/\n+$/, '').split('\n')
  // oxlint-disable-next-line no-control-regex
  if (field.type !== 'Text' || lines.length < 2 || /[\x00-\x08\x0b-\x1f\x7f]/.test(field.value))
    return encodeValue(field)
  // YAML takes the indent from the first line, unless it is told.
  const mark = /^\s|^$/.test(lines[0]) ? '|2' : '|'
  return [mark, ...lines.map((line) => line && '  ' + line)].join(newline)
}

export function propertyPatches(text: string, fields: Field[]): Patch[] {
  const { fields: original, start, end, newline, existing, error, keys } = properties(text)
  if (error) throw new Error(error)
  const patches: Patch[] = []
  const put = (from: number, to: number, replacement: string) => {
    const quote = text.slice(from, to)
    if (quote !== replacement) patches.push({ from, to, quote, replacement })
  }
  const used = new Set<string>(),
    kept = new Set<string>()
  const added: string[] = []
  const encodeKey = (name: string) =>
    /^[a-z_][\w.-]*$/i.test(name) && !/^(true|false|null)$/i.test(name) ? name : JSON.stringify(name)
  // Fields that name their stored key keep it, even when renamed. A stored
  // key that a rename frees may be used again by another field.
  const claimed = new Set(fields.flatMap((f) => (f.was ? [f.was] : [])))
  const freed = (name: string) => fields.some((f) => f.was === name && f.name.trim() !== name)
  for (const f of fields) {
    const name = f.name.trim()
    if (!name && !f.value) continue
    // A name that another app gave can have a colon, such as "dc:creator".
    if (!name || (/[\r\n:]/.test(name) && !keys.has(name)) || used.has(name))
      throw new Error('Choose a unique property name without a colon.')
    used.add(name)
    const stored = f.was ?? name
    const prior = original.find(
      (p) => p.name === stored && !kept.has(p.name) && (f.was === p.name || !claimed.has(p.name)),
    )
    if (prior && prior.name !== name && keys.has(name) && !freed(name))
      throw new Error('This property already exists in Source mode.')
    if (prior) {
      kept.add(prior.name)
      if (prior.name !== name) put(prior.start, prior.key, encodeKey(name))
      if (prior.type !== f.type || prior.value !== f.value)
        put(prior.from, prior.to, (text[prior.from - 1] === ':' ? ' ' : '') + written(f, newline))
    } else {
      if (keys.has(name) && !freed(name)) throw new Error('This property already exists in Source mode.')
      added.push(encodeKey(name) + ': ' + written(f, newline))
    }
  }
  for (const prior of original) if (!kept.has(prior.name)) put(prior.start, prior.end, '')
  if (added.length) {
    const rows = added.join(newline) + newline
    put(end, end, existing ? rows : '---' + newline + rows + '---' + newline)
  }
  if (existing && original.length && original.length === keys.size && !used.size) {
    const rest = original.reduceRight((s, p) => s.slice(0, p.start) + s.slice(p.end), text.slice(0, end))
    if (!rest.slice(start).trim()) {
      const closing = /^(?:---|\.\.\.)[ \t]*(?:\r\n?|\n|$)/.exec(text.slice(end))!
      return [
        {
          from: text.startsWith('\uFEFF') ? 1 : 0,
          to: end + closing[0].length,
          quote: text.slice(text.startsWith('\uFEFF') ? 1 : 0, end + closing[0].length),
          replacement: '',
        },
      ]
    }
  }
  return patches
}

// Where the Markdown starts, after the YAML header and its closing line.
export function bodyStart(text: string) {
  const start = opened.exec(text)?.[0].length ?? 0
  const header = text.slice(start, start + headerLimit)
  const close = start && yamlStart.test(header) ? closed.exec(header) : null
  return close ? start + close.index + close[0].length : 0
}
