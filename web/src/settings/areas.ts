import { GitBranch, Info, Keyboard, Laptop, Palette, Sparkles, Type, type LucideIcon } from 'lucide-react'

/** The areas of the settings in the order of their list, with the pages inside of them. */
const list = [
  { name: 'Appearance', icon: Palette },
  { name: 'Editor', icon: Type },
  { name: 'Shortcuts', icon: Keyboard },
  { name: 'AI', icon: Sparkles, subpages: ['Models', 'Providers', 'MCP servers', 'Search', 'Memory'] },
  { name: 'Git', icon: GitBranch },
  { name: 'Device', icon: Laptop },
  { name: 'About', icon: Info },
] as const

export type AreaName = (typeof list)[number]['name']
export type AISubpage = Extract<(typeof list)[number], { name: 'AI' }>['subpages'][number]

interface Area {
  name: AreaName
  icon: LucideIcon
  subpages?: readonly AISubpage[]
}

export const areas: readonly Area[] = list
export const areaIcon = (name: AreaName) => areas.find((area) => area.name === name)!.icon

/** Words for a page that is called something else. */
const otherNames: Record<string, AISubpage> = {
  mcp: 'MCP servers',
  'mcp server': 'MCP servers',
  servers: 'MCP servers',
}

/** Where a name such as "AI → Models" leads, or else what to search for. */
export function placeOf(section = ''): { area?: AreaName; subpage?: AISubpage; query?: string } {
  const parts = section
    .split(/[→›>/]+/)
    .map((part) => part.trim())
    .filter(Boolean)
  if (parts[0]?.toLowerCase() === 'settings') parts.shift()
  const last = parts.at(-1)?.toLowerCase()
  if (!last) return {}
  const named = (name: string) => name.toLowerCase() === last
  const area = areas.find(({ name }) => named(name))
  if (area) return { area: area.name }
  for (const { name, subpages } of areas) {
    const subpage = subpages?.find((page) => named(page) || page === otherNames[last])
    if (subpage) return { area: name, subpage }
  }
  return { query: parts.join(' ') }
}
