import { useRef, type ChangeEvent, type CSSProperties } from 'react'
import { color, fontSize, radius } from '../styles/tokens'

const BUTTON: CSSProperties = {
  fontSize: fontSize.sm,
  padding: '4px 10px',
  borderRadius: radius.sm,
  border: `1px solid ${color.borderDefault}`,
  background: color.white,
  color: color.textSlate,
  cursor: 'pointer',
}
const DISABLED: CSSProperties = { cursor: 'not-allowed', opacity: 0.5 }

/**
 * The pair every CSV import shows: "Download CSV template" and "Upload completed
 * CSV…", side by side and styled alike. The upload button opens a hidden file
 * input, so the picker's own "No file chosen" text never shows.
 */
export function CsvTemplateButtons({ onDownload, onFile, accept, inputLabel, disabled = false, style }: {
  onDownload: () => void
  onFile: (e: ChangeEvent<HTMLInputElement>) => void
  /** The file input's `accept`, such as ".csv,text/csv". */
  accept: string
  /** The hidden file input's accessible name. */
  inputLabel: string
  disabled?: boolean
  style?: CSSProperties
}) {
  const input = useRef<HTMLInputElement>(null)
  const button = disabled ? { ...BUTTON, ...DISABLED } : BUTTON
  return (
    <div style={{ display: 'flex', gap: 8, ...style }}>
      <button type="button" onClick={onDownload} disabled={disabled} style={button}>
        Download CSV template
      </button>
      <button type="button" onClick={() => input.current?.click()} disabled={disabled} style={button}>
        Upload completed CSV…
      </button>
      <input
        ref={input}
        type="file"
        accept={accept}
        aria-label={inputLabel}
        onChange={onFile}
        disabled={disabled}
        style={{ display: 'none' }}
      />
    </div>
  )
}
