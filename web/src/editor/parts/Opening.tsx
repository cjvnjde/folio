/** In place of a file: what is wrong with it, or that it is on its way, once that takes a while. */
export const Opening = ({ problem }: { problem?: string }) => (
  <div className={problem ? 'loading' : 'loading is-late'}>{problem || 'Opening…'}</div>
)
