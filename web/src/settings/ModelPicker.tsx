import { Fragment, useMemo, useRef, useState } from 'react'
import { Combobox } from '@base-ui/react/combobox'
import { Check, ChevronDown, Plus, RefreshCw, Search } from 'lucide-react'
import type { AvailableModel, ModelPrice, ProviderInfo } from '../api'
import { splitModelRef } from '../lib/modelName'
import { BackCloses } from '../ui/BackCloses'
import { useMenuHost } from '../ui/useMenuHost'
import { fullDate } from '../vault/dates'
import { ModelName } from './ModelName'
import { matching, type ModelUse } from './models'
import type { Catalog } from './useCatalog'
import './connections.css'
import './model-settings.css'

// More are drawn while someone scrolls. Providers have hundreds.
const page = 40

/** Like $4, $0.30 and $0.035. */
const dollars = (amount: number) => '$' + String(+amount.toPrecision(3)).replace(/\.\d$/, '$&0')
const costs = ({ read, written }: ModelPrice) =>
  read || written ? `${dollars(read)} / ${dollars(written)}` : 'Free'

interface SharedProps {
  endpoint: string
  providers?: readonly ProviderInfo[]
  catalog: Catalog
}

interface AddProps extends SharedProps {
  use: ModelUse
  /** The models that are on already. */
  taken: string[]
  add: (model: AvailableModel) => void
}

interface SelectProps extends SharedProps {
  /** Accessible name for the picker popup (and trigger when aria-labelledby is omitted). */
  label: string
  'aria-labelledby'?: string
  /** Which catalog models fit this picker. */
  fits: (model: AvailableModel) => boolean
  /** Currently selected model ID, or '' when off/unset. */
  value: string
  /** Shown in the trigger when value is empty. */
  placeholder?: string
  /** When set, offers a one-click option at the top of the list to clear the selection. */
  offLabel?: string
  disabled?: boolean
  onSelect: (id: string) => void
}

type ModelPickerProps = AddProps | SelectProps

/** Searches all models of the configured providers that fit a use, as a + trigger or a select trigger. */
export function ModelPicker(props: ModelPickerProps) {
  const {
    endpoint,
    providers,
    catalog: { models = [], problems, fetched, loading, error, load },
  } = props
  const isSelect = 'onSelect' in props
  const fits = isSelect ? props.fits : props.use.fits
  const section = isSelect ? undefined : props.use.section
  const taken = isSelect ? undefined : props.taken
  const current = isSelect ? props.value : ''

  const trigger = useRef<HTMLButtonElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const host = useMenuHost(trigger)
  const [open, setOpen] = useState(false)
  const [typed, setTyped] = useState('')
  const [selectedProvider, setSelectedProvider] = useState<string | null>(null)
  const [limit, setLimit] = useState(page)

  const activeProviders = useMemo(() => (providers ?? []).filter((p) => p.status === 'active'), [providers])
  const allFitting = useMemo(
    () => (open ? models.filter((model) => fits(model) && (!taken || !taken.includes(model.id))) : []),
    [open, models, fits, taken],
  )
  const fittingProviders = useMemo(() => {
    const ids = new Set(allFitting.map((m) => splitModelRef(m.id).providerId))
    return activeProviders.filter((p) => ids.has(p.id))
  }, [activeProviders, allFitting])
  const multi = fittingProviders.length > 1
  const fitting = useMemo(
    () =>
      selectedProvider === null
        ? allFitting
        : allFitting.filter((model) => splitModelRef(model.id).providerId === selectedProvider),
    [allFitting, selectedProvider],
  )
  const found = useMemo(() => {
    const matched = matching(fitting, typed)
    if (!section) return matched
    return matched.toSorted((a, b) => section(a).rank - section(b).rank)
  }, [fitting, typed, section])
  // The list keeps its content while it fades.
  const last = useRef(found)
  if (open) last.current = found
  const shown = last.current.slice(0, limit)
  const label = isSelect ? props.label : `Add a model: ${props.use.name}`
  const sourceLabel = multi
    ? `${fittingProviders.length} providers`
    : (fittingProviders[0]?.name ??
      (activeProviders.length > 1
        ? `${activeProviders.length} providers`
        : endpoint.replace(/^https?:\/\//, '')))

  return (
    <Combobox.Root<AvailableModel>
      items={shown}
      filter={null}
      value={null}
      onValueChange={(model) => {
        if (!model) return
        if (isSelect) props.onSelect(model.id)
        else props.add(model)
      }}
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
          setTyped('')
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
      {isSelect ? (
        <Combobox.Trigger
          ref={trigger}
          className="select model-select-trigger"
          aria-label={props['aria-labelledby'] ? undefined : label}
          aria-labelledby={props['aria-labelledby']}
          disabled={props.disabled}
        >
          {current ? (
            <ModelName id={current} providers={providers} />
          ) : (
            <span className="muted">{props.placeholder ?? 'Off'}</span>
          )}
          <span aria-hidden="true">
            <ChevronDown size={15} />
          </span>
        </Combobox.Trigger>
      ) : (
        <Combobox.Trigger ref={trigger} className="icon" aria-label={label} title={label}>
          <Plus />
        </Combobox.Trigger>
      )}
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
                {fittingProviders.map((p) => (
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
            {isSelect && props.offLabel && current && !typed.trim() && selectedProvider === null && (
              <div className="model-off-row">
                <button
                  type="button"
                  className="model-off-btn"
                  onClick={() => {
                    props.onSelect('')
                    setOpen(false)
                  }}
                >
                  <span className="muted">{props.offLabel}</span>
                </button>
              </div>
            )}
            <Combobox.List
              ref={list}
              onScroll={({ currentTarget: { scrollTop, clientHeight, scrollHeight } }) => {
                if (scrollTop + clientHeight > scrollHeight - 400 && limit < found.length)
                  setLimit(limit + page)
              }}
            >
              {(model: AvailableModel, index: number) => {
                const sec = section?.(model)
                const prev = index > 0 ? section?.(shown[index - 1]) : undefined
                const heading = sec && sec.label !== prev?.label ? sec.label : undefined
                return (
                  <Fragment key={model.id}>
                    {heading && (
                      <div className="model-picker-section" role="presentation">
                        {heading}
                      </div>
                    )}
                    <Combobox.Item value={model}>
                      <ModelName
                        id={model.id}
                        providers={providers}
                        provider={multi ? model.provider : undefined}
                      />
                      {model.price && <small>{costs(model.price)}</small>}
                      {isSelect && model.id === current && <Check size={15} className="model-picked" />}
                    </Combobox.Item>
                  </Fragment>
                )
              }}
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
                Could not load models from {problems.map((p) => p.name).join(', ')}.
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
