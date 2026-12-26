// What the code of every Mermaid diagram has in common.

/** Thrown for a diagram that can only be changed in its code. The message says why. */
export class OnlyCode extends Error {}

const entities: Record<string, string> = {
  quot: '"',
  amp: '&',
  lt: '<',
  gt: '>',
  num: '#',
  nbsp: '\u00a0',
}

/** The text of a label the way one reads it. */
export const plain = (text: string) =>
  text
    .replace(/\s*<br\s*\/?>\s*/gi, '\n')
    .replace(/&(?:#(\d+)|(quot|amp|lt|gt|num|nbsp));/g, (_, code: string, name: string) =>
      code ? String.fromCodePoint(Number(code)) : entities[name],
    )
