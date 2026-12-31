import { useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { BookA, Trash2 } from 'lucide-react'
import type { Dictionary, DictionaryFiles } from '../api'
import { errorMessage } from '../lib/errors'
import type { OwnDictionaries } from '../spelling/ownDictionaries'
import { readDictionary } from '../spelling/readDictionary'
import { takeFocus } from '../ui/takeFocus'
import { notify } from '../ui/Toasts'
import { handleFormEscape } from './connections'
import './dictionaries.css'

/** The dictionaries that the owner uploaded, for languages that Folio doesn't bring along. */
export function Dictionaries({
  own,
  list,
  onAdded,
}: {
  own: OwnDictionaries
  list: readonly Dictionary[]
  onAdded: (id: string) => void
}) {
  const picker = useRef<HTMLInputElement>(null)
  const upload = useRef<HTMLButtonElement>(null)
  const [adding, setAdding] = useState<{ name: string; files: DictionaryFiles }>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  async function run(task: () => Promise<void>) {
    setBusy(true)
    setError('')
    try {
      await task()
    } catch (failure) {
      setError(errorMessage(failure))
    } finally {
      // The button that was used is gone, or was disabled meanwhile.
      flushSync(() => setBusy(false))
      if (document.activeElement === document.body) takeFocus(upload.current)
    }
  }
  const add = (name: string, files: DictionaryFiles) =>
    run(async () => {
      const { id } = await own.add(name, files)
      setAdding(undefined)
      onAdded(id)
    })
  const remove = ({ id, name }: Dictionary) =>
    run(async () => {
      const files = await own.files(id)
      await own.remove(id)
      // The same files get the same ID, so it is chosen again where it was.
      notify(`${name} removed`, () => {
        own.add(name, files).catch((failure: unknown) => notify(errorMessage(failure)))
      })
    })

  function cancel() {
    if (busy) return
    // The button can be focused again once nothing is added.
    flushSync(() => setAdding(undefined))
    upload.current?.focus()
  }

  return (
    <div className="dictionaries" data-setting-id="dictionaries">
      <div className="dictionaries-head">
        Your dictionaries
        <button
          ref={upload}
          className="secondary"
          disabled={busy || !!adding}
          onClick={() => picker.current?.click()}
        >
          {busy ? 'One moment…' : 'Upload'}
        </button>
      </div>
      {adding && (
        <form
          onSubmit={(event) => {
            event.preventDefault()
            void add(adding.name.trim(), adding.files)
          }}
          onKeyDown={(event) => handleFormEscape(event, cancel)}
        >
          <input
            autoFocus
            required
            pattern=".*\S.*"
            maxLength={60}
            aria-label="Language of the dictionary"
            placeholder="Which language is it?"
            value={adding.name}
            onChange={(event) => setAdding({ ...adding, name: event.target.value })}
          />
          <button type="button" className="secondary" disabled={busy} onClick={cancel}>
            Cancel
          </button>
          <button className="primary" disabled={busy}>
            Add
          </button>
        </form>
      )}
      {list.length > 0 && (
        <ul aria-label="Your dictionaries">
          {list.map((dictionary) => (
            <li key={dictionary.id}>
              <BookA size={15} aria-hidden="true" />
              <span>{dictionary.name}</span>
              <button
                className="icon"
                disabled={busy}
                aria-label={`Remove ${dictionary.name}`}
                title="Remove"
                onClick={() => void remove(dictionary)}
              >
                <Trash2 size={15} />
              </button>
            </li>
          ))}
        </ul>
      )}
      {error ? (
        <small role="alert">{error}</small>
      ) : (
        <small>
          For other languages: the .aff and .dic file of a{' '}
          <a href="https://github.com/LibreOffice/dictionaries" target="_blank" rel="noreferrer">
            Hunspell dictionary
          </a>
          .
        </small>
      )}
      <input
        ref={picker}
        hidden
        multiple
        type="file"
        accept=".aff,.dic"
        onChange={(event) => {
          const files = [...(event.target.files ?? [])]
          event.target.value = ''
          if (files.length) void run(async () => setAdding(await readDictionary(files)))
        }}
      />
    </div>
  )
}
