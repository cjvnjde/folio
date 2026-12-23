import { Component, type ReactNode } from 'react'
import { LoadError } from '../lib/lazyPart'

/**
 * Keeps an error in one part of the page from emptying all of it, which is what
 * React does otherwise. Put one around every lazyPart, outside its Suspense.
 */
export class ErrorBoundary extends Component<{ children: ReactNode }, { message?: string }> {
  override state: { message?: string } = {}

  static getDerivedStateFromError(error: unknown) {
    return {
      message: error instanceof LoadError ? error.message : 'Something went wrong here. Reload to continue.',
    }
  }

  override render() {
    if (!this.state.message) return this.props.children
    return (
      <div className="loading">
        <div>
          <p role="alert">{this.state.message}</p>
          <button type="button" className="primary" onClick={() => location.reload()}>
            Reload Folio
          </button>
        </div>
      </div>
    )
  }
}
