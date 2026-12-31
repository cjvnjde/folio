import { useMemo } from 'react'
import {
  ChevronRight,
  GitBranch,
  Info,
  Keyboard,
  Laptop,
  Palette,
  Sparkles,
  Type,
  type LucideIcon,
} from 'lucide-react'
import { Marked, wordPattern } from '../ui/Marked'
import { groupSettingsResults, type AreaName, type SettingItem } from './settingsSearch'

export const areaIcons: Record<AreaName, LucideIcon> = {
  Appearance: Palette,
  Editor: Type,
  Shortcuts: Keyboard,
  AI: Sparkles,
  Git: GitBranch,
  Device: Laptop,
  About: Info,
}

export function SettingsResults({
  id,
  query,
  groups,
  activeIndex,
  onPick,
}: {
  id: string
  query: string
  groups: ReturnType<typeof groupSettingsResults>
  activeIndex: number
  onPick: (item: SettingItem, focusControl: boolean) => void
}) {
  const pattern = useMemo(() => wordPattern(query), [query])

  if (!groups.length) {
    return (
      <div className="settings-search-empty" role="status">
        No matching settings
      </div>
    )
  }

  return (
    <div className="settings-results" role="listbox" aria-label="Search results" id={id}>
      {groups.map((group) => {
        const Icon = areaIcons[group.area]
        return (
          <div key={group.key} className="settings-results-group" role="group" aria-label={group.key}>
            <div className="settings-results-heading" role="presentation">
              <Icon size={13} aria-hidden="true" />
              <span>{group.key}</span>
            </div>
            {group.items.map(({ item, index }) => (
              <button
                key={item.id}
                type="button"
                role="option"
                aria-selected={index === activeIndex}
                id={`${id}-${index}`}
                // The arrow keys of the search field go through the results.
                tabIndex={-1}
                className="settings-result"
                data-result-index={index}
                data-active={index === activeIndex || undefined}
                onClick={() => onPick(item, false)}
              >
                <span className="settings-result-main">
                  <span className="settings-result-title">
                    <Marked text={item.title} pattern={pattern} />
                  </span>
                  <small className="settings-result-desc">
                    <Marked text={item.description} pattern={pattern} />
                  </small>
                </span>
                {item.status && <span className="settings-result-status">{item.status}</span>}
                <ChevronRight size={15} aria-hidden="true" />
              </button>
            ))}
          </div>
        )
      })}
    </div>
  )
}
