import { useMemo } from 'react'
import EditableTable, { type EditableColumn } from '../../components/EditableTable'
import { keywordProblems, parseKeywordPaste, type KeywordRow } from './keywordRows'

type Props = {
  rows: KeywordRow[]
  onChange: (rows: KeywordRow[]) => void
  /** Called instead of onChange for a reorder from the sort header; see TagTaxonomyTable. */
  onSort?: (rows: KeywordRow[]) => void
  /** The keywords already saved: one of them over the caps is not flagged. */
  saved: readonly string[]
  idPrefix: string
  /** Read-only, as in demo mode. */
  disabled?: boolean
  /** Passed to EditableTable: the height past which the rows scroll. */
  maxHeight?: number
}

const COLUMNS: EditableColumn<KeywordRow>[] = [
  { key: 'keyword', header: 'Keyword', ariaLabel: n => `Keyword, row ${n}`, trailingPlaceholder: 'Add a keyword…' },
]

/** The keyword editor: one keyword per row, sortable, reorderable, with problems named on their row. */
export default function KeywordTable({ rows, onChange, onSort, saved, idPrefix, disabled, maxHeight }: Props) {
  const problems = useMemo(() => keywordProblems(saved), [saved])
  return (
    <EditableTable<KeywordRow>
      columns={COLUMNS}
      rows={rows}
      onChange={onChange}
      onSort={onSort}
      idPrefix={idPrefix}
      itemLabel="keyword"
      parsePaste={parseKeywordPaste}
      rowProblems={problems}
      reorderable
      sortable
      disabled={disabled}
      maxHeight={maxHeight}
    />
  )
}
