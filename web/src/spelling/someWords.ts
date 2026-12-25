/** Some words of a dictionary, from all over it, without the names of the rules that they follow. */
export function someWords(words: string, most: number) {
  // The first line only says how many there are.
  const lines = words.split('\n').slice(1)
  const step = Math.ceil(lines.length / most)
  return lines.flatMap((line, i) => (i % step ? [] : (/^[^/\s]+/.exec(line)?.[0] ?? [])))
}
