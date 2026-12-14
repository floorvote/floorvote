import { Fragment, type ReactNode } from 'react'
import { ActiveChip } from './FilterPanel'
import { GroupOperator, type AlsoApplied } from './GroupOperator'
import type { ActiveFilterGroup, ScopeChip } from './activeFilterGroups'
import { color, fontSize, fontWeight, radius } from '../../styles/tokens'

/**
 * The bar of active filters (#1221). The filters that always narrow come first, joined by a fixed AND: the session
 * year, then the scope filters that are on. After them, the other groups: with two or more they sit in one bracket,
 * opened by the group operator (ANY OF / ALL OF) and joined by it (OR / AND), which governs only what is inside;
 * with fewer there is no bracket and no operator, and the one group joins by a fixed AND like the rest.
 * Every group is a capsule: its name, then its values joined by "or".
 */
const word: React.CSSProperties = { fontSize: fontSize.xs, color: color.textMuted }

const And = () => (
  <span data-testid="fixed-and" aria-hidden style={{ ...word, fontWeight: fontWeight.semibold, letterSpacing: '0.05em', padding: '0 2px' }}>AND</span>
)

function Capsule({ group }: { group: ActiveFilterGroup }) {
  // A yes/no field is a plain chip, as a scope filter is: no capsule.
  if (group.plain) return <span key={group.key} data-testid={`chip-${group.key}`} style={{ display: 'contents' }}>{group.chips}</span>
  return (
    <span data-testid={`capsule-${group.key}`} style={{
      display: 'inline-flex', flexWrap: 'wrap', alignItems: 'center', gap: 3, padding: '2px 3px 2px 6px',
      borderRadius: radius.md, background: color.white, border: `1px solid ${color.borderStrong}`,
    }}>
      <span style={{ ...word, fontWeight: fontWeight.semibold, color: color.textSecondary }}>{group.name}</span>
      {group.chips.map((chip, i) => (
        <Fragment key={i}>
          {i > 0 && <span style={word}>or</span>}
          {chip}
        </Fragment>
      ))}
    </span>
  )
}

/** A search longer than this is cut, with an ellipsis, where the operator's hover names it. */
const SEARCH_SHOWN = 30

export function ActiveFilterBar({ groups, scopes, match, onToggleMatch, search = '', testId = 'active-filter-chips', marginBottom = 4 }: {
  groups: ActiveFilterGroup[]
  /** The search box's text: a search always applies, so the operator's hover names it. */
  search?: string
  scopes: ScopeChip[]
  match: 'all' | 'any'
  onToggleMatch: () => void
  testId?: string
  marginBottom?: number
}) {
  const narrowing: ReactNode[] = [
    ...groups.filter(g => g.narrows).map(g => <Capsule key={g.key} group={g} />),
    ...scopes.map(s => (
      <span key={s.key} data-chip-scope={s.key} style={{ display: 'contents' }}>
        <ActiveChip label={s.label} color="blue" onRemove={s.onRemove} />
      </span>
    )),
  ]
  const facts = groups.filter(g => !g.narrows)
  // Fewer than two groups: nothing for the operator to join, so no bracket.
  const bracketed = facts.length >= 2
  const names = facts.map(g => g.name)
  // The filters outside the box that are on, which the operator's hover names: the year, the scopes, then the search.
  const q = search.trim()
  const also: AlsoApplied[] = [
    ...groups.filter(g => g.narrows).map(g => ({ name: g.name })),
    ...scopes.map(s => ({ name: s.label })),
    ...(q ? [{ lead: 'your search for ', name: `"${q.length > SEARCH_SHOWN ? `${q.slice(0, SEARCH_SHOWN)}…` : q}"` }] : []),
  ]
  const units: ReactNode[] = [...narrowing, ...(bracketed ? [] : facts.map(g => <Capsule key={g.key} group={g} />))]
  if (units.length === 0 && !bracketed) return null

  return (
    <div data-testid={testId} style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginBottom, alignItems: 'center' }}>
      {units.map((u, i) => (
        <Fragment key={i}>
          {i > 0 && <And />}
          {u}
        </Fragment>
      ))}
      {bracketed && (
        <>
          {units.length > 0 && <And />}
          <span data-testid="filter-bracket" style={{
            display: 'inline-flex', flexWrap: 'wrap', alignItems: 'center', gap: 4, padding: '3px 6px',
            border: `1px solid ${color.borderDefault}`, borderRadius: radius.md, background: color.white,
          }}>
            <GroupOperator lead groups={names} also={also} match={match} onToggle={onToggleMatch} />
            {facts.map((g, i) => (
              <Fragment key={g.key}>
                {i > 0 && <GroupOperator groups={names} also={also} match={match} onToggle={onToggleMatch} />}
                <Capsule group={g} />
              </Fragment>
            ))}
          </span>
        </>
      )}
    </div>
  )
}
