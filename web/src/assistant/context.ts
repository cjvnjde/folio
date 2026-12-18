import { iconFolder } from '../pageIcons'
import type { Entry } from '../types'

export const contextLimit = 6
const source =
  /\.(?:txt|csv|tsv|jsonc?|jsonl|ya?ml|xml|html?|mdx?|log|rst|toml|ini|cfg|conf|css|scss|sass|less|jsx?|[cm]js|tsx?|[cm]ts|vue|svelte|pyi?|rb|php|go|rs|c|h|cc|hh|cpp|hpp|cxx|hxx|cs|java|kts?|swift|mm?|scala|sh|bash|zsh|fish|ps1|sql|lua|r|dart|exs?|erl|hrl|hs|clj|pl|pm|jl|groovy|zig|proto|graphql|gql|diff|patch|tex|mod|sum)$/i
const named = /(?:^|\/)(?:Makefile|Dockerfile|Containerfile|Gemfile|Rakefile)$/i
const media = /\.(?:png|jpe?g|gif|webp|pdf)$/i

export function attachable(path: string, size: number) {
  return size <= 2 << 20 && (source.test(path) || named.test(path) || media.test(path))
}

interface ContextFiles {
  files: Map<string, Entry>
  longest: number
}

export function contextFiles(entries: Entry[], id: string): ContextFiles {
  const files = new Map<string, Entry>()
  let longest = 0
  for (const entry of entries) {
    if (entry.deleted || entry.id === id || entry.kind === 'folder') continue
    if (entry.kind === 'asset' && (entry.path.startsWith(`${iconFolder}/`) || !attachable(entry.path, entry.size)))
      continue
    files.set(entry.path, entry)
    longest = Math.max(longest, entry.path.length)
  }
  return { files, longest }
}

export function mentions(text: string, { files, longest }: ContextFiles) {
  const ranges: { from: number; to: number }[] = []
  const ids = new Set<string>()
  // Match the longest complete vault path, not just the first word or extension.
  const start = /(?:^|[\s([{"'“])@/gu
  while (start.exec(text)) {
    const from = start.lastIndex - 1
    const limit = Math.min(text.length, from + 1 + longest)
    let match: Entry | undefined
    for (let end = from + 2; end <= limit; end++) {
      const next = text[end]
      if (next && !/[\s,;:!?)}\]"'”]/u.test(next) && !(next === '.' && !/\w/.test(text[end + 1] ?? '')))
        continue
      const file = files.get(text.slice(from + 1, end))
      if (file) match = file
      if (next === '\n') break
    }
    if (match) {
      const to = from + 1 + match.path.length
      ranges.push({ from, to })
      ids.add(match.id)
      start.lastIndex = to
    }
  }
  return { ranges, ids }
}
