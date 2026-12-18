// Relative Markdown destinations use URL path segments. In particular, escape
// parentheses even in filenames with an unmatched opening or closing bracket.
export function relative(from: string, to: string) {
  const a = from.split('/').slice(0, -1),
    b = to.split('/')
  while (a.length && a[0] === b[0]) {
    a.shift()
    b.shift()
  }
  return (
    '../'.repeat(a.length) +
    b.map((s) => encodeURIComponent(s).replaceAll('(', '%28').replaceAll(')', '%29')).join('/')
  )
}

export function noteLink(from: string, to: string) {
  const title = to.split('/').at(-1)!.replace(/\.md$/i, '') || to
  const label = title.replace(/[\\[\]*_`~<>|]/g, '\\$&')
  return `[${label}](${relative(from, to)})`
}
