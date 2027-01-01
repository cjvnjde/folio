import { useEffectEvent, useLayoutEffect } from 'react'
import type { FilePlace, FullView } from '../parts/fullView'
import { watchPlace } from './keptPlace'

/**
 * Takes an open Office file or e-book to where it was left, here or on another device, and to
 * each place that something outside of it leads to. It gets the focus once it is there.
 */
export function useArrivals(
  page: FullView,
  id: string,
  { goBack, go }: { goBack: () => void; go: (place: FilePlace) => void },
) {
  const back = useEffectEvent(goBack)
  const arrive = useEffectEvent(go)
  useLayoutEffect(() => {
    back()
    page.shows((place) => arrive(place))
    page.takeFocus()
    const stop = watchPlace(id, () => back())
    return () => {
      stop()
      page.shows()
    }
  }, [page, id])
}
