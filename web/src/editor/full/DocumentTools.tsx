import type { ReactNode } from 'react'
import { Download, Search } from 'lucide-react'
import type { Entry } from '../../api'
import { errorMessage } from '../../lib/errors'
import { useKeys } from '../../ui/commands'
import { forInputMethod } from '../../ui/inputMethod'
import { basename } from '../../vault/paths'
import { saveAsset } from '../media/asset'
import { useFileProps, type FullView } from '../parts/fullView'
import { FileSearch, FullTools, ToolGroup } from '../parts/FullTools'
import { Tool } from '../parts/ToolButtons'
import type { useDocumentSearch } from './useDocumentSearch'

/** The tools of an open Office file or e-book. Its search takes the place of the others. */
export function DocumentTools({
  page,
  entry,
  search: { search, input, look, step, open, end },
  children,
}: {
  page: FullView
  entry: Entry
  search: ReturnType<typeof useDocumentSearch>
  children?: ReactNode
}) {
  const { assetURL, onError } = useFileProps(page)
  const { shown: keysOf } = useKeys()
  async function download() {
    try {
      saveAsset(basename(entry.path), await assetURL(entry.id))
    } catch (error) {
      onError(errorMessage(error))
    }
  }
  return (
    <FullTools
      label="File tools"
      page={page}
      search={
        search && (
          <FileSearch
            label="Find in file"
            input={input}
            query={search.query}
            change={(query) => look(query)}
            press={(event) => {
              if (forInputMethod(event)) return
              if (event.key === 'Escape') end()
              else if (event.key === 'Enter' && event.target instanceof HTMLInputElement)
                step(event.shiftKey ? -1 : 1)
              else return
              event.preventDefault()
              event.stopPropagation()
            }}
            current={search.current + 1}
            total={search.matches.length}
            previous={() => step(-1)}
            next={() => step(1)}
            close={end}
          />
        )
      }
    >
      <ToolGroup>
        {children}
        <Tool name="Find in file" keys={keysOf('find')} icon={<Search />} act={() => open()} />
        {/* The menu of its own page has it. */}
        {page.note && <Tool name="Download" className="full-spare" icon={<Download />} act={download} />}
      </ToolGroup>
    </FullTools>
  )
}
