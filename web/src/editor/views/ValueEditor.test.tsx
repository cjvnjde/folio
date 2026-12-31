// @vitest-environment jsdom
import { expect, it, vi } from 'vitest'
import type { Entry } from '../../api'
import { render, type } from '../../ui/testing'
import { ValueEditor } from './ValueEditor'
import { readSettings } from './viewSettings'
import { selectRows, summarize } from './views'

it('offers a value with an accent, however the note that has it stores the accent', () => {
  // A Mac can store "ü" as a "u" with a separate mark.
  const munich = 'München'.normalize('NFD')
  const note = (path: string): Entry => ({ kind: 'note', path, id: path, revision: 1, hash: '', size: 1 })
  const notes = new Map(
    [munich, 'Rome'].map((city) => [note(`${city}.md`), summarize(`---\ncity: ${city}\n---\n`, false)]),
  )
  const cell = document.body.appendChild(document.createElement('div'))
  const [row] = selectRows(readSettings('layout: table'), notes)
  render(<ValueEditor row={row} name="city" cell={cell} notes={notes} tasks={false} onClose={vi.fn()} />)
  const field = document.querySelector<HTMLInputElement>('.view-editor input')!
  type(field, 'mün')
  expect([...document.querySelectorAll('[role=option]')].map((one) => one.textContent)).toEqual([munich])
})
