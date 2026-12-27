import { createPortal } from 'react-dom'
import { renderFile } from '../editor/files/fileVersion'
import { renderVersion } from '../editor/render/render'
import { PropertyList } from '../editor/properties/PropertyTable'
import { describeChange, historyBranches, mergeNote, versionText, type Change } from './history'
import { useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { diffLines } from 'diff'
import { ChevronRight, GitBranch, RotateCcw } from 'lucide-react'
import { assetPath, getHistory } from '../api'
import { Modal } from '../ui/Modal'
import { PanelHeader } from '../ui/PanelHeader'
import type { Entry, Revision } from '../api'
import type { Vault } from '../sync/types'
import type { EditorProps } from '../editor/types'
import { errorMessage } from '../lib/errors'
import { clock, day, fullDate } from '../vault/dates'
import { textLook } from '../vault/fileTypes'
import { label } from '../vault/titles'
import './history.css'

const sources: Record<string, string> = {
  assistant: 'Edited by AI',
  external: 'Edited outside Folio',
  git: 'Synced from Git',
  mcp: 'Edited over MCP',
  task: 'Scheduled task',
  cleanup: 'Not used in any note',
}

type RenderOptions = { dark: boolean; vault: Vault } & Pick<EditorProps, 'onLink' | 'onTag'>
function VersionContent({
  row,
  text,
  vault,
  dark,
  onLink,
  onTag,
}: RenderOptions & { row: Revision; text: string }) {
  const host = useRef<HTMLDivElement>(null)
  const { entries, assetURL, read } = vault
  const latest = useRef({ onLink, onTag })
  latest.current = { onLink, onTag }
  useEffect(
    () =>
      renderVersion(host.current!, {
        doc: { ...row, text },
        dark,
        entries,
        assetURL,
        read,
        onLink: (...args) => latest.current.onLink(...args),
        onTag: (name) => latest.current.onTag(name),
      }),
    [row, text, dark, entries, assetURL, read],
  )
  return (
    <>
      <PropertyList text={text} />
      <div className="fr-widget" ref={host} />
    </>
  )
}

/** The text that a file has now, with what is not saved yet. */
function useFileText(item: Entry, readAsset: Vault['readAsset']) {
  const { id, hash } = item
  const readable = item.kind === 'asset' && !item.deleted && !!textLook(item)
  const [text, setText] = useState<string>()
  useEffect(() => {
    let left = false
    // Without it, the newest version of the server is the best there is.
    if (readable)
      readAsset(id).then(
        (now) => left || setText(now),
        () => {},
      )
    return () => void (left = true)
  }, [id, hash, readable, readAsset])
  return text
}

function FileContent({ row, text, other }: { row: Revision; text?: string; other: boolean }) {
  const host = useRef<HTMLDivElement>(null)
  useEffect(
    () => renderFile(host.current!, { row, url: assetPath(row.id, row.revision), text, other }),
    [row, text, other],
  )
  return <div className="fr-widget" ref={host} />
}

export function Versions({
  item,
  vault,
  close,
  previewHost,
  dark,
  onLink,
  onTag,
}: {
  item: Entry
  close: () => void
  previewHost?: HTMLElement | null
} & RenderOptions) {
  const sidebar = previewHost !== undefined
  // The versions that are loaded, the newest first, and whether there are no older ones.
  const [{ rows, end }, setList] = useState<{ rows: Revision[]; end: boolean }>({ rows: [], end: false })
  const [selected, select] = useState<Revision>()
  const isNote = item.kind === 'note'
  const [chosen, setMode] = useState<'preview' | 'source' | 'compare'>(
    sidebar || !isNote ? 'preview' : 'compare',
  )
  const [alternative, setAlternative] = useState(false)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const request = useRef<AbortController | null>(null)
  async function load(before = 0) {
    request.current?.abort()
    const { signal } = (request.current = new AbortController())
    setBusy(true)
    setError('')
    try {
      const page = await getHistory(item.id, before, signal)
      if (signal.aborted) return
      setList((list) => {
        const oldest = page.at(-1)?.revision ?? 0
        const end = !page.length || oldest === 1
        if (before) return { rows: [...list.rows, ...page], end }
        // A save brings the newest versions again. The older ones that were loaded stay
        // below them, unless some would be missing in between.
        const older = list.rows.filter((r) => r.revision < oldest)
        return older[0]?.revision === oldest - 1
          ? { rows: [...page, ...older], end: list.end }
          : { rows: page, end }
      })
    } catch (e) {
      if (!signal.aborted) setError(errorMessage(e))
    } finally {
      if (!signal.aborted) setBusy(false)
    }
  }
  // Keep a preview stable even while the live editor receives new revisions.
  const revision = selected || !sidebar ? undefined : item.revision
  const loadNewest = useEffectEvent(() => {
    if (item.revision > 0 && (!sidebar || !selected)) void load()
  })
  useEffect(() => {
    loadNewest()
    return () => request.current?.abort()
  }, [item.id, revision])
  const branches = useMemo(() => historyBranches(rows), [rows])
  const row = selected ?? (sidebar ? undefined : rows[0])
  const text = alternative ? row?.alternative : row && versionText(row)
  const file = useFileText(item, vault.readAsset) ?? (rows.length ? versionText(rows[0]) : undefined)
  const current = isNote ? (vault.doc?.id === item.id ? vault.doc.text : '') : file
  // The version that the note has now can't be compared with it, nor a picture.
  const differs = text !== undefined && current !== undefined && text !== current
  const mode = chosen === 'compare' && !differs ? 'preview' : chosen
  const earlier = rows.find((r) => (r.text ?? '') !== current)
  const changes = useMemo(
    () => (mode === 'compare' ? diffLines(current!, text!, { timeout: 300 }) : undefined),
    [mode, current, text],
  )
  // A long note is compared from its first change on.
  const article = useRef<HTMLElement>(null)
  useLayoutEffect(() => {
    if (changes) article.current?.querySelector('ins, del')?.scrollIntoView()
  }, [changes])
  async function restore(version: Revision) {
    setBusy(true)
    setError('')
    try {
      if (alternative) {
        if (!isNote) await vault.editAsset(item.id, async () => text!)
        else if (vault.doc?.id !== item.id) throw new Error('Open this note before restoring')
        else vault.edit(item.id, text!)
        await vault.flush()
      } else await vault.restore(item.id, version)
      close()
    } catch (e) {
      setError(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }
  function choose(version?: Revision) {
    select(version)
    setAlternative(false)
    if (!version) setMode('preview')
  }
  // Versions never change, so each one is compared only once.
  const described = useRef(new Map<string, Change[]>())
  function changesSince(r: Revision, first = r) {
    const before = first.branchFrom
      ? rows.find((other) => other.revision === first.branchFrom)
      : rows[rows.indexOf(first) + 1]
    const key = `${r.revision}-${before?.revision}`
    const found = described.current.get(key) ?? describeChange(r, before)
    described.current.set(key, found)
    return found
  }
  // An entry for several saves says what they changed together.
  function choice(r: Revision, first?: Revision) {
    // The cleanup also brings a file back, once something needs it.
    const source = (r.source !== 'cleanup' || r.deleted) && sources[r.source]
    const notes = [r.revision === item.revision && 'Current', source, mergeNote(r) && 'Merged']
    const change = changesSince(r, first)
    return (
      <button
        key={r.revision}
        aria-pressed={r.revision === row?.revision}
        disabled={busy}
        onClick={() => choose(r)}
      >
        <span className="history-save">
          <time dateTime={r.at} title={fullDate(r.at)}>
            {clock(r.at)}
          </time>
          <small title={r.actor}>{notes.filter(Boolean).join(' · ')}</small>
          <small>v{r.revision}</small>
        </span>
        {!!change.length && (
          <span className="history-change">
            {change.map(({ text, kind }, i) =>
              kind === 'added' ? (
                <ins key={i}>{text}</ins>
              ) : kind === 'removed' ? (
                <del key={i}>{text}</del>
              ) : (
                text
              ),
            )}
          </span>
        )}
      </button>
    )
  }
  const list = (
    <>
      {branches.map(({ parent, groups }) => {
        const origin = parent && rows.find((r) => r.revision === parent)
        const tip = groups[0][0].revision
        return (
          <div key={tip} className={branches.length > 1 ? 'history-branch' : undefined}>
            {(!!parent || branches.length > 1) && (
              <div className="history-fork">
                <GitBranch size={14} />
                {parent ? (
                  <>
                    Branch from{' '}
                    {origin ? (
                      <button disabled={busy} onClick={() => choose(origin)}>
                        v{parent}
                      </button>
                    ) : (
                      'v' + parent
                    )}
                  </>
                ) : groups.at(-1)?.at(-1)?.revision === 1 ? (
                  'Original branch'
                ) : (
                  'Earlier edits'
                )}
              </div>
            )}
            {groups.map((group, i) => (
              <div className="history-group" key={group[0].revision}>
                {(!i || day(group[0].at) !== day(groups[i - 1][0].at)) && <h3>{day(group[0].at)}</h3>}
                {choice(group[0], group.at(-1))}
                {group.length > 1 && (
                  <details>
                    <summary>
                      <ChevronRight size={13} />
                      {group.length - 1} earlier {group.length === 2 ? 'save' : 'saves'}
                    </summary>
                    {group.slice(1).map((r) => choice(r))}
                  </details>
                )}
              </div>
            ))}
          </div>
        )
      })}
      {!end && item.revision > 0 && (
        <button disabled={busy} onClick={() => load(rows.at(-1)?.revision)}>
          {busy ? 'Loading…' : error ? 'Try again' : 'Older versions'}
        </button>
      )}
    </>
  )
  const preview = row && (
    <section className="history-preview" aria-label="Version preview">
      <header>
        {sidebar && <button onClick={() => choose()}>Back</button>}
        <strong>v{row.revision}</strong>
        {isNote && (
          <button
            aria-pressed={mode === 'source'}
            onClick={() => setMode(mode === 'source' ? 'preview' : 'source')}
          >
            Source
          </button>
        )}
        {differs && (
          <button
            aria-pressed={mode === 'compare'}
            onClick={() => setMode(mode === 'compare' ? 'preview' : 'compare')}
          >
            Compare
          </button>
        )}
        <button
          className="primary"
          disabled={
            busy ||
            (!alternative && !item.deleted && item.revision === row.revision && (!isNote || text === current))
          }
          onClick={() => restore(row)}
        >
          <RotateCcw size={15} />
          Restore
        </button>
      </header>
      <article ref={article} key={row.revision + '-' + mode} className={isNote ? undefined : 'is-file'}>
        {error && <p role="alert">{error}</p>}
        {isNote && <h2 title={row.path}>{label(row)}</h2>}
        {mergeNote(row) && <p>{mergeNote(row)}</p>}
        {row.alternative !== undefined && (
          <label className="row">
            <input type="checkbox" checked={alternative} onChange={(e) => setAlternative(e.target.checked)} />
            Review automatic merge · alternative
          </label>
        )}
        {mode === 'compare' && !changes && <p>The two texts differ too much to mark the changes.</p>}
        {mode !== 'preview' ? (
          <pre>
            {changes
              ? changes.map((part, i) =>
                  part.removed ? (
                    <del key={i}>{part.value}</del>
                  ) : part.added ? (
                    <ins key={i}>{part.value}</ins>
                  ) : (
                    part.value
                  ),
                )
              : text}
          </pre>
        ) : !isNote ? (
          item.kind === 'asset' && <FileContent row={row} text={text} other={alternative} />
        ) : text ? (
          <VersionContent row={row} text={text} vault={vault} dark={dark} onLink={onLink} onTag={onTag} />
        ) : (
          <p>Empty note</p>
        )}
      </article>
    </section>
  )
  if (sidebar)
    return (
      <>
        <PanelHeader title="Version history" close={close}>
          {!row && earlier && (
            <button
              disabled={busy}
              onClick={() => {
                choose(earlier)
                setMode('compare')
              }}
            >
              Compare
            </button>
          )}
        </PanelHeader>
        <div className="context-body history-list">
          {!item.revision && <p>History appears after the first sync.</p>}
          {error && !row && <div role="alert">{error}</div>}
          {list}
        </div>
        {previewHost && preview && createPortal(preview, previewHost)}
      </>
    )
  return (
    <Modal title="Version history" close={close} size="large">
      {error && !row && <p role="alert">{error}</p>}
      <div className="versions">
        <aside>{list}</aside>
        {preview}
      </div>
    </Modal>
  )
}
