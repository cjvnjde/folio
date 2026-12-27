import { describe, expect, it } from 'vitest'
import { calloutMark } from '../../markdown/callouts'
import { calloutStyle } from './callouts'

describe('callouts', () => {
  it('styles known kinds in any case, synonyms alike and the rest as notes', () => {
    expect(calloutStyle('WARNING')).toEqual({ kind: 'warning', icon: 'warning' })
    expect(calloutStyle('tip').kind).toBe('tip')
    expect(calloutStyle('Danger').kind).toBe('caution')
    expect(calloutStyle('info').kind).toBe('note')
    expect(calloutStyle('recipe').kind).toBe('note')
  })

  it('reads the marker at the start only', () => {
    expect(calloutMark.exec('[!NOTE] With a title')?.slice(0, 2)).toEqual(['[!NOTE] ', 'NOTE'])
    expect(calloutMark.exec('See [!NOTE]')).toBeNull()
    expect(calloutMark.exec('[!]')).toBeNull()
  })
})
