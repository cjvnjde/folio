import { useState } from 'react'
import { Combobox } from '@base-ui/react/combobox'
import { isolateHistory } from '@codemirror/commands'
import { syntaxTree } from '@codemirror/language'
import { EditorView, WidgetType } from '@codemirror/view'
import { Check, ChevronDown, Search } from 'lucide-react'
import { BackCloses } from '../../ui/BackCloses'
import { render, unmount } from '../parts/reactWidget'
import { languageNamed, languageOptions, type LanguageOption } from '../text/codeLanguages'

// The code block below a header.
function fenceOf(view: EditorView, host: HTMLElement) {
  let node = syntaxTree(view.state).resolve(view.posAtDOM(host) + 1)
  while (node.parent && node.name !== 'FencedCode') node = node.parent
  return node
}

function LanguageMenu({ view, host, language }: { view: EditorView; host: HTMLElement; language: string }) {
  const [open, setOpen] = useState(false)
  const selected = languageNamed(language)

  function choose(item: LanguageOption | null) {
    if (!item || item === selected) return
    const fence = fenceOf(view, host),
      info = fence.getChild('CodeInfo')
    const from = info?.from ?? fence.firstChild!.to
    // Keep any attributes after the language, including spacing. A blank
    // language with attributes needs an explicit plain-text identifier.
    const to = from + language.length
    const insert = !item.value && info && info.to > to ? 'text' : item.value
    view.dispatch({
      changes: { from, to, insert },
      annotations: isolateHistory.of('full'),
      userEvent: 'input.language',
    })
    view.focus()
  }
  return (
    <Combobox.Root<LanguageOption>
      items={languageOptions}
      value={selected ?? null}
      onValueChange={choose}
      open={open}
      onOpenChange={setOpen}
      autoHighlight
      filter={(item, search) => {
        const query = search.toLowerCase().trim()
        return item.label.toLowerCase().includes(query) || item.alias.some((a) => a.includes(query))
      }}
    >
      <Combobox.Trigger title="Change language" className="folio-code-language">
        {selected?.label ?? language} <ChevronDown size={13} />
      </Combobox.Trigger>
      <Combobox.Portal>
        <Combobox.Positioner align="start" sideOffset={4} className="folio-language-layer">
          <Combobox.Popup className="menu folio-language-popup">
            <label className="field">
              <Search size={15} />
              <Combobox.Input aria-label="Search languages" placeholder="Search languages…" />
            </label>
            <Combobox.Empty>No matching languages</Combobox.Empty>
            <Combobox.List>
              {(item: LanguageOption) => (
                <Combobox.Item key={item.value} value={item}>
                  {item.label}
                  <Combobox.ItemIndicator>
                    <Check size={14} />
                  </Combobox.ItemIndicator>
                </Combobox.Item>
              )}
            </Combobox.List>
            {open && <BackCloses />}
          </Combobox.Popup>
        </Combobox.Positioner>
      </Combobox.Portal>
    </Combobox.Root>
  )
}

// CodeMirror owns and reuses the DOM. Keep the menu alive across edits to the
// code and resolve its current source position only on interaction. The buttons
// of the block are in codeTools.ts, where they stay in view.
export class CodeHeader extends WidgetType {
  constructor(readonly language: string) {
    super()
  }
  override eq(other: CodeHeader) {
    return other.language === this.language
  }
  toDOM(view: EditorView) {
    const host = document.createElement('span')
    host.className = 'folio-code-tools'
    // A click between the controls goes to the code below them.
    host.onmousedown = (event) => {
      if (event.target !== host || event.button !== 0) return
      event.preventDefault()
      view.dispatch({ selection: { anchor: view.posAtDOM(host) }, userEvent: 'select.pointer' })
      view.focus()
    }
    const menu = document.createElement('span')
    menu.className = 'folio-code-menu'
    host.append(menu)
    render(menu, <LanguageMenu view={view} host={host} language={this.language} />)
    return host
  }
  override destroy(host: HTMLElement) {
    unmount(host.querySelector<HTMLElement>('.folio-code-menu')!)
  }
}
