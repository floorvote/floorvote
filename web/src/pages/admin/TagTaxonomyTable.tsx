import EditableTable, { type EditableColumn } from '../../components/EditableTable'
import { parsePastedRows, rowProblems, type TaxonomyRow } from './taxonomyRows'

type Props = {
  rows: TaxonomyRow[]
  onChange: (rows: TaxonomyRow[]) => void
  idPrefix: string
  /**
   * Called instead of onChange when the reorder came from clicking the Tag
   * header. Config.tsx wires this to capture the pre-sort rows as the
   * taxonomy field's undo value before setting the sorted rows: a plain
   * onChange there deliberately clears that undo value on any manual edit,
   * which a sort must not do.
   */
  onSort?: (rows: TaxonomyRow[]) => void
}

const COLUMNS: EditableColumn<TaxonomyRow>[] = [
  { key: 'name', header: 'Tag', ariaLabel: n => `Tag name, row ${n}`, trailingPlaceholder: 'Add a tag…' },
  { key: 'description', header: 'Description (optional)', ariaLabel: n => `Description, row ${n}`, placeholder: 'Optional context for the AI' },
]

/**
 * The tag taxonomy editor: one row per tag, name and optional description, on
 * the shared EditableTable with drag reorder and sorting on. Problems are named
 * in the Tag cell of the row that has them and never block Save.
 */
export default function TagTaxonomyTable({ rows, onChange, onSort, idPrefix }: Props) {
  return (
    <EditableTable<TaxonomyRow>
      columns={COLUMNS}
      rows={rows}
      onChange={onChange}
      onSort={onSort}
      idPrefix={idPrefix}
      itemLabel="tag"
      parsePaste={parsePastedRows}
      rowProblems={rowProblems}
      reorderable
      sortable
    />
  )
}
