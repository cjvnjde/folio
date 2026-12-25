import { Component, type ReactNode } from 'react'
import { LoadError } from '../lib/lazyPart'

interface Props {
  children: ReactNode
  /**
   * For a part that has no place of its own on the page, because it draws into other
   * elements: where its message goes. Without it, the message takes the place of the part.
   */
  place?: (message: ReactNode) => ReactNode
  /** Called once when the part fails. */
  failed?: () => void
}

/**
 * Keeps an error in one part of the page from emptying all of it, which is what
 * React does otherwise. Put one around every lazyPart, outside its Suspense.
 */
export class ErrorBoundary extends Component<Props, { message?: string }> {
  override state: { message?: string } = {}

  static getDerivedStateFromError(error: unknown) {
    return {
      message: error instanceof LoadError ? error.message : 'Something went wrong here. Reload to continue.',
    }
  }

  override componentDidCatch() {
    this.props.failed?.()
  }

  override render() {
    if (!this.state.message) return this.props.children
    const message = (
      <div className="loading">
        <div>
          <p role="alert">{this.state.message}</p>
          <button type="button" className="primary" onClick={() => location.reload()}>
            Reload Folio
          </button>
        </div>
      </div>
    )
    return this.props.place ? this.props.place(message) : message
  }
}
