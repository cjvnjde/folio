import { Icon } from 'lucide-react'
import { icons, type IconName } from './icons'

// An icon of the editor's own set, for a React component.
export function BlockIcon({ name, size }: { name: IconName; size?: number }) {
  return <Icon iconNode={icons[name].node} size={size} />
}
