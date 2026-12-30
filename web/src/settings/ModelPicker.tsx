import { useMemo, useRef, useState } from 'react'
import { Combobox } from '@base-ui/react/combobox'
import { Plus, RefreshCw, Search } from 'lucide-react'
import type { AvailableModel, ModelPrice, ProviderInfo } from '../api'
import { splitModelRef } from '../lib/modelName'
import { BackCloses } from '../ui/BackCloses'
import { useMenuHost } from '../ui/useMenuHost'
import { fullDate } from '../vault/dates'
import { ModelName } from './ModelName'
import { matching, type ModelUse } from './models'
import type { Catalog } from './useCatalog'

// More are drawn while someone scrolls. Providers have hundreds.
const page = 40

/** Like $4, $0.30 and $0.035. */
const dollars = (amount: number) => '$' + String(+amount.toPrecision(3)).replace(/\.\d$/, '$&0')
const costs = ({ read, written }: ModelPrice) =>
  read || written ? `${dollars(read)} / ${dollars(written)}` : 'Free'

/** A plus that searches all models of the configured providers that fit a use, and adds one. */
export function ModelPicker({
  use,
  taken,
  endpoint,
  providers,
  catalog: { models = [], problems, fetched, loading, error, load },
  add,
}: {
  use: ModelUse
  /** The models that are on already. */
  taken: string[]
  endpoint: string
  providers?: readonly ProviderInfo[]
  catalog: Catalog
  add: (model: AvailableModel) => void
}) {
  const trigger = useRef<HTMLButtonElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const host = useMenuHost(trigger)
  const [open, setOpen] = useState(false)
  const [typed, setTyped] = useState('')
  const [selectedProvider, setSelectedProvider] = useState<string | null>(null)
  const [limit, setLimit] = useState(page)
  const activeProviders = useMemo(() => (providers ?? []).filter((p) => p.status === 'active'), [providers])
  const multi = activeProviders.length > 1
  const fitting = useMemo(
    () =>
      open
        ? models.filter(
            (model) =>
              use.fits(model) &&
              !taken.includes(model.id) &&
              (selectedProvider === null || splitModelRef(model.id).providerId === selectedProvider),
          )
        : [],
    [open, models, use, taken, selectedProvider],
  )
  const found = useMemo(() => matching(fitting, typed), [fitting, typed])
  // The list keeps its content while it fades.
  const last = useRef(found)
  if (open) last.current = found
  const shown = last.current.slice(0, limit)
  const label = `Add a model: ${use.name}`
  const sourceLabel = multi ? `${activeProviders.length} providers` : endpoint.replace(/^https?:\/\//, '')
  return (
    <Combobox.Root<AvailableModel>
      items={shown}
      filter={null}
      value={null}
      onValueChange={(model) => model && add(model)}
      itemToStringLabel={(model) => model.id}
      isItemEqualToValue={(a, b) => a.id === b.id}
      inputValue={typed}
      onInputValueChange={(text) => {
        setTyped(text)
        setLimit(page)
        if (list.current) list.current.scrollTop = 0
      }}
      open={open}
      onOpenChange={(next) => {
        setOpen(next)
        if (next) {
          setLimit(page)
          setSelectedProvider(null)
        }
      }}
      autoHighlight
      onItemHighlighted={(model) => {
        // The arrow keys come to the end without scrolling there first.
        if (model && shown.indexOf(model) >= limit - 3) setLimit(limit + page)
      }}
    >
      <Combobox.Trigger ref={trigger} className="icon" aria-label={label} title={label}>
        <Plus />
      </Combobox.Trigger>
      <Combobox.Portal container={host} className="contents">
        <Combobox.Positioner
          className="z-50"
          positionMethod="fixed"
          align="end"
          sideOffset={5}
          collisionPadding={16}
        >
          <Combobox.Popup className="menu model-picker" aria-label={label}>
            <div className="model-search">
              <label className="field">
                <Search size={15} />
                <Combobox.Input
                  aria-label="Search models"
                  placeholder={fitting.length ? `Search ${fitting.length} models…` : 'Search models…'}
                  autoComplete="off"
                  spellCheck={false}
                />
              </label>
              <button
                type="button"
                className="icon"
                disabled={loading}
                aria-label="Load the models again"
                title={'Load the models again' + (fetched ? `. Last time: ${fullDate(fetched)}` : '')}
                onClick={() => void load()}
              >
                <RefreshCw className={loading ? 'is-turning' : undefined} />
              </button>
            </div>
            {multi && (
              <div className="model-filters" role="group" aria-label="Filter by provider">
                <button
                  type="button"
                  aria-pressed={selectedProvider === null}
                  onClick={() => {
                    setSelectedProvider(null)
                    setLimit(page)
                  }}
                >
                  All
                </button>
                {activeProviders.map((p) => (
                  <button
                    key={p.id || 'env-default'}
                    type="button"
                    aria-pressed={selectedProvider === p.id}
                    onClick={() => {
                      setSelectedProvider(p.id)
                      setLimit(page)
                    }}
                  >
                    {p.name}
                  </button>
                ))}
              </div>
            )}
            <Combobox.List
              ref={list}
              onScroll={({ currentTarget: { scrollTop, clientHeight, scrollHeight } }) => {
                if (scrollTop + clientHeight > scrollHeight - 400 && limit < found.length)
                  setLimit(limit + page)
              }}
            >
              {(model: AvailableModel) => (
                <Combobox.Item key={model.id} value={model}>
                  <ModelName
                    id={model.id}
                    providers={providers}
                    provider={multi ? model.provider : undefined}
                  />
                  {model.price && <small>{costs(model.price)}</small>}
                </Combobox.Item>
              )}
            </Combobox.List>
            {!found.length && open && (
              <div className="muted model-none" role="status">
                {fitting.length
                  ? 'No matching models'
                  : loading
                    ? 'Loading…'
                    : !error && 'No models for this'}
              </div>
            )}
            {error && (
              <div role="alert" className="model-none">
                {error}
              </div>
            )}
            {!!problems?.length && (
              <small className="model-none" role="status">
                Could not reach {problems.map((p) => p.name).join(', ')}.
              </small>
            )}
            <small className="model-source">
              <span>{sourceLabel}</span>
              {fitting.some((model) => model.price) && <span>$ per million tokens: reads / writes</span>}
            </small>
            {open && <BackCloses />}
          </Combobox.Popup>
        </Combobox.Positioner>
      </Combobox.Portal>
    </Combobox.Root>
  )
}
