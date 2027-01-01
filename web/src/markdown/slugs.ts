// Gives the headings of a note their anchors, as in [[Note#Steps]]. Call it for
// every heading in order: a repeated one gets a number. internal/links/headings.go has
// the same rule.
export function headingSlugs() {
  const used = new Set<string>()
  return (title: string) => {
    const stem = title
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\p{M}\s_-]/gu, '')
      .replace(/\s+/g, '-')
    let slug = stem
    for (let i = 1; used.has(slug); i++) slug = `${stem}-${i}`
    used.add(slug)
    return slug
  }
}
