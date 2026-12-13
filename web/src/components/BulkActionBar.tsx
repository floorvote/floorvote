import { useEffect, useRef, useState, type CSSProperties } from 'react'
import { apiFetch } from '../lib/api'
import { SECTION_LABEL } from '../lib/textStyles'
import { Picker } from './Picker'
import { color, radius, fontSize, fontWeight, shadow } from '../styles/tokens'
import { promotableCount, bulkConfirmMessage, describeMultiDelta } from './bulkConfirm'
import { bulkEndedSessionConfirm } from '../lib/endedSession'
import { useDemo } from '../context/DemoContext'
import { parseStoredMulti } from '../../../shared/customFieldValues'
import { serializeBillFilter, type BillFilter } from '../../../shared/billFilter'
import { bulkDraftDeleteConfirm, fetchDraftDeletePreview, hasEngagement, type DraftDeletePreview } from '../lib/draftDeleteConfirm'

type Priority = 'high' | 'medium' | 'low'

export type Selection =
  | { mode: 'none' }
  | { mode: 'ids'; ids: Set<string> }
  | { mode: 'filter' }

export type CustomFieldDef = {
  id: string
  name: string
  type: 'binary' | 'dropdown'
  options: string[] | null
  multiple?: boolean
}

type MultiStagedDelta = { additions: string[]; removals: string[] }

// 'mixed' means selected bills have different values for this field
type FieldValue = string | null | 'mixed'

type InitialValues = {
  priority: FieldValue
  position: FieldValue
  customFields: Record<string, FieldValue>
  /** Multi-select dropdowns only: how many bills in the selection carry each option.
      Counts overlap (a bill can hold several options), so they are compared against
      `sampleSize` rather than partitioning it. */
  multiOptionCounts: Record<string, Record<string, number>>
  /** Number of bills the counts above were computed over. */
  sampleSize: number
}

// A staged value of undefined means "same as initial" (not changing)
type StagedValues = {
  priority: string | null | undefined
  position: string | null | undefined
  customFields: Map<string, string | null>
  // Multi-select: per-field set of options to add/remove across all selected bills
  multiCustomFields: Map<string, MultiStagedDelta>
}

interface BulkActionBarProps {
  selection: Selection
  total: number
  positionVocabulary: string[]
  customFieldDefs: CustomFieldDef[]
  /** The bill filter the list is showing: what a select-all-matching action acts on. */
  currentFilters: BillFilter
  /** Accurate new-match queue size for the current filters (from /bills/facets). Used for the
      filter-mode Dismiss count so it is correct and visible at any queue size. */
  filterNewMatchCount: number
  selectedBills: Array<{
    id: string
    priority: string | null
    matchType?: string | null
    position: string | null
    customFieldValues?: Record<string, string>
    newMatchAt?: string | null
    triagedAt?: string | null
    isDraft?: boolean
    /** Whether the bill's session is current (#1209). Only false warns. */
    sessionCurrent?: boolean | null
  }>
  onClearSelection: () => void
  /** Drafts that are gone after a bulk delete (deleted now, or already gone), for the page to drop
      from its list and the selection. Drafts the server kept are not named. */
  onDraftsDeleted: (ids: string[]) => void
  onApplied: (
    updatedIds: string[] | 'filter',
    updates: {
      priority?: Priority | null
      position?: string | null
      customFields?: Array<
        | { fieldId: string; value: string | null }
        | { fieldId: string; additions: string[]; removals: string[] }
      >
      triagedAt?: string | null
    }
  ) => void
}

const MIXED = 'mixed'
/** Sentinel for "the current value was never loaded" — distinct from `null`,
 *  which asserts that no bill in the selection has a value. Reporting `null`
 *  for unloaded data is a claim we have not earned: a silent /bulk-values
 *  failure would tell an admin that hundreds of bills have no position, which
 *  is exactly the premise that invites a bulk overwrite of real data.
 *  NUL-prefixed so it can never collide with a real dropdown option. */
const UNKNOWN = '\u0000unknown'

/** Why `initialValues` is null, so the ribbon can say which it is instead of
 *  collapsing loading, failure, and over-the-cap into a bare "Not set". */
type ValuesStatus = 'ready' | 'loading' | 'error' | 'over-limit'

const PRIORITY_DISPLAY: Record<string, string> = { high: 'High', medium: 'Medium', low: 'Low' }

function fmtFieldVal(val: string | null | 'mixed', isPriority = false): string {
  if (val === UNKNOWN) return '—'
  if (val === null) return 'Not set'
  if (val === MIXED) return 'Multiple values'
  if (isPriority) return PRIORITY_DISPLAY[val] ?? val
  return val
}

function computeDistribution(values: (string | null)[]): Record<string, number> {
  const dist: Record<string, number> = {}
  for (const v of values) {
    const key = v ?? 'null'
    dist[key] = (dist[key] ?? 0) + 1
  }
  return dist
}

function sharedValue(dist: Record<string, number>, total: number): FieldValue {
  const keys = Object.keys(dist)
  if (keys.length === 0) return null
  if (keys.length === 1 && dist[keys[0]] === total) {
    return keys[0] === 'null' ? null : keys[0]
  }
  return MIXED
}

function computeInitialFromBills(
  bills: BulkActionBarProps['selectedBills'],
  customFieldDefs: CustomFieldDef[],
): InitialValues {
  const n = bills.length
  if (n === 0) return { priority: null, position: null, customFields: {}, multiOptionCounts: {}, sampleSize: 0 }

  const priority = sharedValue(computeDistribution(bills.map(b => b.priority)), n)
  const position = sharedValue(computeDistribution(bills.map(b => b.position)), n)

  const customFields: Record<string, FieldValue> = {}
  const multiOptionCounts: Record<string, Record<string, number>> = {}
  for (const def of customFieldDefs) {
    if (def.type === 'dropdown' && def.multiple) {
      const counts: Record<string, number> = {}
      for (const b of bills) {
        for (const opt of parseStoredMulti(b.customFieldValues?.[def.id])) {
          counts[opt] = (counts[opt] ?? 0) + 1
        }
      }
      multiOptionCounts[def.id] = counts
      continue
    }
    const dist = computeDistribution(bills.map(b => b.customFieldValues?.[def.id] ?? null))
    customFields[def.id] = sharedValue(dist, n)
  }

  return { priority, position, customFields, multiOptionCounts, sampleSize: n }
}

function computeInitialFromDistribution(
  data: {
    priorities: Record<string, number>
    positions: Record<string, number>
    customFields: Record<string, Record<string, number>>
    multiCustomFields?: Record<string, Record<string, number>>
  },
  count: number,
  customFieldDefs: CustomFieldDef[],
): InitialValues {
  const priority = sharedValue(data.priorities, count)
  const position = sharedValue(data.positions, count)
  const customFields: Record<string, FieldValue> = {}
  const multiOptionCounts: Record<string, Record<string, number>> = {}
  for (const def of customFieldDefs) {
    if (def.type === 'dropdown' && def.multiple) {
      multiOptionCounts[def.id] = data.multiCustomFields?.[def.id] ?? {}
      continue
    }
    customFields[def.id] = sharedValue(data.customFields[def.id] ?? {}, count)
  }
  return { priority, position, customFields, multiOptionCounts, sampleSize: count }
}

/** The small outlined triage buttons under the Priority pill (Dismiss new matches, Delete drafts). */
function triageButtonStyle(blocked: boolean, locked: boolean): CSSProperties {
  return {
    fontSize: fontSize.sm, padding: '4px 10px', borderRadius: radius.md,
    border: `1px solid ${color.borderDefault}`, background: color.white,
    color: color.textMuted, cursor: blocked ? 'not-allowed' : 'pointer',
    opacity: locked ? 0.5 : 1,
    textAlign: 'left', whiteSpace: 'nowrap',
  }
}

const SIDEBAR_DEFAULT_WIDTH = 225

function useSidebarWidth() {
  const [w, setW] = useState(() => {
    try { return parseInt(localStorage.getItem('sidebarWidth') ?? String(SIDEBAR_DEFAULT_WIDTH)) || SIDEBAR_DEFAULT_WIDTH } catch { return SIDEBAR_DEFAULT_WIDTH }
  })
  useEffect(() => {
    function onStorage(e: StorageEvent) {
      if (e.key === 'sidebarWidth' && e.newValue) setW(parseInt(e.newValue) || SIDEBAR_DEFAULT_WIDTH)
    }
    window.addEventListener('storage', onStorage)
    return () => window.removeEventListener('storage', onStorage)
  }, [])
  return w
}

export function BulkActionBar({
  selection, total, positionVocabulary, customFieldDefs, currentFilters, filterNewMatchCount,
  selectedBills, onClearSelection, onApplied, onDraftsDeleted,
}: BulkActionBarProps) {
  const { demoLocked } = useDemo()
  const sidebarWidth = useSidebarWidth()
  const [initialValues, setInitialValues] = useState<InitialValues | null>(null)
  const [staged, setStaged] = useState<StagedValues>({
    priority: undefined, position: undefined, customFields: new Map(), multiCustomFields: new Map(),
  })
  const [applying, setApplying] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [visible, setVisible] = useState(false)
  const [nullMatchCount, setNullMatchCount] = useState<number | null>(null)
  // Select-all: how many of the matching bills are from sessions that have ended (#1209). Null until known.
  const [endedSessionCount, setEndedSessionCount] = useState<number | null>(null)
  const [valuesStatus, setValuesStatus] = useState<ValuesStatus>('ready')
  const prevModeRef = useRef(selection.mode)

  const count = selection.mode === 'ids' ? selection.ids.size
    : selection.mode === 'filter' ? total : 0
  const overLimit = count > 1000

  // Spring in when bar appears
  useEffect(() => {
    if (selection.mode !== 'none') {
      const id = requestAnimationFrame(() => setVisible(true))
      return () => cancelAnimationFrame(id)
    } else {
      setVisible(false)
    }
  }, [selection.mode !== 'none']) // eslint-disable-line react-hooks/exhaustive-deps

  // Pre-populate from selectedBills (ids mode)
  useEffect(() => {
    if (selection.mode !== 'ids') return
    setInitialValues(computeInitialFromBills(selectedBills, customFieldDefs))
    setValuesStatus('ready')
  }, [selection.mode, selectedBills, customFieldDefs])

  // Pre-populate from API (filter mode, count ≤ 1000)
  useEffect(() => {
    if (selection.mode !== 'filter') return
    if (total > 1000) {
      setInitialValues(null); setNullMatchCount(null); setEndedSessionCount(null); setValuesStatus('over-limit')
      return
    }
    // Clear first: the values still held are the previous selection's, and
    // showing those would be a different wrong answer than showing "Not set".
    setInitialValues(null)
    setEndedSessionCount(null)
    setValuesStatus('loading')

    const params = serializeBillFilter(currentFilters)

    apiFetch<{ count: number; priorities: Record<string, number>; positions: Record<string, number>; customFields: Record<string, Record<string, number>>; multiCustomFields: Record<string, Record<string, number>>; nullMatchCount: number; endedSessionCount?: number }>(
      `/bills/bulk-values?${params}`
    ).then(data => {
      setInitialValues(computeInitialFromDistribution(data, data.count, customFieldDefs))
      setNullMatchCount(data.nullMatchCount)
      setEndedSessionCount(data.endedSessionCount ?? null)
      setValuesStatus('ready')
    }).catch(() => {
      // Previously swallowed outright, which left every pill reading "Not set"
      // with nothing to indicate the values had failed to load.
      setInitialValues(null); setNullMatchCount(null); setEndedSessionCount(null); setValuesStatus('error')
    })
  }, [selection.mode, total, currentFilters, customFieldDefs])

  // Reset staged values when selection changes mode
  useEffect(() => {
    if (prevModeRef.current !== selection.mode) {
      setStaged({ priority: undefined, position: undefined, customFields: new Map(), multiCustomFields: new Map() })
      setError(null)
    }
    prevModeRef.current = selection.mode
  }, [selection.mode])

  // Reset everything when selection is cleared
  useEffect(() => {
    if (selection.mode === 'none') {
      setStaged({ priority: undefined, position: undefined, customFields: new Map(), multiCustomFields: new Map() })
      setInitialValues(null)
      setError(null)
    }
  }, [selection.mode])

  // Warn on tab/window close if staged
  const hasMultiPending = [...staged.multiCustomFields.values()].some(d => d.additions.length > 0 || d.removals.length > 0)
  const hasPending = staged.priority !== undefined || staged.position !== undefined || staged.customFields.size > 0 || hasMultiPending
  useEffect(() => {
    if (!hasPending) return
    function handler(e: BeforeUnloadEvent) { e.preventDefault(); e.returnValue = '' }
    window.addEventListener('beforeunload', handler)
    return () => window.removeEventListener('beforeunload', handler)
  }, [hasPending])

  // Select-all with the Drafts filter on (at most 1,000 bills, the delete's cap): the drafts among unloaded
  // rows are unknown here, so the server's preview counts them for the Delete drafts button.
  const filterDrafts = selection.mode === 'filter' && currentFilters.drafts && total <= 1000
  const [filterDraftPreview, setFilterDraftPreview] = useState<DraftDeletePreview | null>(null)
  useEffect(() => {
    setFilterDraftPreview(null)
    if (!filterDrafts) return
    let current = true
    fetchDraftDeletePreview({ filter: serializeBillFilter(currentFilters) })
      .then(p => { if (current) setFilterDraftPreview(p) })
      // No count, no button: the bar's other actions still work.
      .catch(() => {})
    return () => { current = false }
  }, [filterDrafts, currentFilters, total])

  if (selection.mode === 'none') return null

  // Effective display value for a field: staged overrides initial
  function effVal(stagedV: string | null | undefined, initial: FieldValue | undefined): string | null | 'mixed' {
    if (stagedV !== undefined) return stagedV
    // undefined = never loaded; null = loaded and genuinely unset. Keep them apart.
    if (initial === undefined) return UNKNOWN
    return initial
  }

  function setStagedField(
    field: 'priority' | 'position',
    newVal: string | null,
    initial: FieldValue | undefined,
  ) {
    // With the initial value unknown, a pick cannot be classified as an undo:
    // treating unknown as null would silently swallow a deliberate "Not set",
    // making it the one value the operator cannot choose.
    if (initial === undefined) {
      setStaged(prev => ({ ...prev, [field]: newVal }))
      return
    }
    const effectiveInitial = initial === MIXED ? MIXED : (initial ?? null)
    const isUndo = newVal === effectiveInitial || (newVal === null && effectiveInitial === null)
    setStaged(prev => ({ ...prev, [field]: isUndo ? undefined : newVal }))
  }

  function clearStaged(field: 'priority' | 'position') {
    setStaged(prev => ({ ...prev, [field]: undefined }))
  }

  function clearStagedCf(fieldId: string) {
    setStaged(prev => {
      const next = new Map(prev.customFields)
      next.delete(fieldId)
      return { ...prev, customFields: next }
    })
  }

  function setStagedCf(fieldId: string, newVal: string | null | undefined) {
    setStaged(prev => {
      const next = new Map(prev.customFields)
      if (newVal === undefined) {
        next.delete(fieldId)
      } else {
        const initial = initialValues?.customFields[fieldId]
        // See setStagedField: unknown initial cannot be compared against.
        if (initial === undefined) {
          next.set(fieldId, newVal)
        } else {
          const effectiveInitial = initial === MIXED ? MIXED : (initial ?? null)
          const isUndo = newVal === effectiveInitial || (newVal === null && effectiveInitial === null)
          if (isUndo) next.delete(fieldId)
          else next.set(fieldId, newVal)
        }
      }
      return { ...prev, customFields: next }
    })
  }

  async function handleApply() {
    if (!hasPending || applying || overLimit || demoLocked) return
    const lines = [
      staged.priority !== undefined
        ? `• Priority → ${fmtFieldVal(staged.priority, true)}`
        : null,
      staged.position !== undefined
        ? `• Position → ${fmtFieldVal(staged.position)}`
        : null,
      ...[...staged.customFields.entries()].map(([fieldId, v]) => {
        const def = customFieldDefs.find(f => f.id === fieldId)
        const valLabel = v === null ? 'Not set' : (def?.type === 'binary' ? 'Yes' : v)
        return `• ${def?.name ?? 'Custom field'} → ${valLabel}`
      }),
      ...[...staged.multiCustomFields.entries()]
        .filter(([, d]) => d.additions.length > 0 || d.removals.length > 0)
        .map(([fieldId, d]) => {
          const def = customFieldDefs.find(f => f.id === fieldId)
          return `• ${def?.name ?? 'Custom field'}: ${describeMultiDelta(d)}`
        }),
    ].filter(Boolean).join('\n')

    const confirmed = window.confirm(bulkConfirmMessage({ count, lines, promotableCount: promoteCount, hasMultiChange: hasMultiPending }))
    if (!confirmed) return

    // Setting a priority (not clearing one) on bills from sessions that have ended asks once more for the whole
    // selection (#1209). Rows know their own bills' flag, and a select-all reads the count from /bills/bulk-values.
    if (typeof staged.priority === 'string') {
      const ended = selection.mode === 'ids' ? selectedBills.filter(b => b.sessionCurrent === false).length : endedSessionCount ?? 0
      if (ended > 0 && !window.confirm(bulkEndedSessionConfirm(ended, count))) return
    }

    setApplying(true)
    setError(null)
    try {
      const body: Record<string, unknown> = {}
      if (selection.mode === 'ids') {
        body.ids = [...selection.ids]
      } else {
        body.filter = serializeBillFilter(currentFilters)
      }
      if (staged.priority !== undefined) body.priority = staged.priority
      if (staged.position !== undefined) body.position = staged.position
      const cfEntries: Array<
        | { fieldId: string; value: string | null }
        | { fieldId: string; additions: string[]; removals: string[] }
      > = [
        ...[...staged.customFields.entries()].map(([fieldId, value]) => ({ fieldId, value })),
        ...[...staged.multiCustomFields.entries()]
          .filter(([, d]) => d.additions.length > 0 || d.removals.length > 0)
          .map(([fieldId, d]) => ({ fieldId, additions: d.additions, removals: d.removals })),
      ]
      if (cfEntries.length > 0) body.customFields = cfEntries
      await apiFetch<{ updated: number }>('/bills/bulk', { method: 'POST', body: JSON.stringify(body) })

      const updates: Parameters<typeof onApplied>[1] = {}
      if (staged.priority !== undefined) updates.priority = staged.priority as Priority | null
      if (staged.position !== undefined) updates.position = staged.position
      if (cfEntries.length > 0) updates.customFields = cfEntries
      onApplied(selection.mode === 'ids' ? [...selection.ids] : 'filter', updates)
      setStaged({ priority: undefined, position: undefined, customFields: new Map(), multiCustomFields: new Map() })
      onClearSelection()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to apply changes')
    } finally {
      setApplying(false)
    }
  }

  const newMatchCount = selection.mode === 'filter'
    ? filterNewMatchCount
    : selectedBills.filter(b => b.matchType === 'keyword' && b.newMatchAt && !b.triagedAt).length

  async function handleDismissNewMatches() {
    if (newMatchCount === 0 || applying || demoLocked) return
    if (!window.confirm(`Dismiss ${newMatchCount.toLocaleString()} new match${newMatchCount !== 1 ? 'es' : ''} (mark reviewed, no priority)? They leave the New-matches queue but stay tracked.`)) return
    setApplying(true)
    setError(null)
    try {
      const body: Record<string, unknown> = {}
      if (selection.mode === 'ids') {
        body.ids = [...selection.ids]
      } else {
        body.filter = serializeBillFilter(currentFilters)
      }
      await apiFetch<{ dismissed: number }>('/bills/bulk-dismiss', { method: 'POST', body: JSON.stringify(body) })
      if (selection.mode === 'ids') {
        // Stamp only the dismissed subset so those rows leave the New-matches
        // queue locally (filter mode refetches, so no local stamp needed).
        const dismissedIds = selectedBills
          .filter(b => b.matchType === 'keyword' && b.newMatchAt && !b.triagedAt)
          .map(b => b.id)
        onApplied(dismissedIds, { triagedAt: new Date().toISOString() })
      } else {
        onApplied('filter', {})
      }
      onClearSelection()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to dismiss new matches')
    } finally {
      setApplying(false)
    }
  }

  // A selection of rows counts its drafts itself. Select-all counts them from the server's preview.
  const selectedDrafts = selection.mode === 'ids' ? selectedBills.filter(b => b.isDraft) : []
  const draftCount = selection.mode === 'ids' ? selectedDrafts.length : (filterDrafts ? filterDraftPreview?.drafts ?? 0 : 0)

  async function handleDeleteDrafts() {
    if (draftCount === 0 || applying || demoLocked) return
    const plural = (n: number, one: string, many: string) => (n === 1 ? one : many)
    setApplying(true)
    setError(null)
    try {
      // A fresh preview at the click, so the confirm names what the delete will take now. For rows it is
      // asked of the whole selection, so it also counts the filed bills the delete leaves alone.
      const filter = selection.mode === 'filter' ? serializeBillFilter(currentFilters) : null
      const preview = await fetchDraftDeletePreview(filter !== null ? { filter } : { ids: selectedBills.map(b => b.id) })
      if (preview.drafts === 0) {
        setError('There are no drafts left to delete in this selection.')
        return
      }
      if (!window.confirm(bulkDraftDeleteConfirm(preview))) return
      // Exactly the drafts the confirm counted: a draft made while it was open, which a select-all's filter
      // would now match, is never deleted uncounted.
      const body: { ids: string[]; includeEngaged?: true } = { ids: preview.draftIds }
      // Only a confirm that named the work on the drafts lets the server delete it.
      if (hasEngagement(preview)) body.includeEngaged = true
      const result = await apiFetch<{
        deleted?: string[]
        skipped?: Array<{ id: string; reason: 'not_found' | 'not_draft' | 'engaged' | 'error' }>
      }>('/bills/bulk-delete', { method: 'POST', body: JSON.stringify(body) })
      const skipped = result.skipped ?? []
      // A draft another admin deleted first is gone either way, so it leaves the list too.
      const gone = [...(result.deleted ?? []), ...skipped.filter(s => s.reason === 'not_found').map(s => s.id)]
      if (gone.length > 0) onDraftsDeleted(gone)
      // Kept only without includeEngaged: a draft that gained engagement after a preview that found none.
      const kept = skipped.filter(s => s.reason === 'engaged').length
      const failed = skipped.filter(s => s.reason === 'error' || s.reason === 'not_draft').length
      const messages: string[] = []
      if (kept > 0) {
        messages.push(`${kept.toLocaleString()} ${plural(kept, 'draft was', 'drafts were')} kept: ${plural(kept, 'it', 'they')} gained votes, comments, notes, or positions since you asked. Try again to see what goes with ${plural(kept, 'it', 'them')}.`)
      }
      if (failed > 0) {
        messages.push(`${failed.toLocaleString()} ${plural(failed, 'draft', 'drafts')} could not be deleted. Try again.`)
      }
      if (messages.length > 0) setError(messages.join(' '))
      // A row selection shrinks as its drafts leave the list. Select-all ends once every draft it held is gone.
      else if (filter !== null) onClearSelection()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to delete drafts')
    } finally {
      setApplying(false)
    }
  }

  const applyable = hasPending && !applying && !overLimit && !demoLocked
  // Shown beside Apply and recapped in the confirmation, so the click isn't the
  // first time an admin learns the edit queues AI analysis.
  const promoteCount = promotableCount({
    mode: selection.mode,
    selectedBills,
    nullMatchCount,
    stagedPriority: staged.priority,
  })

  // Renders a filter-bar-style pill button with a dropdown for a single field
  function renderPill(params: {
    fieldKey: string
    label: string
    eff: string | null | 'mixed'
    isStaged: boolean
    options: Array<{ value: string | null; label: string }>
    onSelect: (val: string | null) => void
    onUndo: () => void
    isPriority?: boolean
  }) {
    const { fieldKey, label, eff, isStaged, options, onSelect, onUndo, isPriority } = params
    // Split the synthetic "Not set" (null) option out into Picker's emptyOption.
    const emptyOpt = options.find(o => o.value === null)
    const realOptions = options.filter((o): o is { value: string; label: string } => o.value !== null)

    return (
      <div key={fieldKey} data-bulk-pill="" style={{ flexShrink: 0 }}>
        <Picker
          mode="single"
          value={eff ?? null}
          options={realOptions}
          emptyOption={emptyOpt ? { label: emptyOpt.label } : undefined}
          onChange={(next) => onSelect(next)}
          ariaLabel={label}
          placement="top"
          panelMinWidth={160}
          trigger={({ open, toggle }) => (
            <button
              type="button"
              onClick={toggle}
              style={{
                fontSize: fontSize.sm, padding: '6px 10px', borderRadius: radius.md,
                display: 'inline-flex', alignItems: 'center', gap: 5, whiteSpace: 'nowrap',
                cursor: 'pointer',
                background: isStaged ? color.bgInfo : color.white,
                color: isStaged ? color.linkBlue : color.textSlate,
                border: `1px solid ${isStaged ? color.tagBorderBlue : color.borderDefault}`,
                fontWeight: isStaged ? fontWeight.medium : fontWeight.normal,
              }}
            >
              {label}: {fmtFieldVal(eff, isPriority)}
              {isStaged && (
                <span
                  className="bulk-undo-btn"
                  role="button"
                  onClick={e => { e.stopPropagation(); onUndo() }}
                  title={`Undo ${label} change`}
                  style={{ fontSize: fontSize.sm, lineHeight: 1, cursor: 'pointer', opacity: 0.65 }}
                >↺</span>
              )}
              <svg width="10" height="6" viewBox="0 0 10 6" fill="none" style={{ flexShrink: 0 }}>
                <path
                  d={open ? 'M1 5l4-4 4 4' : 'M1 1l4 4 4-4'}
                  stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"
                />
              </svg>
            </button>
          )}
        />
      </div>
    )
  }

  return (
    <div style={{
      position: 'fixed', bottom: 0, left: sidebarWidth, right: 0,
      display: 'flex', justifyContent: 'center', alignItems: 'flex-end',
      paddingBottom: 24, paddingLeft: 16, paddingRight: 16,
      zIndex: 200, pointerEvents: 'none',
    }}>
      <div style={{
        pointerEvents: 'auto',
        background: color.white,
        borderRadius: radius.xl,
        boxShadow: shadow.lg,
        border: `1px solid ${color.borderDefault}`,
        display: 'flex',
        width: '100%',
        maxWidth: 960,
        transformOrigin: 'bottom center',
        transform: visible ? 'scale(1) translateY(0)' : 'scale(0.92) translateY(10px)',
        opacity: visible ? 1 : 0,
        transition: 'transform 0.22s cubic-bezier(0.34, 1.56, 0.64, 1), opacity 0.14s ease',
      }}>

        <style>{`.bulk-undo-btn { padding: 0 3px; border-radius: 3px; } .bulk-undo-btn:hover { opacity: 1 !important; background: ${color.bgBlueChip}; }`}</style>

        {/* Left column: label / count / apply */}
        <div style={{
          display: 'flex', flexDirection: 'column', justifyContent: 'flex-start',
          padding: '10px 14px', gap: 6, flexShrink: 0, minWidth: 148,
          borderRight: `1px solid ${color.borderDefault}`,
        }}>
          <span style={SECTION_LABEL}>
            Bulk edit
          </span>

          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
            <span style={{ fontSize: fontSize.sm, fontWeight: fontWeight.bold, color: color.textPrimary }}>
              {count.toLocaleString()} bill{count !== 1 ? 's' : ''} selected
            </span>
            <button
              onClick={onClearSelection}
              style={{ fontSize: fontSize.sm, padding: '3px 10px', border: `1px solid ${color.borderDefault}`, borderRadius: radius.md, background: color.white, color: color.textSecondary, cursor: 'pointer' }}
            >
              Deselect all
            </button>
          </div>

          <button
            onClick={handleApply}
            disabled={!applyable}
            style={{
              fontSize: fontSize.sm, fontWeight: fontWeight.bold, padding: '5px 10px',
              borderRadius: radius.md, border: 'none', textAlign: 'left',
              cursor: applyable ? 'pointer' : 'not-allowed',
              background: applyable ? color.linkBlue : color.borderDefault,
              color: applyable ? color.textOnFill : color.textMuted,
              opacity: applying ? 0.7 : 1,
              transition: 'background 0.15s, color 0.15s',
              lineHeight: 1.35,
            }}
          >
            {applying ? 'Applying…'
              : overLimit ? `Too many — narrow to ≤1,000`
              : `Apply to ${count.toLocaleString()} bill${count !== 1 ? 's' : ''}`}
          </button>

          {promoteCount > 0 && !overLimit && (
            <span style={{ fontSize: fontSize.xs, lineHeight: 1.3, color: color.textMuted }}>
              {promoteCount.toLocaleString()} will be queued for AI analysis
            </span>
          )}

          {valuesStatus !== 'ready' && (
            <span style={{
              fontSize: fontSize.xs, lineHeight: 1.3,
              color: valuesStatus === 'error' ? color.textErrorRed : color.textMuted,
            }}>
              {valuesStatus === 'loading' ? 'Loading current values…'
                : valuesStatus === 'error' ? 'Could not load current values'
                : 'Current values not shown above 1,000 bills'}
            </span>
          )}

          {error && <span style={{ fontSize: fontSize.xs, color: color.textErrorRed, lineHeight: 1.3 }}>{error}</span>}
        </div>

        {/* Right column: field pills */}
        <div style={{
          display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap',
          padding: '10px 14px', flex: 1, alignContent: 'center',
        }}>

        {/* Position pill */}
        {renderPill({
          fieldKey: 'position',
          label: 'Position',
          eff: effVal(staged.position, initialValues?.position),
          isStaged: staged.position !== undefined,
          options: [
            { value: null, label: 'Not set' },
            ...positionVocabulary.map(p => ({ value: p, label: p })),
          ],
          onSelect: val => setStagedField('position', val, initialValues?.position),
          onUndo: () => clearStaged('position'),
        })}

        {/* Priority pill + dismiss-new-matches + delete-drafts, stacked (mirrors the single-row triage control) */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4, flexShrink: 0 }}>
          {renderPill({
            fieldKey: 'priority',
            label: 'Priority',
            eff: effVal(staged.priority, initialValues?.priority),
            isStaged: staged.priority !== undefined,
            isPriority: true,
            options: [
              { value: null, label: 'No priority' },
              { value: 'high', label: 'High' },
              { value: 'medium', label: 'Medium' },
              { value: 'low', label: 'Low' },
            ],
            onSelect: val => setStagedField('priority', val, initialValues?.priority),
            onUndo: () => clearStaged('priority'),
          })}
          {newMatchCount > 0 && (
            <button
              type="button"
              onClick={handleDismissNewMatches}
              disabled={applying || demoLocked}
              title="Mark the new matches in this selection as reviewed — no priority"
              style={triageButtonStyle(applying || demoLocked, demoLocked)}
            >
              ✕ Dismiss new matches ({newMatchCount.toLocaleString()})
            </button>
          )}
          {draftCount > 0 && (
            <button
              type="button"
              onClick={handleDeleteDrafts}
              disabled={applying || demoLocked}
              title={demoLocked ? 'Locked in demo mode' : 'Permanently delete the draft bills in this selection'}
              style={triageButtonStyle(applying || demoLocked, demoLocked)}
            >
              ✕ Delete drafts ({draftCount.toLocaleString()})
            </button>
          )}
        </div>

        {/* Custom field pills */}
        {customFieldDefs.map(field => {
          // Multi-select dropdown. Works in both selection modes: per-option counts come
          // from the selected bills (ids mode) or from /bills/bulk-values (filter mode).
          if (field.type === 'dropdown' && field.multiple) {
            const options = field.options ?? []
            const optionCounts = initialValues?.multiOptionCounts[field.id] ?? {}
            const n = initialValues?.sampleSize ?? 0
            const valuesKnown = valuesStatus === 'ready' && initialValues !== null
            const allHave = new Set<string>()
            const indeterminate = new Set<string>()
            if (!valuesKnown) {
              // Unknown current state: mark every option indeterminate so the
              // picker asserts neither on nor off. This also routes each click
              // through the force-on/force-off transition below, instead of the
              // "revert to the original ∅" branch — which would be reverting to
              // an original we never read.
              for (const opt of options) indeterminate.add(opt)
            } else {
              for (const opt of options) {
                const held = optionCounts[opt] ?? 0
                if (held === n && n > 0) allHave.add(opt)
                else if (held > 0) indeterminate.add(opt)
              }
            }

            const delta = staged.multiCustomFields.get(field.id) ?? { additions: [], removals: [] }
            const additionsSet = new Set(delta.additions)
            const removalsSet = new Set(delta.removals)

            // Effective state per option: allHave\removals ∪ additions; indeterminate minus staged
            const effectiveChecked: string[] = []
            for (const o of allHave) if (!removalsSet.has(o)) effectiveChecked.push(o)
            for (const o of additionsSet) if (!effectiveChecked.includes(o)) effectiveChecked.push(o)
            const effectiveIndeterminate = new Set<string>()
            for (const o of indeterminate) {
              if (!additionsSet.has(o) && !removalsSet.has(o)) effectiveIndeterminate.add(o)
            }

            const isStaged = delta.additions.length > 0 || delta.removals.length > 0

            function onPickerChange(next: string[]) {
              // Determine which single option was just clicked, and to what side
              // (check or uncheck). The Picker calls onChange with one element
              // changed at a time, so the diff is exactly one option.
              const before = new Set(effectiveChecked)
              const after = new Set(next)
              let clicked: string | null = null
              let direction: 'check' | 'uncheck' | null = null
              for (const o of after) { if (!before.has(o)) { clicked = o; direction = 'check'; break } }
              if (!clicked) {
                for (const o of before) { if (!after.has(o)) { clicked = o; direction = 'uncheck'; break } }
              }
              if (!clicked || !direction) return

              setStaged(prev => {
                const additions = new Set(delta.additions)
                const removals = new Set(delta.removals)
                const opt = clicked!

                // Per-option transition rules:
                //   • allHave         (originally on every bill) → 2-state toggle: original ↔ force-off (removal)
                //   • indeterminate   (some have, some don't)    → binary toggle: force-on ↔ force-off (no revert to original)
                //   • neither (∅)     (no bill has it)           → 2-state toggle: original ↔ force-on (addition)
                if (allHave.has(opt)) {
                  if (direction === 'uncheck') {
                    removals.add(opt)
                    additions.delete(opt)
                  } else {
                    // re-checking → revert to original (allHave)
                    removals.delete(opt)
                    additions.delete(opt)
                  }
                } else if (indeterminate.has(opt)) {
                  if (direction === 'check') {
                    additions.add(opt)
                    removals.delete(opt)
                  } else {
                    additions.delete(opt)
                    removals.add(opt)
                  }
                } else {
                  if (direction === 'check') {
                    additions.add(opt)
                    removals.delete(opt)
                  } else {
                    // unchecking → revert (we're back to the original ∅)
                    additions.delete(opt)
                    removals.delete(opt)
                  }
                }

                const nextDelta: MultiStagedDelta = {
                  additions: [...additions],
                  removals: [...removals],
                }
                const nextMap = new Map(prev.multiCustomFields)
                if (nextDelta.additions.length === 0 && nextDelta.removals.length === 0) {
                  nextMap.delete(field.id)
                } else {
                  nextMap.set(field.id, nextDelta)
                }
                return { ...prev, multiCustomFields: nextMap }
              })
            }

            const triggerLabel = (() => {
              if (isStaged) return `${field.name}: Changed`
              if (!valuesKnown) return `${field.name}: —`
              if (indeterminate.size > 0) return `${field.name}: Multiple values`
              if (allHave.size > 0) return `${field.name}: ${[...allHave].join(', ')}`
              return `${field.name}: Not set`
            })()

            return (
              <div key={field.id} data-bulk-pill="" style={{ position: 'relative', flexShrink: 0 }}>
                <Picker
                  mode="multi"
                  value={effectiveChecked}
                  indeterminate={effectiveIndeterminate}
                  options={options.map(o => ({ value: o, label: o }))}
                  onChange={onPickerChange}
                  ariaLabel={field.name}
                  placement="top"
                  trigger={({ toggle, open }) => (
                    <button
                      onClick={toggle}
                      style={{
                        fontSize: fontSize.sm, padding: '6px 10px', borderRadius: radius.md,
                        display: 'inline-flex', alignItems: 'center', gap: 5, whiteSpace: 'nowrap',
                        cursor: 'pointer',
                        background: isStaged ? color.bgInfo : color.white,
                        color: isStaged ? color.linkBlue : color.textSlate,
                        border: `1px solid ${isStaged ? color.tagBorderBlue : color.borderDefault}`,
                        fontWeight: isStaged ? fontWeight.medium : fontWeight.normal,
                        maxWidth: 260,
                      }}
                    >
                      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{triggerLabel}</span>
                      {isStaged && (
                        <span
                          className="bulk-undo-btn"
                          role="button"
                          onClick={e => {
                            e.stopPropagation()
                            setStaged(prev => {
                              const m = new Map(prev.multiCustomFields)
                              m.delete(field.id)
                              return { ...prev, multiCustomFields: m }
                            })
                          }}
                          title={`Undo ${field.name} change`}
                          style={{ fontSize: fontSize.sm, lineHeight: 1, cursor: 'pointer', opacity: 0.65 }}
                        >↺</span>
                      )}
                      <svg width="10" height="6" viewBox="0 0 10 6" fill="none" style={{ flexShrink: 0 }}>
                        <path
                          d={open ? 'M1 5l4-4 4 4' : 'M1 1l4 4 4-4'}
                          stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"
                        />
                      </svg>
                    </button>
                  )}
                />
              </div>
            )
          }

          const initial = initialValues?.customFields[field.id]
          const stagedVal: string | null | undefined = staged.customFields.has(field.id)
            ? (staged.customFields.get(field.id) as string | null)
            : undefined
          const eff = effVal(stagedVal, initial)
          const isStaged = staged.customFields.has(field.id)

          if (field.type === 'binary') {
            const isChecked = eff === '1'
            // Unknown reads as indeterminate: an unchecked box would assert that
            // no bill in the selection has the flag set.
            const isMixed = eff === MIXED || eff === UNKNOWN
            return (
              <label
                key={field.id}
                style={{
                  display: 'inline-flex', alignItems: 'center', gap: 6,
                  fontSize: fontSize.sm, cursor: 'pointer', flexShrink: 0,
                  color: isStaged ? color.linkBlue : color.textSlate,
                  fontWeight: isStaged ? fontWeight.medium : fontWeight.normal,
                  userSelect: 'none',
                }}
              >
                <input
                  type="checkbox"
                  checked={isChecked}
                  ref={el => { if (el) el.indeterminate = isMixed }}
                  onChange={() => setStagedCf(field.id, isChecked ? null : '1')}
                  style={{ margin: 0, accentColor: color.accentBlue, cursor: 'pointer', width: 14, height: 14 }}
                />
                {field.name}
                {isStaged && (
                  <span
                    className="bulk-undo-btn"
                    role="button"
                    onClick={e => { e.preventDefault(); clearStagedCf(field.id) }}
                    title={`Undo ${field.name} change`}
                    style={{ fontSize: fontSize.sm, lineHeight: 1, cursor: 'pointer', opacity: 0.65 }}
                  >↺</span>
                )}
              </label>
            )
          }

          return renderPill({
            fieldKey: field.id,
            label: field.name,
            eff,
            isStaged,
            options: [{ value: null, label: 'Not set' }, ...(field.options ?? []).map(o => ({ value: o, label: o }))],
            onSelect: val => setStagedCf(field.id, val),
            onUndo: () => clearStagedCf(field.id),
          })
        })}
        </div>
      </div>
    </div>
  )
}
