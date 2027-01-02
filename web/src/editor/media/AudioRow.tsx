import { useRef } from 'react'
import { Menu } from '@base-ui/react/menu'
import { Captions, Download, ExternalLink, Ellipsis, Link, MessageSquarePlus, Trash2 } from 'lucide-react'
import { MenuPopup, MenuRoot } from '../../ui/MenuPopup'
import { AudioPill, AudioPlayer, AudioVolumeControl } from '../../voice/AudioPlayer'
import { useTranscription, type VoiceNotes } from '../../voice/voiceNotes'

interface Actions {
  download?: () => void
  open?: () => void
  comment?: () => void
  asLink?: () => void
  remove?: () => void
  /** Gets the words of the recording into the note. */
  voice?: { notes: VoiceNotes; note: string; asset: string }
}

function Transcribe({ notes, note, asset }: NonNullable<Actions['voice']>) {
  const now = useTranscription(notes, asset)
  if (now || !notes.transcribes) return null
  return (
    <Menu.Item onClick={() => notes.transcribe(asset, note)}>
      <Captions /> Transcribe
    </Menu.Item>
  )
}

/** An audio file in a note: one line to play it, or a compact pill inline, with everything else in a menu. */
export function AudioRow({
  name,
  label,
  url,
  inline,
  actions,
}: {
  name: string
  label?: string
  url?: string
  inline?: boolean
  actions: Actions
}) {
  const { voice, comment, asLink, download, open, remove } = actions
  const more = useRef<HTMLButtonElement>(null)
  const title = (label && label !== name ? label : name.replace(/\.[^.]+$/, '')) || name
  const menu = (
    <MenuRoot>
      <Menu.Trigger
        ref={more}
        className={inline ? 'audio-pill-more' : 'icon'}
        aria-label="Audio actions"
        title="Audio actions"
      >
        <Ellipsis />
      </Menu.Trigger>
      {/* Only return focus on keyboard close, and never to an unmounted trigger. */}
      <MenuPopup
        label="Audio actions"
        align="end"
        finalFocus={(way) => way === 'keyboard' && !!more.current?.isConnected}
      >
        <AudioVolumeControl />
        <Menu.Separator />
        {voice && <Transcribe {...voice} />}
        {comment && (
          <Menu.Item onClick={comment}>
            <MessageSquarePlus /> Comment
          </Menu.Item>
        )}
        {asLink && (
          <Menu.Item onClick={asLink}>
            <Link /> Show as link
          </Menu.Item>
        )}
        {open && (
          <Menu.Item onClick={open}>
            <ExternalLink /> Open original
          </Menu.Item>
        )}
        {download && (
          <Menu.Item onClick={download}>
            <Download /> Download
          </Menu.Item>
        )}
        {remove && (
          <>
            <Menu.Separator />
            <Menu.Item className="danger" onClick={remove}>
              <Trash2 /> Delete
            </Menu.Item>
          </>
        )}
      </MenuPopup>
    </MenuRoot>
  )
  if (inline) return <AudioPill url={url} label={title} trailing={menu} />
  return (
    // Safari never focuses a slider, so without this the note would take the focus, and a phone
    // would show its keyboard.
    <span className="audio-row" role="group" aria-label={name} tabIndex={-1}>
      <AudioPlayer url={url}>
        <span className="audio-name" title={name}>
          {title}
        </span>
      </AudioPlayer>
      {menu}
    </span>
  )
}
