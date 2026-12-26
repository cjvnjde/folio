/**
 * The reason to stop following work of the server that goes on without this page. Any
 * other one stops the work itself.
 */
export const left = new DOMException('The page was closed.', 'AbortError')
