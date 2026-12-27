import { moveLineDown, moveLineUp } from '@codemirror/commands'
import { findNext, findPrevious, gotoLine, openSearchPanel } from '@codemirror/search'
import { Facet, Prec } from '@codemirror/state'
import { EditorView, keymap, runScopeHandlers, type Command, type KeyBinding } from '@codemirror/view'
import { commands, commandsFor, type CommandId } from '../../ui/commands'

type Commands = Partial<Record<CommandId, Command>>

const running: Facet<Commands> = Facet.define({
  enables: Prec.high(EditorView.domEventHandlers({ keydown: (event, view) => runCommand(view, event) })),
})

/**
 * What commands with keys that the owner can change do in an editor. A keymap can't have them,
 * because it keeps the keys that it started with.
 */
export const commandKeys = (run: Commands) => running.of(run)

function runCommand(view: EditorView, event: KeyboardEvent): boolean {
  return commandsFor(event).some((id) => view.state.facet(running).some((run) => run[id]?.(view)))
}

// The keys of a command are never for anything else, even if only the app around knows the command.
const runOther = (view: EditorView, event: KeyboardEvent, scope: string) =>
  !commandsFor(event).length && runScopeHandlers(view, event, scope)

const defaults = new Set(Object.values(commands).flatMap(({ keys }) => keys))

/**
 * CodeMirror's own keys, after all others. The ones of Folio's commands are left out, because
 * the commands can have other keys by now.
 */
export const baseKeys = (...keymaps: (readonly KeyBinding[])[]) => [
  keymap.of(
    keymaps
      .flat()
      .filter(({ key }) => !key || !defaults.has(key))
      .map((binding) => ({ ...binding, scope: (binding.scope ?? 'editor').replace('editor', 'base') })),
  ),
  EditorView.domEventHandlers({ keydown: (event, view) => runOther(view, event, 'base') }),
]

/** Runs the pressed keys from the panel for finding. */
export const panelKeys = (view: EditorView, event: KeyboardEvent) =>
  runCommand(view, event) || runOther(view, event, 'search-panel')

/** Moving lines, which every editor for text has. */
export const lineCommands = commandKeys({ up: moveLineUp, down: moveLineDown })

// The browser would search the page when there is nothing more to find.
const always = (command: Command) => (view: EditorView) => command(view) || true

/** Finding words, for an editor with `search`. */
export const findCommands = commandKeys({
  find: openSearchPanel,
  findNext: always(findNext),
  findPrevious: always(findPrevious),
  line: gotoLine,
})
