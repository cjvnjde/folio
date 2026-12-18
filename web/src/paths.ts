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

// Wiki paths start at the root unless explicitly relative. A bare name
// tries the root first, then a sibling, which is also where we create it.
export function linkPath(target: string, wiki: boolean, source: string) {
  const raw = target.trim().split(/[?#]/, 1)[0]
  if (!raw || /%(?:2f|5c)/i.test(raw)) return
  let name: string
  try {
    name = decodeURIComponent(raw)
  } catch {
    return
  }
  if (/^\/\/|[:\\\x00-\x1f]|(?:^|\/)\.{0,2}$/.test(name)) return
  const folder = source.slice(0, source.lastIndexOf('/') + 1)
  const relative = !name.startsWith('/') && (!wiki || /^\.{1,2}\//.test(name))
  const parts: string[] = []
  for (const part of ((relative ? folder : '') + name).split('/')) {
    if (!part || part === '.') continue
    if (part === '..') {
      if (!parts.pop()) return
    } else parts.push(part)
  }
  const path = parts.join('/')
  const sibling = wiki && !name.includes('/') ? folder + name : undefined
  return { path, sibling }
}

export function missingNotePath(target: string, wiki: boolean, source: string) {
  const location = linkPath(target, wiki, source)
  if (!location) return
  const path = location.sibling ?? location.path
  return /\.md$/i.test(path) ? path : path + '.md'
}
