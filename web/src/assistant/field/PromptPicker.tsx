import { Check, ChevronRight } from 'lucide-react'
import { BackCloses } from '../../ui/BackCloses'
import type { Choice } from './promptChoices'
import type { Picker, PromptPickerState } from './usePromptPicker'

export const searchLabels: Record<Picker['kind'], string> = {
  commands: 'Search commands',
  files: 'Search context files',
  models: 'Search models',
  effort: 'Search thinking levels',
}

/** The list above the prompt: commands, files, models or thinking levels. */
export function PromptPicker({
  state: { picker, shown, popup, list, listId, show, finish, mark, active },
  choices,
  model,
}: {
  state: PromptPickerState
  choices: Choice[]
  /** The model whose thinking levels the list can show. */
  model?: string
}) {
  // An "@" that names nothing is ordinary text.
  if (!shown || (shown.source === 'mention' && !choices.length)) return null
  const marked = active(choices.length)
  const label = searchLabels[shown.kind]
  return (
    <div
      className="menu ai-picker"
      {...popup}
      onMouseDown={(event) => {
        if (!(event.target instanceof HTMLInputElement)) event.preventDefault()
      }}
    >
      {shown.source === 'menu' && shown.kind !== 'commands' && (
        <input
          type="search"
          autoFocus
          aria-label={label}
          placeholder={label + '…'}
          value={shown.query}
          aria-controls={listId}
          aria-activedescendant={choices.length ? `${listId}-${marked}` : undefined}
          onChange={(event) => show({ ...shown, query: event.target.value })}
        />
      )}
      {shown.kind === 'effort' && <div className="ai-picker-label">Thinking · {model}</div>}
      <div role="listbox" aria-label="Prompt options" id={listId} ref={list}>
        {choices.map(
          (
            { id, label, icon: Icon, whole, long, hint, works, hidden, apart, submenu, selected, choose },
            index,
          ) => (
            <button
              key={id ?? label}
              className={
                [apart && index && 'is-apart', hidden && 'file-hidden'].filter(Boolean).join(' ') || undefined
              }
              role="option"
              aria-selected={marked === index}
              tabIndex={-1}
              id={`${listId}-${index}`}
              onPointerMove={() => mark(index)}
              onClick={choose}
            >
              <Icon size={17} />
              <span className={whole ? 'is-whole' : long ? 'is-long' : undefined}>{label}</span>
              {hint && <small>{hint}</small>}
              {works && <span className="chat-mark chat-running" role="img" aria-label="Still working" />}
              {submenu && <ChevronRight className="ml-auto" size={14} />}
              {selected && <Check className="ml-auto" size={15} />}
            </button>
          ),
        )}
        {!choices.length && <div className="ai-picker-label">No matches</div>}
      </div>
      {picker && <BackCloses close={finish} />}
    </div>
  )
}
