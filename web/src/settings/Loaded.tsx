import { type ReactNode } from 'react'
import { type PersonalState } from './usePersonal'

/** Shows what is stored about the owner once it is here. */
export function Loaded({
  state,
  children,
}: {
  state: PersonalState
  children: (personal: NonNullable<PersonalState['personal']>) => ReactNode
}) {
  const { personal, error, load } = state
  if (personal) return children(personal)
  if (!error) return <small role="status">Loading…</small>
  return (
    <p role="alert">
      {error}{' '}
      <button className="secondary" onClick={() => void load()}>
        Try again
      </button>
    </p>
  )
}
