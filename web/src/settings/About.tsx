import { release } from '../lib/release'

export function About({ deployed, pending }: { deployed?: string; pending: number }) {
  return (
    <div className="facts" data-setting-id="about">
      <div>
        Folio <span>{release}</span>
      </div>
      {deployed && (
        <>
          <div>
            Deployed <span>{deployed}</span>
          </div>
          {pending ? (
            <small>Finish syncing your changes before reloading.</small>
          ) : (
            <button className="secondary" onClick={() => location.reload()}>
              Reload Folio
            </button>
          )}
        </>
      )}
    </div>
  )
}
