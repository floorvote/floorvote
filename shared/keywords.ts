/**
 * Keyword matching. THE single implementation — `api` and `central` both
 * import from here.
 *
 * This replaced a hand-mirrored pair of matchers plus four script copies, and a
 * hardcoded `WORD_BOUNDARY_KEYWORDS = new Set(['election'])` that existed
 * because `election` is a substring of `selection`. Operators can now express
 * that themselves, for any keyword.
 *
 * Syntax: `*` matches any run of characters, `#` matches exactly one digit,
 * and a keyword with no wildcard matches a whole token. Letters and digits are
 * both token characters; each `*` relaxes the boundary on that side.
 *
 *   election     exact token   election
 *   election*    starts a token election, elections, election2024
 *   *election    ends a token   election, selection, reelection
 *   *election*   anywhere       all of the above
 *   5.#*         a statute chapter  5.02, 5.35  (not 115.385, not "(b) 5.,")
 *   19.85        an exact section   19.85  (not 19.851)
 *   *            every bill     (only when it is the sole entry)
 *
 * The boundary class is [a-zA-Z0-9]: a digit is inside a token exactly as a
 * letter is, so `election` does NOT match "election2024" — `election*` does.
 * The class was letters-only until statute citations needed expressing. Bill
 * descriptions lead with the sections a bill affects ("An Act to amend 6.86
 * (1) (a) 2.; to create 5.02 of the statutes; Relating to: ..."), which makes a
 * chapter a usable intake signal without reading bill text — but only if the
 * left boundary blocks on digits, or chapter 5 also matches 115.385. Measured
 * across 32,750 bills in seven tenants when the class changed: zero keywords
 * in use had a digit directly abutting them, so nothing changed but this.
 *
 * `#` exists because `*` is unbounded. A citation's trailing subdivision is
 * "5." followed by punctuation, so `5.*` matches subdivisions of every other
 * chapter too (measured 32% precision); requiring a digit after the dot is
 * what separates a chapter from a subdivision (100%). `#` was a literal
 * character before it was a token — no keyword in any tenant used one.
 * Claiming it is a one-way door, taken deliberately: there is no escape
 * syntax, so no keyword can contain a literal '#' from here on. Nothing in
 * bill text needs one today; a keyword that did would have to be spelled
 * around it, or the syntax would need an escape this file does not have.
 *
 * The boundary class is also ASCII-only, so accented and non-Latin letters
 * never count as boundaries: `élection` matches inside `réélection`, silently
 * behaving like a substring keyword instead of a whole-word one.
 */

/**
 * The wildcard sentinel. Matches every bill, but ONLY as the sole entry in a
 * list — see `effectiveKeywords`. Under glob semantics this is just the pattern
 * that matches anything, so it is the degenerate case of the general rule
 * rather than a special case beside it.
 */
export const WILDCARD_KEYWORD = '*'

/**
 * True for any keyword that is nothing but asterisks after trimming (`*`,
 * `**`, `***`, ...). All of these are the wildcard: `'*'.split('*')` and
 * `'**'.split('*')` both produce only empty segments, so they compile to the
 * same unanchored "match anything" pattern. `compileKeyword` and
 * `effectiveKeywords` both call this so the two cannot drift apart.
 */
export function isWildcardKeyword(pattern: string): boolean {
  const trimmed = pattern.trim()
  return trimmed.length > 0 && /^\*+$/.test(trimmed)
}

const BOUNDARY_L = '(?<![a-zA-Z0-9])'
const BOUNDARY_R = '(?![a-zA-Z0-9])'

/** The digit token. One `#` in a pattern matches exactly one digit. */
export const DIGIT_TOKEN = '#'

/**
 * The most a new keyword can be: 60 characters and 3 wildcard characters (each
 * `#` counts, and a run of `*` counts once, as the matcher collapses it). Pieces
 * between wildcards are matched one after another in linear time (see
 * `matchSteps`), so these caps are not what keeps matching fast, and the
 * matcher runs a keyword of any size. They bound a keyword an admin adds to a
 * size an operator would write. A keyword already saved is never checked, so
 * an upgrade never stops a saved keyword from matching.
 */
export const MAX_KEYWORD_LENGTH = 60
export const MAX_KEYWORD_WILDCARDS = 3

/** True when `keyword` is a string within both caps. */
export function keywordWithinLimits(keyword: string): boolean {
  if (typeof keyword !== 'string' || keyword.length > MAX_KEYWORD_LENGTH) return false
  // A run of `*` is one wildcard, as the matcher collapses it, so `****` (match all) is within the cap.
  let wildcards = 0
  for (const ch of keyword.replace(/\*+/g, '*')) {
    if (ch === '*' || ch === DIGIT_TOKEN) wildcards++
  }
  return wildcards <= MAX_KEYWORD_WILDCARDS
}

/**
 * The most keywords a list can hold. Each distinct keyword is compiled and
 * cached, and every bill is tested against every keyword, so an unbounded list
 * is unbounded work. The largest saved list at the time of the cap had 72.
 */
export const MAX_KEYWORDS = 500

/** The refusal shown when a list is over `MAX_KEYWORDS`. */
export function keywordCountMessage(): string {
  return `A keyword list can hold at most ${MAX_KEYWORDS} keywords.`
}

/**
 * The longest keyword central registers. Central keeps any keyword an instance
 * has saved, whatever its wildcards, and drops only one longer than this.
 */
export const MAX_REGISTERED_KEYWORD_LENGTH = 200

/**
 * The keywords in `keywords` that are over a cap and not in `saved`. THE check
 * for the instance's keyword routes: a keyword already saved passes unchanged,
 * and only one an admin is adding now must be within the caps.
 */
export function keywordsOverLimit(keywords: string[], saved: readonly string[]): string[] {
  const kept = new Set(saved)
  return keywords.filter(k => !kept.has(k) && !keywordWithinLimits(k))
}

/** The refusal shown when new keywords are over a cap, naming each one. */
export function keywordLimitMessage(offending: string[]): string {
  return `Each new keyword can be at most ${MAX_KEYWORD_LENGTH} characters with at most ${MAX_KEYWORD_WILDCARDS} wildcards (* or ${DIGIT_TOKEN}): ${offending.map(k => `"${k}"`).join(', ')}.`
}

function escapeLiteral(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** A literal piece of a keyword as regex source: each `#` is one digit. */
function pieceSource(part: string): string {
  return part.split(DIGIT_TOKEN).map(escapeLiteral).join('\\d')
}

/**
 * A compiled keyword: the pieces between its `*`s as global RegExps to be found
 * in order, plus the longest literal run in the pattern, lowercased, for the
 * prefilter in `matchesUnion`.
 *
 * Joining the pieces into one regex with `.*` between them backtracks: a
 * pattern like `a*a*a*ab` on a long text that nearly matches tries every
 * combination of positions, which is cubic in the text length, and a regex
 * cannot be interrupted. Finding each piece in turn, from where the last one
 * ended, takes one forward scan per piece and gives the same answer, since the
 * earliest placement of each piece leaves the most room for the rest.
 */
type Compiled = { steps: RegExp[]; multi: boolean; lit: string }

// The matcher runs once per keyword per bill, so compiling on every call would
// rebuild the same RegExps thousands of times in a queue batch. Keyed by the raw
// pattern; the set of distinct patterns is bounded by tenant config size.
const cache = new Map<string, Compiled | null>()

/** The trimmed pieces of a pattern, split on runs of `*`, or null if it is degenerate. */
function patternParts(pattern: string): string[] | null {
  const trimmed = pattern.trim()
  if (trimmed.length === 0 || isWildcardKeyword(trimmed)) return null
  // A run of '*' is one wildcard (`a***b` is `a*b`). An all-asterisk pattern is
  // caught by isWildcardKeyword above, but an interior run is not.
  // Runs of '#' are NOT collapsed: each one means one digit, so `5.##` and
  // `5.#` are different patterns.
  return trimmed.replace(/\*+/g, '*').split('*')
}

/**
 * Compile one keyword, or null if it is degenerate (empty, whitespace-only, or
 * the bare wildcard, which callers handle before reaching here). Any length
 * and any number of wildcards compiles.
 */
function compilePattern(pattern: string): Compiled | null {
  const cached = cache.get(pattern)
  if (cached !== undefined) return cached

  let compiled: Compiled | null = null
  const parts = patternParts(pattern)
  if (parts) {
    // The first piece must start at a token boundary unless the pattern opens
    // with `*`, and the last must end at one unless it closes with `*`. Empty
    // pieces (from a leading or trailing `*`) are not searched for.
    const left = parts[0] === '' ? '' : BOUNDARY_L
    const right = parts[parts.length - 1] === '' ? '' : BOUNDARY_R
    const last = parts.length - 1
    const steps = parts
      .map((part, i) => (part === '' ? null : new RegExp(`${i === 0 ? left : ''}${pieceSource(part)}${i === last ? right : ''}`, 'gi')))
      .filter((re): re is RegExp => re !== null)
    // Every literal segment must appear verbatim for the match to succeed, so the
    // longest one is a sound and cheap precondition. Lowercased because the
    // match is case-insensitive and the prefilter compares against lowercased
    // text; empty when the pattern is all stars and separators, in which case
    // the prefilter is skipped.
    //
    // Split on '#' as well as '*': a '#' stands for a digit the prefilter
    // cannot know, so a run containing one is not a verbatim literal. Taking
    // the whole run would put a '#' into the substring test, which no bill text
    // contains, and the prefilter would reject every bill before the match ran
    // — turning `5.#*` into a keyword that silently matches nothing.
    const lit = parts
      .flatMap(part => part.split(DIGIT_TOKEN))
      .filter(x => x !== '')
      .sort((a, b) => b.length - a.length)[0] ?? ''
    compiled = { steps, multi: parts.length > 1, lit: lit.toLowerCase() }
  }
  cache.set(pattern, compiled)
  return compiled
}

// What `.` does not cross: a gap matched by `*` stays on one line.
const LINE_BREAK = /[\n\r\u2028\u2029]/

/** True when every step is found in order within `text`, each starting where the one before ended. */
function matchSteps(steps: RegExp[], text: string): boolean {
  let pos = 0
  for (const re of steps) {
    re.lastIndex = pos
    const m = re.exec(text)
    if (!m) return false
    pos = m.index + m[0].length
  }
  return true
}

function matchCompiled(c: Compiled, text: string): boolean {
  if (!c.multi || !LINE_BREAK.test(text)) return matchSteps(c.steps, text)
  return text.split(LINE_BREAK).some(line => matchSteps(c.steps, line))
}

/**
 * The anchored RegExp for one keyword, or null if it is degenerate. For callers that want a single RegExp; the matcher itself uses `matchSteps`,
 * which gives the same answer without backtracking across the pieces.
 */
export function compileKeyword(pattern: string): RegExp | null {
  const parts = patternParts(pattern)
  if (!parts) return null
  const left = parts[0] === '' ? '' : BOUNDARY_L
  const right = parts[parts.length - 1] === '' ? '' : BOUNDARY_R
  return new RegExp(`${left}${parts.map(pieceSource).join('.*')}${right}`, 'i')
}

/**
 * Resolve a stored list to the keywords that actually apply.
 *
 * A bare `*` matches everything only when it is alone. In a longer list it is
 * dropped: `['election', '*']` is far more likely a mistake than an intent,
 * since the wildcard would make every sibling redundant.
 */
function effectiveKeywords(keywords: string[]): { wildcard: boolean; list: string[] } {
  if (keywords.length === 1 && isWildcardKeyword(keywords[0])) {
    return { wildcard: true, list: [] }
  }
  return { wildcard: false, list: keywords.filter(k => !isWildcardKeyword(k)) }
}

/** Match `text` against the union of `keywords`, reporting which one hit. */
export function matchesUnion(text: string, keywords: string[]): { matched: boolean; keyword: string } {
  const { wildcard, list } = effectiveKeywords(keywords)
  // Always report the canonical WILDCARD_KEYWORD ('*') here, even though the
  // literal stored/sole entry might be '**' or '***'. Callers persist this
  // value as matched_keyword and later compare it against WILDCARD_KEYWORD
  // (or isWildcardKeyword) to decide things like "this came from the
  // catch-all, skip provider-side handling for it" — normalizing here keeps
  // that comparison exact-match-safe instead of forcing every call site to
  // re-derive wildcard-ness from an arbitrary run of stars.
  if (wildcard) return { matched: true, keyword: WILDCARD_KEYWORD }
  // Lowercased once per call for the prefilter below. The regexes carry 'i' and
  // are tested against the original text, so this is only ever a fast reject.
  const lower = text.toLowerCase()
  for (const kw of list) {
    const compiled = compilePattern(kw)
    if (!compiled) continue
    // A glob can only match where its literal runs appear verbatim, so a cheap
    // substring test rejects the overwhelming majority of bills before the
    // regex engine is involved. This matters: the lookbehind and lookahead
    // assertions are far more expensive than String.includes, and replacing
    // includes with a bare regex made a full-corpus keyword resync ~30x slower
    // (325ms -> 9.8s over 83k bills). The prefilter puts that back (290ms) with
    // an identical result set, because a pattern whose longest literal is
    // absent cannot match.
    if (compiled.lit !== '' && !lower.includes(compiled.lit)) continue
    if (matchCompiled(compiled, text)) return { matched: true, keyword: kw }
  }
  return { matched: false, keyword: '' }
}

/** Boolean form of `matchesUnion`. */
export function matchesKeywords(text: string, keywords: string[]): boolean {
  return matchesUnion(text, keywords).matched
}

/**
 * The fields of a bill that keywords are matched against. Takes fields, not a
 * database row, so central and the instance can each feed it from their own
 * schema.
 *
 * `description` is the provider's bill description. Central stores it as
 * `bills.description`; the instance stores the same text as `bills.abstract`
 * (central's /bills route returns it as `abstract: bill.description`), so an
 * instance caller passes its `abstract` here.
 */
export type BillMatchFields = {
  title: string | null | undefined
  description: string | null | undefined
  billNumber: string
}

/**
 * THE definition of a bill's keyword match text: title, description, and bill
 * number, joined by single spaces. Every place that decides whether a bill
 * matches a keyword list builds its text here — central's sync, seed, and
 * resync paths, and the instance's save-time preview, resync, demote check,
 * and queue processor — so an instance's prediction cannot differ from what
 * central matches.
 *
 * The bill number is part of the text so an operator can track a specific bill
 * ("hb 1019") or a prefix ("hb*"). A missing title or description contributes
 * empty text; the spaces between fields stay, so a token cannot span two.
 */
export function billMatchText({ title, description, billNumber }: BillMatchFields): string {
  return `${title ?? ''} ${description ?? ''} ${billNumber}`
}
