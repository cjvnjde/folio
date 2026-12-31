import type { RefObject } from 'react'
import { Popover } from '@base-ui/react/popover'
import { PopoverPopup } from '../../ui/PopoverPopup'
import type { Choice } from './promptChoices'
import { PromptPicker } from './PromptPicker'
import type { PromptPickerState } from './usePromptPicker'

/** The list of a field whose surroundings have an edge that would cut it off. */
export const PickerPopover = ({
  state,
  choices,
  anchor,
}: {
  state: PromptPickerState
  choices: Choice[]
  anchor: RefObject<HTMLElement | null>
}) => (
  <Popover.Root open={!!state.shown}>
    <PopoverPopup
      // The focus stays in the field, which points at the option to use.
      layer="ai-menu-anchor"
      anchor={anchor}
      sideOffset={6}
      role="presentation"
      leavesBack
      initialFocus={false}
      finalFocus={false}
    >
      <PromptPicker state={state} choices={choices} />
    </PopoverPopup>
  </Popover.Root>
)
