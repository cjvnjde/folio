// @vitest-environment jsdom
import { act, type ReactNode } from 'react'
import { expect, it, vi } from 'vitest'
import type { Document, Entry } from '../api'
import type { Vault } from '../sync/types'
import { render } from '../ui/testing'
import { SkillList } from './SkillList'

vi.mock('../ui/Modal', () => ({
  Modal: ({ title, children }: { title: string; children: ReactNode }) => (
    <div>
      <h2>{title}</h2>
      {children}
    </div>
  ),
}))

const entry = (path: string, kind: Entry['kind'] = path.endsWith('.md') ? 'note' : 'folder'): Entry => ({
  id: path,
  path,
  kind,
  revision: 1,
  size: 1,
  hash: '',
})

it('lists single-note and folder skills with metadata, opens them, and creates a new skill', async () => {
  const texts: Record<string, string> = {
    'Skills/Meeting notes.md':
      '---\ndescription: Turn rough notes into minutes\nfolder: [Work, Clients]\n---\nBody',
    'Skills/Literature review/SKILL.md': '---\ndescription: Systematic review\nmanual: true\n---\nBody',
  }
  const entries = [
    entry('Skills'),
    entry('Skills/Meeting notes.md'),
    entry('Skills/Literature review'),
    entry('Skills/Literature review/SKILL.md'),
    entry('Skills/Literature review/references/PRISMA.md'),
  ]
  const created = entry('Skills/Untitled.md')
  const vault = {
    entries,
    read: vi.fn(async (id: string) => ({ text: texts[id] ?? '' }) as Document),
    create: vi.fn(async () => created),
  } as unknown as Vault
  const open = vi.fn()
  const onCreated = vi.fn()
  const close = vi.fn()

  const { host } = render(<SkillList {...{ vault, open, onCreated, close }} />)
  await act(async () => {})

  const rows = [...host.querySelectorAll('.task-row')]
  expect(rows).toHaveLength(2)
  expect(rows[0].textContent).toContain('Literature review')
  expect(rows[0].textContent).toContain('Systematic review')
  expect(rows[0].textContent).toContain('Manual only')
  expect(rows[0].textContent).toContain('1 file')
  expect(rows[1].textContent).toContain('Meeting notes')
  expect(rows[1].textContent).toContain('Work, Clients')

  await act(async () => {
    rows[1].querySelector<HTMLButtonElement>('.task-name')!.click()
  })
  expect(open).toHaveBeenCalledWith('Skills/Meeting notes.md')

  const newButton = [...host.querySelectorAll('button')].find((b) => b.textContent?.includes('New skill'))!
  await act(async () => {
    newButton.click()
  })
  expect(vault.create).toHaveBeenCalledWith('Skills/Untitled.md', 'note', '---\ndescription: ""\n---\n\n')
  expect(close).toHaveBeenCalled()
  expect(onCreated).toHaveBeenCalledWith(created)
})
