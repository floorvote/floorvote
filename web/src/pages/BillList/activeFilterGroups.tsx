import type { ReactNode } from 'react'
import { decodeStatus } from '../../lib/legislativeStatus'
import { stageLabel } from '../../../../shared/statusStages'
import { PRIORITY_COLORS, POSITION_COLORS, POSITION_FALLBACK } from '../../lib/chipStyles'
import { fontSize, radius } from '../../styles/tokens'
import { ActiveChip } from './FilterPanel'
import { FILTER_ANY, type ActiveFilter } from '../../../../shared/billFilter'
import { chipFilters, filterAlwaysNarrows, filterDimensionLabel, FILTER_DIMENSIONS, type FilterDimensionKey } from '../../lib/filterDimensions'
import { sessionChipLabel } from '../../lib/sessionMenu'
import type { CustomFieldDef } from './types'

/**
 * One active dimension: the capsule's name, its value chips, and whether it always narrows (the Session filter), which
 * puts it before the bracket in the filter bar rather than in it (#1221).
 */
export type ActiveFilterGroup = { key: string; name: string; chips: ReactNode[]; narrows?: boolean; plain?: true }

export type ActiveFilterGroupArgs = {
  state: string[]
  status: string[]
  stage: string[]
  position: string[]
  priority: string[]
  /** The years sessions met in. With the session status and names below, the one Session capsule. */
  year: number[]
  /** The session status picked: `current` or `past`. */
  sessionStatus?: string[]
  /** The named sessions picked, as `XX:<session name>`. */
  sessionName?: string[]
  tag: string[]

  subject: string[]
  /** The committees picked (#471), by central's id, and how the filter reads them. */
  committee?: string[]
  committeeScope?: 'current' | 'any'
  /** Each committee's label by id, from the facets (`committeeGroups`). A committee with none reads by its id. */
  committeeLabels?: Readonly<Record<string, string>>
  field: Record<string, string[]>
  minRelevance: number
  positionOptions: { value: string; label?: string }[]
  customFieldDefs: CustomFieldDef[]
  /** Subject values are stored state-prefixed ("NJ:Elections") in every tenant.
   *  In a single-state tenant that prefix is the same on every chip, so it is
   *  dropped from the label only — the stored value, and therefore removal,
   *  is unaffected. */
  isMultiState: boolean
  /** The one list of active filters. When given, a group is drawn only if the list holds its filter as a chip. */
  active?: readonly ActiveFilter[]
  onRemoveState: (s: string) => void
  onRemoveStatus: (s: string) => void
  onRemoveStage: (s: string) => void
  onRemovePosition: (p: string) => void
  onRemovePriority: (p: string) => void
  onRemoveYear: (y: number) => void
  onRemoveSessionStatus?: (status: string) => void
  onRemoveSessionName?: (name: string) => void
  onRemoveTag: (tag: string) => void
  onRemoveSubject: (subject: string) => void
  onRemoveCommittee?: (committee: string) => void
  onRemoveField: (fieldId: string, value: string) => void
  onRemoveMinRelevance: () => void
}

// Mirrors the relevance slider's own label format (index.tsx:801): "N+" below
// the top of the range, a bare "10" at the top. At 0 the slider reads "All"
// and no chip renders at all. A threshold is not a value set, so this group
// always holds exactly one chip — which costs nothing, since it still joins
// the operator like any other group.
export function relevanceChipLabel(n: number): string {
  return n >= 10 ? 'Relevance 10' : `Relevance ${n}+`
}

// The words on a chip, one function per dimension that needs more than the raw
// value. buildActiveFilterGroups draws them as chips; the split pane's summary
// (listSummary.ts) lists them in its hover text. Both go through here so the
// two can never word the same filter differently.
export type ChipFieldDef = { id: string; slug: string | null; name?: string; type?: string }

export function positionChipLabel(p: string, positionOptions: { value: string; label?: string }[]): string {
  return p === FILTER_ANY ? 'Any position' : (positionOptions.find(o => o.value === p)?.label ?? p)
}

/** A priority chip's label: the sentinels' words, else the tier's own label. */
export function priorityChipLabel(p: string): string {
  if (p === FILTER_ANY) return 'Any priority'
  if (p === 'none') return 'No priority'
  return (PRIORITY_COLORS[p] ?? PRIORITY_COLORS['medium']).label ?? p
}

/** A stage chip's label: the stage's name under a "Stage:" prefix, so it reads apart from a status beside it in the one group. */
export function stageChipLabel(stage: string): string {
  return `Stage: ${stageLabel(stage) ?? stage}`
}

export function subjectChipLabel(subject: string, isMultiState: boolean): string {
  const idx = subject.indexOf(':')
  return idx > 0
    ? (isMultiState ? `${subject.slice(0, idx)}: ${subject.slice(idx + 1)}` : subject.slice(idx + 1))
    : subject
}

/**
 * A committee chip's label (#471): "In Judiciary (Senate)" under the current committee scope, "Referred to Judiciary
 * (Senate)" under any referral, so the chip says which the list is filtered by. The label is the facets' (they name
 * every committee picked), and a committee they have not named reads by its id.
 */
export function committeeChipLabel(id: string, scope: 'current' | 'any' | undefined, labels: Readonly<Record<string, string>> = {}): string {
  const name = labels[id] ?? `committee ${id}`
  return scope === 'current' ? `In ${name}` : `Referred to ${name}`
}

// fieldId here is normally the def's real id, but it can still be the raw slug
// for a render or two after mount (useBillFilters resolves it against
// customFieldDefs once those load, but that's async) — match by either so the
// chip never falls back to printing the raw key.
export function customFieldChipLabel(fieldId: string, v: string, defs: ReadonlyArray<ChipFieldDef>): string {
  const field = defs.find(fld => fld.id === fieldId || fld.slug === fieldId)
  return field?.type === 'binary' ? binaryChipLabel(field.name ?? fieldId, v) : `${field?.name ?? fieldId}: ${v === FILTER_ANY ? 'Any' : v}`
}

/** The values of a yes/no field that a link may carry to say no. Its only stored value is "1", so the controls never write one. */
const NO_VALUES: ReadonlySet<string> = new Set(['0', 'false', 'no'])

/** A yes/no field's chip: the field's name, or "<name>: No" for a "no" a link carries. The bar and the summary both read it here. */
export function binaryChipLabel(name: string, v: string): string {
  return NO_VALUES.has(v) ? `${name}: No` : name
}

export type ActiveFilterLabelArgs = Pick<ActiveFilterGroupArgs,
  'state' | 'status' | 'stage' | 'position' | 'priority' | 'year' | 'sessionStatus' | 'sessionName' |
  'tag' | 'subject' | 'field' | 'minRelevance' | 'positionOptions' | 'isMultiState' | 'committee' | 'committeeScope' | 'committeeLabels'
> & { customFieldDefs: ReadonlyArray<ChipFieldDef>; active?: readonly ActiveFilter[] }

/** Whether the list of active filters (when there is one) holds this group's filter as a chip. */
function chipGate(active: readonly ActiveFilter[] | undefined): (key: string) => boolean {
  if (!active) return () => true
  const keys = new Set(chipFilters(active).map(a => a.key))
  return key => keys.has(key)
}

// Every chip's label, one group per active dimension, in the order the chips
// are drawn. The same groups as buildActiveFilterGroups, minus the controls.
/** The Session capsule's labels, in the order its chips are drawn. */
function sessionLabels(a: Pick<ActiveFilterLabelArgs, 'sessionStatus' | 'year' | 'sessionName' | 'isMultiState'>): string[] {
  return [
    ...(a.sessionStatus ?? []).map(v => sessionChipLabel(`status:${v}`, a.isMultiState)),
    ...a.year.map(y => sessionChipLabel(`year:${y}`, a.isMultiState)),
    ...(a.sessionName ?? []).map(v => sessionChipLabel(`name:${v}`, a.isMultiState)),
  ]
}

export function activeFilterLabelGroups(a: ActiveFilterLabelArgs): { key: string; labels: string[] }[] {
  const groups: { key: string; labels: string[] }[] = []
  const drawn = chipGate(a.active)
  const push = (key: string, labels: string[]) => { if (labels.length > 0 && drawn(key)) groups.push({ key, labels }) }
  push('state', a.state)
  // The stages are a grouping inside Status, so their chips share its group, after the statuses (#677).
  push('status', [...a.status.map(s => decodeStatus(s) ?? s), ...a.stage.map(stageChipLabel)])
  push('position', a.position.map(p => positionChipLabel(p, a.positionOptions)))
  push('priority', a.priority.map(priorityChipLabel))
  push('year', sessionLabels(a))
  if (a.minRelevance > 0) push('minRelevance', [relevanceChipLabel(a.minRelevance)])
  push('tag', a.tag.map(tag => tag === FILTER_ANY ? 'Any tag' : tag))
  push('subject', a.subject.map(subject => subjectChipLabel(subject, a.isMultiState)))
  push('committee', (a.committee ?? []).map(c => committeeChipLabel(c, a.committeeScope, a.committeeLabels)))
  for (const [fieldId, values] of Object.entries(a.field)) {
    push(`field.${fieldId}`, values.map(v => customFieldChipLabel(fieldId, v, a.customFieldDefs)))
  }
  return groups
}

/** The group keys that are dimensions of the registry. A capsule's name is read from it as it renders, so a renamed dimension is renamed everywhere. */
const REGISTRY_KEYS: ReadonlySet<string> = new Set(FILTER_DIMENSIONS.map(d => d.key))
const dimensionName = (key: string): string =>
  REGISTRY_KEYS.has(key) ? filterDimensionLabel(key as FilterDimensionKey) : key === 'minRelevance' ? 'Relevance' : key

/** The scope filters that are on, as the chips the bar draws for them, each with the control that turns it off. */
export type ScopeChip = { key: string; label: string; onRemove: () => void }
export function buildScopeChips(
  on: { myBills: boolean; newMatches: boolean; unvoted: boolean; drafts: boolean },
  remove: { myBills: () => void; newMatches: () => void; unvoted: () => void; drafts: () => void },
): ScopeChip[] {
  return (['myBills', 'newMatches', 'unvoted', 'drafts'] as const)
    .filter(key => on[key])
    .map(key => ({ key, label: filterDimensionLabel(key), onRemove: remove[key] }))
}

// One group per active dimension, in filterDimensions registry order. Groups
// are what the AND/OR operator sits between, so a dimension with three
// selected values is ONE group of three chips, not three groups.
// Workflow-scope dimensions are absent by construction: they render in the
// scope cluster beside search and always narrow.
export function buildActiveFilterGroups(a: ActiveFilterGroupArgs): ActiveFilterGroup[] {
  const groups: ActiveFilterGroup[] = []
  const drawn = chipGate(a.active)
  // A `plain` group is a yes/no field: its chips stand alone, named for the field, with no capsule.
  const push = (key: string, chips: ReactNode[], name?: string, plain?: boolean) => {
    if (chips.length > 0 && drawn(key)) groups.push({ key, name: name ?? dimensionName(key), chips, ...(plain ? { plain: true as const } : {}), ...(filterAlwaysNarrows(key) ? { narrows: true } : {}) })
  }

  push('state', a.state.map(s => (
    <ActiveChip key={`state-${s}`} label={s} color="gray" onRemove={() => a.onRemoveState(s)} />
  )))
  // One chip group for Status, holding the status chips and then the stage chips (#677): a stage is a grouping inside Status.
  push('status', [
    ...a.status.map(s => (
      <ActiveChip key={`status-${s}`} label={decodeStatus(s) ?? s} color="gray" onRemove={() => a.onRemoveStatus(s)} />
    )),
    ...a.stage.map(s => (
      <ActiveChip key={`stage-${s}`} label={stageChipLabel(s)} color="gray" onRemove={() => a.onRemoveStage(s)} />
    )),
  ])
  push('position', a.position.map(p => {
    const posLabel = positionChipLabel(p, a.positionOptions)
    const posColor = POSITION_COLORS[p] ?? POSITION_FALLBACK
    return (
      <span key={`pos-${p}`} style={{
        fontSize: fontSize.sm, padding: '2px 4px 2px 8px', borderRadius: radius.sm,
        background: posColor.bg, color: posColor.color, border: `1px solid ${posColor.border}`,
        display: 'inline-flex', alignItems: 'center', gap: 3,
      }}>
        {posLabel}
        <button
          onClick={() => a.onRemovePosition(p)}
          style={{ background: 'none', border: 'none', padding: '0 2px', cursor: 'pointer', color: posColor.color, lineHeight: 1, fontSize: fontSize.base, display: 'flex', alignItems: 'center' }}
        >×</button>
      </span>
    )
  }))
  push('priority', a.priority.map(p => {
    if (p === FILTER_ANY || p === 'none') {
      return <ActiveChip key={`pri-${p}`} label={priorityChipLabel(p)} color="gray" onRemove={() => a.onRemovePriority(p)} />
    }
    const pc = PRIORITY_COLORS[p] ?? PRIORITY_COLORS['medium']
    return (
      <span key={`pri-${p}`} style={{
        fontSize: fontSize.sm, padding: '2px 4px 2px 8px', borderRadius: radius.sm,
        background: pc.fill, color: pc.text,
        display: 'inline-flex', alignItems: 'center', gap: 3,
      }}>
        {priorityChipLabel(p)}
        <button
          onClick={() => a.onRemovePriority(p)}
          style={{ background: 'none', border: 'none', padding: '0 2px', cursor: 'pointer', color: pc.text, lineHeight: 1, fontSize: fontSize.base, display: 'flex', alignItems: 'center' }}
        >×</button>
      </span>
    )
  }))
  // A capsule's chips carry the values alone: the capsule is named (`DIMENSION_NAME`).
  // The one Session capsule: the status, the years sessions met in, then the named sessions (#1332).
  push('year', [
    ...(a.sessionStatus ?? []).map(v => (
      <ActiveChip key={`sessionStatus-${v}`} label={sessionChipLabel(`status:${v}`, a.isMultiState)} color="gray" onRemove={() => a.onRemoveSessionStatus?.(v)} />
    )),
    ...a.year.map(y => (
      <ActiveChip key={`year-${y}`} label={sessionChipLabel(`year:${y}`, a.isMultiState)} color="gray" onRemove={() => a.onRemoveYear(y)} />
    )),
    ...(a.sessionName ?? []).map(v => (
      <ActiveChip key={`sessionName-${v}`} label={sessionChipLabel(`name:${v}`, a.isMultiState)} color="gray" onRemove={() => a.onRemoveSessionName?.(v)} />
    )),
  ])
  if (a.minRelevance > 0) {
    push('minRelevance', [
      <ActiveChip key="minRelevance" label={a.minRelevance >= 10 ? '10' : `${a.minRelevance}+`} color="gray" onRemove={a.onRemoveMinRelevance} />,
    ])
  }
  push('tag', a.tag.map(tag => (
    <ActiveChip key={`tag-${tag}`} label={tag === FILTER_ANY ? 'Any tag' : tag} color="gray" onRemove={() => a.onRemoveTag(tag)} />
  )))
  push('subject', a.subject.map(subject => {
    return (
      <ActiveChip
        key={`subject-${subject}`}
        label={subjectChipLabel(subject, a.isMultiState)}
        color="gray"
        onRemove={() => a.onRemoveSubject(subject)}
      />
    )
  }))
  push('committee', (a.committee ?? []).map(c => (
    <ActiveChip
      key={`committee-${c}`}
      label={committeeChipLabel(c, a.committeeScope, a.committeeLabels)}
      color="gray"
      onRemove={() => a.onRemoveCommittee?.(c)}
    />
  )))
  for (const [fieldId, values] of Object.entries(a.field)) {
    const def = a.customFieldDefs.find(fld => fld.id === fieldId || fld.slug === fieldId)
    if (def?.type === 'binary') {
      // A yes/no field is on or off, like the scope filters: one chip named for the field. Its only stored value is "1", so a
      // "no" is not reachable from the controls, but a link can carry one.
      push(`field.${fieldId}`, values.map(v => (
        <ActiveChip key={`cf-${fieldId}-${v}`} label={binaryChipLabel(def.name, v)} color="blue" onRemove={() => a.onRemoveField(fieldId, v)} />
      )), def.name, true)
      continue
    }
    push(`field.${fieldId}`, values.map(v => {
      return (
        <ActiveChip
          key={`cf-${fieldId}-${v}`}
          label={v === FILTER_ANY ? 'Any' : v}
          color="gray"
          onRemove={() => a.onRemoveField(fieldId, v)}
        />
      )
    }), def?.name ?? fieldId)
  }
  return groups
}
