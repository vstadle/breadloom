import { useState, type ComponentProps } from 'react'
import { flushSync } from 'react-dom'

export interface TextFieldProps {
  readonly value: string
  /** Applies what was typed, or says why it can't. The text then stays, with the reason under it. */
  readonly onApply: (v: string) => string | null
  readonly hint?: string
  /** Longest text. None for the name of a wire, which is refused whole: cut, two long ones could become the same, and join. */
  readonly max?: number
  /** Room for this many letters at least: the field grows with its text. */
  readonly least?: number
  /** Nothing is ever refused: Enter leaves the field, and `onApply` is also given a text that is the same again. */
  readonly takesAll?: boolean
}

/** What is typed is kept aside. Enter or leaving the field applies it, Escape gives it up. */
export function TextField({ value, onApply, hint, max, least, takesAll = false, ...input }: TextFieldProps & Pick<ComponentProps<'input'>, 'ref' | 'className' | 'aria-label'>) {
  const [text, setText] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const shown = text ?? value
  const apply = () => {
    if (text !== null && (takesAll || text !== value)) {
      const problem = onApply(text)
      setError(problem)
      if (problem) return
    }
    setText(null)
  }
  return (
    <>
      <input {...input} value={shown} placeholder={hint} maxLength={max} size={least && Math.max(shown.length, least)} aria-invalid={takesAll ? undefined : error !== null}
        onChange={(e) => { setText(e.target.value); setError(null) }} onBlur={apply}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !takesAll) apply()
          if (e.key === 'Escape') flushSync(() => { setText(null); setError(null) }) // before the field is left, which applies what it holds
          if (e.key === 'Escape' || (e.key === 'Enter' && takesAll)) e.currentTarget.blur()
        }} />
      {error && <em role="alert">{error}</em>}
    </>
  )
}
