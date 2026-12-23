// A place to fill in, such as {{Where to?}}, with its words as the first group.
export const blank = /\{\{[ \t]*([^{}\s](?:[^{}\r\n]*[^{}\s])?)[ \t]*\}\}/y

export function blankAt(text: string, at: number) {
  blank.lastIndex = at
  return blank.exec(text)
}
