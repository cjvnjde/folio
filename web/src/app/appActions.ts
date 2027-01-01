import type { Document, Entry, OpenFile, UIAction } from '../api'
import type { ChatPlace } from '../chats/useOwnChat'
import { fullKind } from '../editor/full/openFile'
import type { FilePlace } from '../editor/parts/fullView'
import type { EditorRef } from '../editor/types'
import type { Vault } from '../sync/types'
import type { Preferences } from './preferences'
import type { Panels } from './usePanels'
import type { OpenOptions } from './usePageNavigation'

/** UTF-16 offset of the start of a 1-based line in text. */
export function lineOffset(text: string, line: number): number {
  if (line <= 1 || !text) return 0
  let current = 1
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) === 10) {
      current++
      if (current === line) return i + 1
    }
  }
  const last = text.lastIndexOf('\n')
  return last < 0 ? 0 : last + 1
}

/** Finds quote in text, preferring the occurrence closest to hint when repeated. */
export function locateQuote(
  text: string,
  quote: string,
  hint?: number,
): { from: number; to: number } | undefined {
  if (!quote) return undefined
  if (hint !== undefined && hint >= 0 && text.startsWith(quote, hint)) {
    return { from: hint, to: hint + quote.length }
  }
  let best = -1
  let distance = Infinity
  for (let at = text.indexOf(quote); at >= 0; at = text.indexOf(quote, at + 1)) {
    const d = hint === undefined ? 0 : Math.abs(at - hint)
    if (d < distance) {
      best = at
      distance = d
      if (hint === undefined || d === 0) break
    }
  }
  return best < 0 ? undefined : { from: best, to: best + quote.length }
}

const themes = new Set(['light', 'dark', 'system'])
const widths = new Set(['narrow', 'medium', 'wide'])

export interface AppActionEnv {
  vault: Vault
  doc: Document | null
  item?: Entry
  editor: EditorRef
  panels: Panels
  update: (changes: Partial<Preferences>) => void
  open: (page: string, options?: OpenOptions) => Promise<boolean>
  openBeside: (id: string, place?: OpenOptions, chat?: ChatPlace) => Promise<boolean>
  reveal: (path: string) => void
  showChat: (chat: ChatPlace) => void
  newChat: () => Promise<void>
  showChatPanel: () => void
  showHistory: (hasNote: boolean) => void
  placeChat: (place: 'beside' | 'over' | 'fullscreen' | 'minimized', chat?: ChatPlace) => void
  openSettings: (section?: string) => void
  openTrash: () => void
  openSearch: (tag?: string, query?: string) => void
  openList: (type: 'tasks' | 'skills') => void
  closeDialog: () => void
  openFileNow: () => OpenFile | undefined
  leaveOpenFile: () => Promise<boolean> | undefined
  findInOpenFile: (query?: string) => void
  exportNotePdf: (doc: Document) => void
}

function resolveEntry(action: UIAction, env: AppActionEnv, hasJump: boolean): Entry | undefined {
  const { vault, doc } = env
  if (action.entryId) {
    const byId = vault.entries.find((e) => e.id === action.entryId && !e.deleted)
    if (byId) return byId
  }
  if (action.path) {
    const byPath = vault.at(action.path)
    if (byPath && !byPath.deleted) return byPath
  }
  if (!hasJump && !action.exportPdf) return undefined
  const openFile = env.openFileNow()
  const hasFileJump = !!(action.page || action.place)
  if (hasFileJump && openFile) {
    return vault.entries.find((e) => e.id === openFile.id && !e.deleted)
  }
  if (doc && !hasFileJump) return doc
  if (openFile && !action.heading && !action.comment && !action.exportPdf) {
    return vault.entries.find((e) => e.id === openFile.id && !e.deleted)
  }
  return undefined
}

/** Runs browser-only UI actions requested by the assistant in order. */
export async function runUIActions(
  actions: UIAction[],
  env: AppActionEnv,
  fromChat?: ChatPlace,
): Promise<void> {
  // The editor can show another note than the one that was open, once an action went there.
  let left = false
  const inEditor = (id: string) => (!left && id === env.doc?.id ? env.editor.current : null)
  for (const action of actions) {
    // 1. Preferences and view toggles.
    const prefPatch: Partial<Preferences> = {}
    if (action.theme && themes.has(action.theme)) prefPatch.theme = action.theme as Preferences['theme']
    if (
      action.fontSize !== undefined &&
      Number.isInteger(action.fontSize) &&
      (action.fontSize === 0 || (action.fontSize >= 12 && action.fontSize <= 24))
    )
      prefPatch.fontSize = action.fontSize
    if (action.contentWidth && widths.has(action.contentWidth))
      prefPatch.contentWidth = action.contentWidth as Preferences['contentWidth']
    if (action.revealMarkup !== undefined) prefPatch.revealMarkup = action.revealMarkup
    if (action.invisibles !== undefined) prefPatch.invisibles = action.invisibles
    if (action.spelling !== undefined) prefPatch.spelling = action.spelling
    if (action.source !== undefined) prefPatch.source = action.source
    if (Object.keys(prefPatch).length) env.update(prefPatch)

    if (action.sidebar !== undefined) env.panels.showTree(action.sidebar)
    if (action.outline !== undefined) env.panels.showOutline(action.outline)

    // 2. Navigation and jumping to a place.
    const hasJump = !!(
      action.heading ||
      action.line ||
      action.quote ||
      action.comment ||
      action.page ||
      action.place
    )
    let openedNoteId: string | undefined
    let hasNote = !!env.doc
    let findHandled = false

    if (action.chat) {
      left = true
      if (action.chat === 'new') await env.newChat()
      else
        env.showChat({
          id: action.chat,
          documentId: action.chatDocumentId || undefined,
          folder: action.chatFolder || undefined,
        })
      hasNote = !!action.chatDocumentId && !action.chatFolder
    } else if (action.folder && action.path) {
      env.reveal(action.path)
    } else {
      const entry = resolveEntry(action, env, hasJump)
      if (entry && entry.kind === 'note') {
        openedNoteId = entry.id
        hasNote = true
        let anchor: string | number | undefined
        let to: number | undefined
        if (action.comment) {
          anchor = `comment-${action.comment}`
        } else if (action.heading) {
          anchor = action.heading
        } else if (action.line || action.quote) {
          const text = inEditor(entry.id)?.getText() ?? (await env.vault.read(entry.id)).text
          if (action.line) anchor = lineOffset(text, action.line)
          else if (action.quote) {
            const hit = locateQuote(text, action.quote, action.from)
            if (hit) {
              anchor = hit.from
              to = hit.to
            }
          }
        }
        if (action.find !== undefined) findHandled = true
        const options: OpenOptions = {
          anchor,
          to,
          find: action.find,
          focus: action.find === undefined && !fromChat,
        }
        if (entry.id === env.doc?.id) {
          if (env.openFileNow()) await env.leaveOpenFile()
          await env.open(entry.id, options)
        } else if (fromChat) {
          await env.openBeside(entry.id, options, fromChat)
        } else {
          await env.open(entry.id, options)
        }
        left ||= entry.id !== env.doc?.id
      } else if (entry && entry.kind === 'asset') {
        const placeText = action.place || (action.line ? `line ${action.line}` : undefined)
        const filePlace: FilePlace | undefined =
          action.page || action.quote || placeText || action.find !== undefined
            ? {
                page: action.page || undefined,
                words: action.quote || undefined,
                place: placeText,
                find: action.find,
              }
            : undefined
        if (action.find !== undefined) findHandled = true
        if (env.doc && fullKind(entry)) {
          env.editor.current?.openFile(entry.id, filePlace)
        } else {
          const anchor = action.page ? `page=${action.page}` : undefined
          const place = filePlace
            ? { words: filePlace.words, place: filePlace.place, find: filePlace.find }
            : undefined
          if (fromChat) await env.openBeside(entry.id, { anchor, place }, fromChat)
          else await env.open(entry.id, { anchor, place })
        }
      }
    }

    // 3. Panels and chat placement.
    switch (action.panel) {
      case 'backlinks':
        env.panels.showSide('Backlinks')
        break
      case 'history':
        env.showHistory(hasNote)
        break
      case 'comments':
        env.panels.showSide('Comments')
        break
      case 'chat':
        env.showChatPanel()
        break
      case 'none':
        env.panels.showSide(null)
        break
      default:
        break
    }
    if (
      action.chatPlace === 'beside' ||
      action.chatPlace === 'over' ||
      action.chatPlace === 'fullscreen' ||
      action.chatPlace === 'minimized'
    ) {
      env.placeChat(action.chatPlace, fromChat)
    }

    // 4. Dialogs.
    switch (action.dialog) {
      case 'none':
        env.closeDialog()
        break
      case 'settings':
        env.openSettings(action.section || undefined)
        break
      case 'trash':
        env.openTrash()
        break
      case 'search':
        if (action.section?.startsWith('#')) env.openSearch(action.section.slice(1))
        else env.openSearch(undefined, action.section || undefined)
        break
      case 'tasks':
      case 'skills':
        env.openList(action.dialog)
        break
      default:
        break
    }

    // 5. One-off triggers.
    if (action.find !== undefined && !findHandled) {
      if (env.openFileNow()) env.findInOpenFile(action.find)
      else env.editor.current?.find(action.find)
    }
    if (action.exportPdf) {
      const targetId = openedNoteId ?? env.doc?.id
      if (targetId) {
        const text = inEditor(targetId)?.getText()
        const target = env.doc && text !== undefined ? { ...env.doc, text } : await env.vault.read(targetId)
        env.exportNotePdf(target)
      }
    }
  }
}
