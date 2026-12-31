import { useState, type InputHTMLAttributes } from 'react'
import { Eye, EyeOff } from 'lucide-react'

export interface PasswordInputProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'type'> {
  /** Short noun for the toggle button's accessible label (e.g. "API key" or "password"). */
  toggleLabel?: string
}

/** A password or secret input with an inline eye toggle button to preview its text. */
export function PasswordInput({
  className,
  disabled,
  toggleLabel = 'password',
  ...props
}: PasswordInputProps) {
  const [visible, setVisible] = useState(false)
  const shown = visible && !disabled
  const label = shown ? `Hide ${toggleLabel}` : `Show ${toggleLabel}`
  return (
    <span
      className={`field password-field${disabled ? ' is-disabled' : ''}${className ? ` ${className}` : ''}`}
    >
      <input {...props} disabled={disabled} type={shown ? 'text' : 'password'} />
      {!disabled && (
        <button
          type="button"
          className="icon password-toggle"
          aria-label={label}
          aria-pressed={shown}
          title={label}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => setVisible((v) => !v)}
        >
          {shown ? <EyeOff size={15} aria-hidden="true" /> : <Eye size={15} aria-hidden="true" />}
        </button>
      )}
    </span>
  )
}
