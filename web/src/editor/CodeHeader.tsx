import { useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { Combobox } from '@base-ui/react/combobox'
import { isolateHistory } from '@codemirror/commands'
import { syntaxTree } from '@codemirror/language'
import { languages } from '@codemirror/language-data'
import { EditorView, WidgetType } from '@codemirror/view'
import { Check, ChevronDown, Copy, MessageSquareText, Search } from 'lucide-react'
import type { EditorProps } from '../types'
import { buffer } from './buffer'

interface LanguageOption {
  label: string
  value: string
  alias: readonly string[]
}
// The languages people reach for most come first, then all others by name.
const common = ['javascript', 'typescript', 'python', 'html', 'css', 'json', 'shell', 'sql', 'yaml', 'markdown', 'mermaid']
function place({ value }: LanguageOption) {
  const at = common.indexOf(value)
  return at < 0 ? common.length : at
}
const plain = { label: 'Plain text', value: '', alias: ['text', 'txt', 'plaintext'] }
const options: LanguageOption[] = [plain, ...languages.flatMap(({ name, alias }) => {
  // A Markdown info string names the language with its first word only.
  const value = /\s/.test(name) ? alias.find((a) => !/\s/.test(a)) : name.toLowerCase()
  return value ? [{ label: name, value, alias }] : []
}).concat({ label: 'Mermaid', value: 'mermaid', alias: ['mermaid'] })
  .sort((a, b) => place(a) - place(b) || a.label.localeCompare(b.label))]

function Controls({ view, host, language, onError, comment }: {
  view: EditorView
  host: HTMLElement
  language: string
  onError: EditorProps['onError']
  comment: EditorProps['onMediaComment']
}) {
  const [copied, setCopied] = useState(false)
  const id = language.toLowerCase()
  const selected = options.find((item) => item.value === id || item.alias.includes(id))

  function opening() {
    const { state } = view
    const pos = view.posAtDOM(host)
    let node = syntaxTree(state).resolve(pos + 1)
    while (node.parent && node.name !== 'FencedCode') node = node.parent
    return node
  }
  function choose(item: LanguageOption | null) {
    if (!item || item === selected) return
    const fence = opening(), info = fence.getChild('CodeInfo')
    const from = info?.from ?? fence.firstChild!.to
    // Keep any attributes after the language, including spacing. A blank
    // language with attributes needs an explicit plain-text identifier.
    const to = from + language.length
    const insert = !item.value && info && info.to > to ? 'text' : item.value
    view.dispatch({ changes: { from, to, insert }, annotations: isolateHistory.of('full'), userEvent: 'input.language' })
    view.focus()
  }
  function discuss() {
    const fence = opening()
    if (fence.name !== 'FencedCode') return
    const source = view.state.field(buffer)
    const from = source.raw(fence.from), to = source.raw(fence.to)
    comment({ from, to, quote: source.text.slice(from, to) }, false)
  }
  async function copy() {
    const fence = opening(), { doc } = view.state
    const close = fence.getChildren('CodeMark')[1]
    const from = Math.min(doc.length, doc.lineAt(fence.from).to + 1)
    const to = close ? doc.lineAt(close.from).from - 1 : fence.to
    const source = view.state.field(buffer)
    try {
      await navigator.clipboard.writeText(source.text.slice(source.raw(from), source.raw(Math.max(from, to))))
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1500)
    } catch {
      onError('Could not copy code')
    }
  }
  return (
    <>
      <Combobox.Root<LanguageOption>
        items={options}
        value={selected ?? null}
        onValueChange={choose}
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
              <label>
                <Search size={15} />
                <Combobox.Input aria-label="Search languages" placeholder="Search languages…" />
              </label>
              <Combobox.Empty>No languages found</Combobox.Empty>
              <Combobox.List>
                {(item: LanguageOption) => (
                  <Combobox.Item key={item.value} value={item}>
                    {item.label}
                    <Combobox.ItemIndicator><Check size={14} /></Combobox.ItemIndicator>
                  </Combobox.Item>
                )}
              </Combobox.List>
            </Combobox.Popup>
          </Combobox.Positioner>
        </Combobox.Portal>
      </Combobox.Root>
      <span role="group" aria-label="Code actions" className="fr-block-tools">
        <button type="button" className="fr-comment" title="Comment on code" aria-label="Comment on code" onClick={discuss}>
          <MessageSquareText size={15} />
        </button>
        <button type="button" title={copied ? 'Copied' : 'Copy code'} aria-label={copied ? 'Copied' : 'Copy code'} onClick={copy}>
          {copied ? <Check size={15} /> : <Copy size={15} />}
        </button>
      </span>
    </>
  )
}

// CodeMirror owns and reuses the DOM. Keep the toolbar alive across edits
// to the code and resolve its current source position only on interaction.
const roots = new WeakMap<HTMLElement, Root>()
export class CodeHeader extends WidgetType {
  constructor(readonly language: string, readonly onError: EditorProps['onError'], readonly comment: EditorProps['onMediaComment']) {
    super()
  }
  eq(other: CodeHeader) {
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
    const root = createRoot(host)
    roots.set(host, root)
    root.render(<Controls view={view} host={host} language={this.language} onError={this.onError} comment={this.comment} />)
    return host
  }
  destroy(host: HTMLElement) {
    const root = roots.get(host)!
    roots.delete(host)
    queueMicrotask(() => root.unmount())
  }
}
