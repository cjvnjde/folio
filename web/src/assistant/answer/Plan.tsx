import { Circle, CircleCheck, CircleDot } from 'lucide-react'
import type { PlanStep, StepStatus } from '../../api'

const marks: Record<StepStatus, [typeof Circle, string]> = {
  pending: [Circle, 'Open'],
  in_progress: [CircleDot, 'Now'],
  completed: [CircleCheck, 'Done'],
}

/** The steps of long work, and how far they are. */
export function Plan({ steps = [] }: { steps?: PlanStep[] }) {
  return (
    <ol className="ai-plan" aria-label="Plan">
      {steps.map(({ step, status }, index) => {
        const [Mark, label] = marks[status]
        return (
          <li key={index} aria-current={status === 'in_progress' ? 'step' : undefined}>
            <Mark size={14} role="img" aria-label={label} />
            <span dir="auto">{step}</span>
          </li>
        )
      })}
    </ol>
  )
}
