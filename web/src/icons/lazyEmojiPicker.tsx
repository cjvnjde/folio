import { lazyPart } from '../lib/lazyPart'

export const LazyEmojiPicker = lazyPart(async () => (await import('./EmojiPicker')).EmojiPicker)

/** Placeholder matching EmojiPicker's structure so the popup keeps its size while loading. */
export function LoadingEmoji({ placeholder }: { placeholder: string }) {
  return (
    <>
      <input disabled aria-label={placeholder.replace(/…$/, '')} placeholder={placeholder} />
      <div className="emoji-groups" />
      <div className="emoji-list">
        <p className="muted" role="status">
          Loading emoji…
        </p>
      </div>
    </>
  )
}
