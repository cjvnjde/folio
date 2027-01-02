import type { ChatCost, ModelCost } from '../../api'
import { shortModelName } from '../../lib/modelName'
import { count } from '../../lib/text'
import { money } from '../../lib/money'

/** The part of the ID that tells one model from another. */
const nameOf = (id: string) => shortModelName(id)

const helps: Partial<Record<ModelCost['role'], string>> = {
  advanced: 'advice',
  cheap: 'helpers',
  decision: 'decisions',
}

function details({ calls, read, cached, written }: ModelCost) {
  const again = read && cached ? `, ${Math.round((100 * cached) / read)}% of it from the cache` : ''
  return `${count(calls)} ${calls === 1 ? 'call' : 'calls'}, read ${count(read)} tokens${again}, wrote ${count(written)}`
}

/** What an answer cost with each model, and the chat until then. */
export function Cost({ models, soFar }: { models: ModelCost[]; soFar?: ChatCost }) {
  const known = models.filter((model) => model.cost !== undefined)
  const answer: ChatCost = {
    cost: known.reduce((sum, model) => sum + model.cost!, 0),
    exact: known.every((model) => model.exact),
    atLeast: known.length < models.length,
  }
  const more =
    soFar && (soFar.cost > answer.cost + 1e-9 || !!soFar.atLeast !== answer.atLeast) && money(soFar)
  return (
    <dl className="ai-cost" aria-label="Cost">
      {models.map((model) => (
        <div key={model.role + model.model} title={details(model)}>
          <dt>
            {nameOf(model.model)}
            {helps[model.role] && (
              <>
                {' '}
                <small>{helps[model.role]}</small>
              </>
            )}
          </dt>
          <dd>
            {model.cost === undefined ? 'Price unknown' : money({ cost: model.cost, exact: model.exact })}
          </dd>
        </div>
      ))}
      {models.length > 1 && !!known.length && (
        <div>
          <dt>This answer</dt>
          <dd>{money(answer)}</dd>
        </div>
      )}
      {more && (
        <div>
          <dt>Chat so far</dt>
          <dd>{more}</dd>
        </div>
      )}
    </dl>
  )
}
