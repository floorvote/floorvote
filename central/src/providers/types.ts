import type { Env } from '../types'
import type { StatusStage } from '../../../shared/statusStages'
import type { ExtraDisplay, ExtraPlacement } from '../../../shared/providerExtras'
import type { CalendarKind } from '../../../shared/calendarKinds'
import type { RelationshipKind } from '../../../shared/relationshipKinds'
import type { DataAttribution } from '../../../shared/dataAttribution'

/**
 * The provider interface, and every shape that crosses the boundary between
 * core and a provider.
 *
 * A provider is where central gets a state's legislative data: LegiScan by
 * default, or a legislature's own feed. It knows one API and how to map what
 * that API returns into the shapes below. Core decides what to sync and when,
 * and does the writing to D1 and R2, keyword matching, and tenant
 * notification. Two things hold that line. ESLint lets provider code import
 * only `./sdk` (which re-exports this file), and lets core reach a provider
 * only through the registry in `./index`. And `ctx.env` carries only the env
 * keys a provider declares, so it never holds central's database, buckets, or
 * queues.
 *
 * The shapes are LegiScan's, since it was the first provider. Every provider
 * maps into them. Every id in them (`bill_id`, `session_id`, `doc_id`, and the
 * `billId` and `sessionId` core passes in) is a central id. For LegiScan,
 * central ids equal LegiScan's own. A provider whose native ids differ maps
 * between the two.
 */
export interface Provider<K extends ProviderEnvKey = ProviderEnvKey> {
  /** Stable id. Never shown to members. */
  readonly id: string

  /**
   * The provider's name as members and operators read it, such as "DC
   * Council". It names the publisher rather than the system.
   */
  readonly displayName: string

  /**
   * What members call the body whose calendar `listBodyEvents` returns, such
   * as "Council": the Calendar page's control reads "Council events". Only a
   * provider that publishes a calendar needs one; without it the control reads
   * "Legislature events".
   */
  readonly bodyName?: string

  /**
   * The credit instances show for this provider's data, in the footer of
   * every instance covering one of its states: the publisher's name and link,
   * one plain sentence on where the data comes from and its terms, and the
   * license when it has one that asks for credit. Central sends it to an
   * instance with the states the provider owns for it (lib/attribution.ts),
   * so a provider needs no web code and no instance setting.
   */
  readonly attribution: DataAttribution

  /**
   * Who maintains the provider, and the API keys it reads, for the provider table on the published
   * "Using data directly from legislatures" page (scripts/gen-state-coverage.ts). A provider can't ship without it.
   */
  readonly coverage: ProviderCoverage

  /**
   * The env keys this provider reads, such as its API key. `ctx.env` holds
   * these and nothing else.
   */
  readonly envKeys: readonly K[]

  /**
   * The states the provider can serve. Every snapshot provider lists them.
   * LegiScan leaves it out, since it serves any state. Which provider a state
   * actually syncs from is core's state ownership table
   * (lib/stateProviders.ts), and a claim for a state not listed here is refused.
   */
  readonly states?: readonly string[]

  /**
   * Whether this deployment has what the provider needs to run, such as its
   * API key, judged from its own env keys. Omitted when it needs nothing. A
   * claim for a provider that isn't configured is refused, and its sync skips.
   */
  configured?(env: Readonly<Pick<Env, K>>): boolean

  /** Every session the provider lists for a state, current and prior. */
  listSessions(state: string, ctx: ProviderContext<K>): Promise<SyncSession[]>

  /**
   * One entry per measure in a session, with enough to keyword-match it and a
   * `change_hash` that moves whenever the measure does. Drives the full pass.
   * A provider lists a session's measures either this way or with `snapshot`.
   */
  listMeasures?(session: SessionRef, ctx: ProviderContext<K>): Promise<SyncEntry[]>

  /**
   * The cheap form of `listMeasures`: each measure's id, number, and change
   * hash, nothing else. Drives the raw pass, which re-fetches tracked measures
   * whose hash moved between full passes. Without it, a provider's sessions
   * skip their raw-pass hours and sync in full passes only.
   */
  listChangeHashes?(session: SessionRef, ctx: ProviderContext<K>): Promise<SyncHashEntry[]>

  /**
   * One measure's full record. A provider that builds it from a per-measure
   * details response returns that response too.
   */
  fetchMeasure(measure: MeasureRef, ctx: ProviderContext<K>): Promise<CentralMeasure | MeasureWithDetails>

  /**
   * The provider's own copy of one text document (`MeasureText.doc_id`), for
   * when the state's link won't yield it. Core checks the bytes against the
   * declared type, size, and `text_hash` before storing them. Omitted when the
   * provider keeps no copies of documents.
   */
  fetchDocument?(docId: number, ctx: ProviderContext<K>): Promise<ProviderDocument>

  /**
   * A better copy of a text than its `state_link`, tried first: the provider's own rendering of the same document
   * (GovInfo renders a version's XML into HTML rather than store its PDF, #1101). Resolves with the copy, or null
   * when there is none, so core goes on to `state_link`; the provider logs why. A copy is stored under the type it
   * declares in `mime`, and the text's row takes that type, since it describes what is stored. A provider that
   * implements this keeps `state_link` as the original, and core takes the original's type from that link's
   * extension when it falls back to it.
   */
  fetchPreferredText?(text: { docId: number; stateLink: string }, ctx: ProviderContext<K>): Promise<ProviderDocument | null>

  /**
   * What the provider's codes are called: a label, stage, rank, and terminal
   * flag for every status code it writes to `bills.status`, and labels for its
   * bill and calendar event types. Kept in the provider's `vocabulary.ts`. The
   * bill API sends each bill's label, stage, and rank. A status, bill type, or
   * event type carries no description of what it means: that is procedure,
   * and FloorVote doesn't explain it.
   */
  readonly vocabulary: ProviderVocabulary

  /** A sponsor's profile page on the provider's site, for a person record with no link of its own. */
  personUrl?(person: { state: string; name: string; peopleId: number }): string

  /**
   * A person's own profile page, for a link on their name wherever it appears:
   * a sponsor, or a voter in a roll call. Built from what central stored for
   * the person, `bio` (the parsed `bio_json`) and `ballotpedia`, so it needs no
   * call to the provider. Null when it has none. Core sends only an http(s) URL,
   * and a voter with no profile URL is plain text. `personUrl` stays the last
   * resort for a sponsor alone. Omitted when the provider has no per-person page.
   */
  profileUrl?(person: { bio: { social?: { biography?: string } } | null; ballotpedia: string | null }): string | null

  /**
   * Keep the calendar identity central gave every entry before identities
   * were stored: the event type id plus the description, without the date.
   * Only LegiScan sets this. Its entries' identities are in every subscriber's
   * calendar UIDs, so they never change. Every other provider's entries are
   * identified by the shared rule in core's lib/billCalendar.ts: the
   * provider's own event id, or else the kind, date, and description.
   */
  readonly legacyCalendarIdentity?: boolean

  /**
   * The events of a bill's dated progress (`CentralMeasure.progress`) that are
   * statuses: the codes `bills.status` takes. With it, core can read the
   * status a bill held on an earlier day (lib/statusAsOf.ts). Omitted by a
   * provider that publishes no dated progress.
   */
  readonly statusProgress?: readonly number[]

  /**
   * Where a bill stood on a calendar day, read from the compact record the
   * provider stores for it (`provider_records.raw_json`), for a bill central
   * holds no history for (a stub no instance tracks). Null when the record
   * can't say. Omitted by a provider whose stubs carry history, or whose
   * records hold nothing dated.
   */
  readonly asOfRecord?: (raw: unknown, date: string) => RecordAsOf | null

  /**
   * The legislature's own calendar for a state: its hearings, roundtables,
   * and meetings, with or without bills on the agenda, dated from `range.from`
   * to `range.to` (YYYY-MM-DD, both inclusive). Core asks for one month at a
   * time and keeps each event under its `event_id` (lib/bodyEvents.ts). List
   * every event the feed shows for the range, past ones too. Throw on an
   * error or a shape the mapping doesn't read, and core changes nothing for
   * that month. An empty list is no evidence that anything went away.
   * Omitted when the provider publishes no calendar of its own.
   */
  listBodyEvents?(state: string, range: { from: string; to: string }, ctx: ProviderContext<K>): Promise<BodyEvent[]>

  /**
   * Fill what the provider keeps between runs (`ctx.cache`) for a state it
   * serves but doesn't own yet, so its calendar is ready the moment it does.
   * Core calls it from the hourly body-event job for each such state an
   * instance covers, in place of `listBodyEvents`, logs a throw, alerts once
   * throws have gone on for hours (as a failing sync session does), and
   * reports the outcome to an operator's sync (cron/body-events.ts). A throw's
   * message goes in the alert, so name what failed to warm in it. Write
   * nothing but the cache and the call log: no ids, no sessions, and nothing
   * a calendar shows. The provider's own
   * `ctx.alert` may still email the operators, as it would once the provider
   * owns the state (GovInfo's, for a quarantined meeting). Return whether the
   * cache is now ready (`warm`), or null when there was nothing to do (no key
   * set, say). Only a provider with `listBodyEvents` and a calendar that takes
   * a long first read (GovInfo's committee meetings) needs one.
   */
  warmBodyEvents?(state: string, ctx: ProviderContext<K>): Promise<{ warm: boolean } | null>

  /**
   * The calendar UID instances give one of the provider's body events. Only
   * a provider whose events already have UIDs in someone's calendars sets
   * this: LIMS keeps the UIDs the contributor's fork issued for Council
   * hearings. Every other provider's events get core's (bodyEventUid in
   * lib/bodyEvents.ts). Must never change for an event.
   */
  bodyEventUid?(eventId: string): string

  /**
   * The provider's per-member vote datasets for a state, one per session, each
   * with a hash that changes whenever its contents do. With
   * `fetchVoteDataset`, drives the weekly per-member vote load: core compares
   * hashes and downloads only datasets that changed. Omitted when the
   * provider's measure records carry member votes themselves, or it has none.
   */
  listVoteDatasets?(state: string, ctx: ProviderContext<K>): Promise<VoteDataset[]>

  /**
   * One session's vote dataset, as the bytes of a ZIP archive, streamed so
   * core can read it as it downloads. Core reads `vote/*.json` entries, each
   * `{ roll_call: { roll_call_id, votes: [{ people_id, vote_id, vote_text }] } }`
   * (LegiScan's getRollCall shape), and `people/*.json` entries, each
   * `{ person: MeasurePerson }`, at any depth, and `bill/*.json` entries,
   * each `{ bill: { bill_id, change_hash, subjects: [{ subject_id,
   * subject_name }] } }` (getBill's shape), whose subjects refresh central's.
   * It fails a load that has none of the three.
   */
  fetchVoteDataset?(dataset: VoteDataset, ctx: ProviderContext<K>): Promise<ReadableStream<Uint8Array>>

  // Snapshot providers. A feed with no modified-since filter and no cheap
  // change list is read as a snapshot: every record of a session, raw, with a
  // hash. Core's snapshot sync (cron/sync-snapshots.ts) stores each changed
  // record and hands it back, to `toEntry` for the full pass and to
  // `fetchMeasure` for the ingest. Its sessions refresh through `listSessions`
  // once a day, and whenever none is due to sync.

  /** Which of the provider's stored sessions for a state to sync now. */
  selectSessions?<S extends StoredSession>(sessions: S[], today: string): S[]

  /**
   * Every record the provider lists for one session, and any legislators the
   * listing names. A provider whose feed answers conditional requests can
   * return its file's ETag, and say the file is unchanged when a later
   * request with `session.etag` comes back 304.
   */
  snapshot?(session: SnapshotSession, ctx: ProviderContext<K>): Promise<ProviderSnapshot>

  /**
   * The full-pass entry for one record. `stored` is what central already holds
   * for the measure, which a listed record may lack.
   */
  toEntry?(record: ProviderRecord, stored: { description: string | null }, ctx: ProviderContext<K>): Promise<SyncEntry>

  /**
   * The provider's legislators, for core to upsert into `people` after a
   * session refresh. `sessions` are the sessions just listed and every other
   * session central holds this provider's measures in, so a sponsor who has
   * since left still resolves.
   */
  listPeople?(sessions: StoredSession[], ctx: ProviderContext<K>): Promise<ProviderPerson[]>

  /**
   * The person id the provider gives each of these Bioguide ids wherever it
   * names that member (as a sponsor or a voter), for a provider that mints its
   * person ids from Bioguide ids (GovInfo). A cutover's plan uses it to match
   * every legislator the losing provider holds a Bioguide id for, not only the
   * sponsors of the measures it reads. It asks nothing of the network: ids
   * come from `ctx.ids`, which a plan answers without writing. An id the
   * provider could never name is left out of the answer.
   */
  personIdsForBioguide?(bioguideIds: string[], ctx: ProviderContext<K>): Promise<Map<string, number>>

  /**
   * Specific measures by number, from any session, for an operator importing
   * measures the scheduled sync doesn't cover. Core creates each session that
   * is missing, stores the records, and tracks the measures for the instance.
   */
  importMeasures?(numbers: string[], ctx: ProviderContext<K>): Promise<ProviderImport>

  /**
   * The env key of a queue binding for this provider's ingests, for an API
   * that needs less concurrency than the shared ingestor queue allows. Core
   * falls back to INGESTOR_QUEUE when the binding is unset. The provider never
   * sees the queue itself.
   */
  readonly ingestQueue?: ProviderEnvKey

  /**
   * The hours of the day (0 through 23, ET) at which a session of this
   * provider with no `full_sync_hours_et` override runs a full pass. Omitted
   * means LegiScan's schedule (`DEFAULT_FULL_HOURS_ET`) and its raw passes in
   * between. A provider whose pass is cheap lists every hour.
   */
  readonly fullHoursEt?: readonly number[]

  /**
   * For a provider whose per-measure details can change while its listed
   * record doesn't: core re-queues tracked measures whose status isn't
   * terminal in the vocabulary once their details are older than `maxAge` (an
   * SQLite datetime modifier, such as '-2 days'), at most `perPass` per pass.
   */
  readonly detailsRefresh?: { maxAge: string; perPass: number }

  /**
   * For a provider whose full ingest is cheap (no metered budget): every
   * changed bill of its states gets a full ingest, tracked or not, in place of
   * a monitor stub, so every covering instance holds full bills. Bills that
   * have never had a full ingest are queued at most `perPass` a pass across
   * all the provider's sessions, fewer while earlier ones still wait in the
   * queue, so a backfill or a new session's first pass drains over several
   * passes at the pace the queue does; a
   * changed bill already fully ingested is queued without a cap. LegiScan
   * declares nothing: a getBill per untracked bill would spend its budget.
   */
  readonly ingestAll?: { perPass: number }

  /**
   * Whether the provider's measure carries the bill's whole set of roll calls,
   * every time. Core's ingest then replaces the bill's roll calls: a roll call
   * the bill holds that the measure doesn't name is deleted, with its member
   * votes, so a provider can change how it derives roll call ids, or stop
   * emitting a vote, and the old rows go on the bill's next ingest. Leave it
   * off (the default) unless an empty or short `votes` always means the bill
   * has none: a feed that can answer without a section (LIMS's details with
   * no actions) would have its stored votes wiped. Without it the ingest only
   * upserts roll calls.
   */
  readonly replacesRollCalls?: boolean
}

/** What a provider declares about itself for the published provider table (`Provider.coverage`). */
export interface ProviderCoverage {
  /** GitHub handles, without the @. The same people CODEOWNERS names for the provider's directory. */
  readonly maintainers: readonly string[]
  /** The API keys the provider reads, each one of its `envKeys`. Omitted when it needs none. */
  readonly keys?: readonly ProviderKey[]
}

/** One API key a provider reads, as the published provider table lists it. */
export interface ProviderKey {
  /** The secret's name, one of the provider's `envKeys`. */
  readonly name: string
  /** Where a deployer gets the key. */
  readonly signUp: string
  /**
   * What the key adds, for an optional key: "bill text". Omitted for a key the
   * provider can't run without, whose absence `configured` reports.
   */
  readonly adds?: string
}

/** A provider's vocabulary (`Provider.vocabulary`). */
export interface ProviderVocabulary {
  /** Every status code the provider writes to `bills.status`. */
  readonly statuses: Readonly<Record<number, VocabularyStatus>>
  /** Bill types, by the value the provider writes to `bills.bill_type` (compared without regard to case). */
  readonly billTypes: Readonly<Record<string, VocabularyTerm>>
  /**
   * Calendar event types, by the `type_id` of the provider's calendar entries.
   * Each names its kind, which central sends with every entry. An entry
   * without an event id is identified partly by its kind (except LegiScan's,
   * see `Provider.legacyCalendarIdentity`), so changing an event type's kind
   * re-identifies its entries, and instances see them cancelled and recreated
   * once.
   */
  readonly eventTypes: Readonly<Record<number, VocabularyEventType>>
  /** The name of the legislature's own calendar, when the provider reads one. */
  readonly calendarName?: string
  /**
   * Fields only this provider publishes, by the key its measures use in
   * `CentralMeasure.extras`. The bill page shows them, in this order, under the
   * provider's display name. Display only: a field that needs sorting,
   * filtering, notifications, or AI, or that a second provider publishes,
   * becomes a shared column instead.
   */
  readonly extras?: Readonly<Record<string, VocabularyExtra>>
  /**
   * What the provider's relationship labels (the `type` of each `sasts` entry)
   * mean. Omitted when the provider publishes no relationships, or none worth
   * more than a link.
   */
  readonly relationships?: VocabularyRelationships
  /**
   * The states where instances suggest companions from matching titles (#521),
   * and the bill types that can be suggested. Omitted when the provider opts in
   * no state. Opt in only a state whose provider names no identical companions
   * (never one in `relationships.identicalStates`) and whose titles are long
   * enough to tell bills apart. Central serves each bill's title key from it on
   * every read, so a change reaches an instance's pages at once, and its stored
   * keys on each bill's next delivery (or a metadata refresh).
   */
  readonly titleCompanions?: VocabularyTitleCompanions
}

/** Title-matched companion suggestions (`ProviderVocabulary.titleCompanions`). */
export interface VocabularyTitleCompanions {
  /** The states opted in, by two-letter abbreviation. */
  readonly states: readonly string[]
  /** The bill types that can be suggested, by the value the provider writes to `bills.bill_type`. Never a resolution. */
  readonly billTypes: readonly string[]
}

/**
 * Which of the three kinds (`identical`, `package`, `related`) each of a
 * provider's relationship labels is. Central stores the raw relationships and
 * attaches the kind when it serves a bill's related bills, so changing a
 * mapping takes effect on the next read, with nothing to re-ingest. Identical
 * companions are the ones instances can group, so map a label `identical` only
 * where it names the same bill filed twice.
 *
 * Labels are matched by name, never by the numeric type id: ids collide across
 * providers (LegiScan's 1 is "Same As", Maryland's is "Cross-filed"). The match
 * ignores case, spacing, and hyphens, so a label is written as the provider
 * publishes it. Any label not listed is `related`.
 */
export interface VocabularyRelationships {
  /** The provider's labels, in every state it serves. */
  readonly default: Readonly<Record<string, RelationshipKind>>
  /**
   * Overrides for one state, by its two-letter abbreviation, where a label
   * means something else there. LegiScan labels Michigan's tie-barred packages
   * of different bills "Same As". A state's entry wins over `default` for the
   * labels it lists, and the rest fall through to `default`.
   */
  readonly states?: Readonly<Record<string, Readonly<Record<string, RelationshipKind>>>>
  /**
   * The states whose feeds carry a label this vocabulary maps to `identical`,
   * as central's stored relationships show. Read only to keep title-matched
   * companion suggestions (`ProviderVocabulary.titleCompanions`) off there,
   * since two sources of grouping would compete. The vocabulary test fails if
   * one is opted in. List a state here when its feed starts naming companions.
   */
  readonly identicalStates?: readonly string[]
}

/**
 * One status. Changing a status's stage or rank changes how bills already in
 * instances sort and filter, so it ships with a one-time metadata resend for
 * the provider's states (see docs/internal/sync-pipeline.md).
 */
export interface VocabularyStatus {
  /** What members see, and what the bill API sends as the bill's status. Unique within the provider. */
  readonly label: string
  /** The common stage, or null for a status outside the legislative path (a notice, say). */
  readonly stage: StatusStage | null
  /**
   * The sort key: the stage's position (`stagePosition`, from 1) times 100,
   * plus the provider's own order within the stage (1 to 99). 0 when `stage`
   * is null. Unique within the provider.
   */
  readonly rank: number
  /**
   * Whether the measure is done changing: nothing more the provider publishes
   * will move it. Stays in central, where it stops the details refresh.
   */
  readonly terminal: boolean
  /** The label for the change log, when it says something else (LegiScan's "Failed/Dead"). */
  readonly changeLabel?: string
}

/** A bill type or calendar event type. */
export interface VocabularyTerm {
  readonly label: string
}

/** A calendar event type: a term, and the kind of entry it is. */
export interface VocabularyEventType extends VocabularyTerm {
  readonly kind: CalendarKind
}

/** One extra field (`ProviderVocabulary.extras`). */
export interface VocabularyExtra {
  /** What the bill page calls it. Unique within the provider. */
  readonly label: string
  /**
   * Where the value comes from, shown on hover ("The latest summary written by
   * the Congressional Research Service"). Never what it means in the
   * legislative process: FloorVote doesn't explain procedure.
   */
  readonly explainer?: string
  /** How the bill page shows its value. */
  readonly display: ExtraDisplay
  /** Where the bill page shows it. `panel` (the "Additional information" fold-out) when missing. */
  readonly placement?: ExtraPlacement
}

/**
 * Every field a provider's feed returns, and what the provider does with it,
 * by path. A path is dotted from the response's root, and `[]` steps into an
 * array's items (`Sponsors[].Name`). Each field is:
 * - `'mapped'`: read into central's shapes;
 * - `{ extra: key }`: shown as that extra from the vocabulary;
 * - `{ ignored: reason }`: deliberately dropped, and why. An ignored object or
 *   array covers everything inside it.
 *
 * Reviewers read it to see that nothing in the feed is dropped silently, and
 * the provider's mapping test checks its recorded fixtures against it, so a
 * field the feed starts sending fails the test until someone decides what to
 * do with it. A provider with several responses (a listing and a per-measure
 * details response, say) keeps one inventory for each.
 */
export type FieldInventory = Readonly<Record<string, FieldUse>>

/** What a provider does with one feed field (`FieldInventory`). */
export type FieldUse = 'mapped' | { readonly extra: string } | { readonly ignored: string }

export type { StatusStage, ExtraDisplay, ExtraPlacement, CalendarKind, RelationshipKind }

/** One session's vote dataset, as `listVoteDatasets` lists it. */
export interface VoteDataset {
  sessionId: number
  /** Changes whenever the dataset's contents do. */
  hash: string
  /** The provider's handle for fetching it, such as an access key. Opaque to core. */
  key: string
  /**
   * The day the dataset was built, `YYYY-MM-DD`, when the provider says. Core
   * takes a bill's subjects from the dataset only when it was built after the
   * bill's last full ingest, so an older dataset never undoes a newer read.
   */
  date?: string
}

/** A key of central's env a provider may declare in `envKeys`. */
export type ProviderEnvKey = Extract<keyof Env, string>

/** What core hands a provider on every call. */
export interface ProviderContext<K extends ProviderEnvKey = ProviderEnvKey> {
  /** The env keys the provider declared in `envKeys`, frozen. Nothing else. */
  env: Readonly<Pick<Env, K>>
  /**
   * Record one outbound API call in `api_call_log`. Name it
   * `<provider id>:<operation>`: the dashboard shows only rows with no colon in
   * the name (LegiScan's), so a provider's calls are logged but never shown
   * there or counted against the LegiScan monthly budget. Call it once per request actually sent (pass it as
   * `rateLimitedFetch`'s `onRequest`), not once per intent.
   */
  logCall(callType: string, params: Record<string, unknown>): void
  /** Today's date (YYYY-MM-DD, UTC), by core's clock. */
  today: string
  /**
   * Central ids for the provider's own keys of one kind (such as 'bill',
   * 'session', 'person', or 'doc'), minted from central's id table on first
   * sight and the same ever after. For a provider whose native ids aren't
   * integers, or could collide with another provider's.
   */
  ids(kind: string, nativeKeys: readonly string[]): Promise<Map<string, number>>
  /**
   * What the provider keeps between runs: small text entries under keys it
   * names, for what it fetched once and shouldn't fetch again (a feed that
   * answers one request per record, and allows few requests, is the case it
   * exists for). Durable, and the provider's own: no provider reads
   * another's. Nothing expires, so a provider drops what it no longer needs.
   * An entry is text, so the provider serializes what it keeps.
   */
  cache: {
    /** Every entry whose key starts with `prefix` (the empty prefix lists them all), by key. */
    list(prefix: string): Promise<Map<string, string>>
    /** Add these entries, replacing any with the same key. */
    put(entries: Readonly<Record<string, string>>): Promise<void>
    /** Remove these keys. A key that isn't there is ignored. */
    drop(keys: readonly string[]): Promise<void>
  }
  /**
   * The central ids already minted for these keys, without minting any: a key
   * central has never seen is left out. For linking to a record the provider
   * isn't sure exists, such as the earlier session's copy of a carried-over
   * bill.
   */
  knownIds(kind: string, nativeKeys: readonly string[]): Promise<Map<string, number>>
  /**
   * Whether core has stored a record of this provider's for the session whose
   * native key matches `glob` (SQLite GLOB). For a provider that must tell a
   * feed that has nothing yet from one that lost what it had.
   */
  hasStored(sessionId: number, glob: string): Promise<boolean>
  /**
   * The people core has stored for this provider, by central id ascending, for
   * resolving the names its records use. People a cutover carried over from
   * another provider come after the rest, so where two share a name, the
   * last one listed is the person instances already know.
   */
  people(): Promise<{ peopleId: number; name: string; role: string | null }[]>
  /**
   * Email the operators an ops alert (the `ALERT_EMAILS` recipients), for
   * something a person has to look at that would otherwise go unnoticed,
   * such as a record the provider has set aside because it can't read it.
   * Core sends it, with the provider's id in the subject, and it never
   * throws. With no recipients set it only logs. A throw doesn't always
   * alert on its own (a failed body-events month is only logged), so call
   * this for anything a person must see. The provider keeps whatever
   * stops it alerting twice for one thing (`cache`).
   */
  alert(message: { subject: string; text: string }): Promise<void>
}

/** A session as central stores it, handed to the list methods. */
export interface SessionRef {
  sessionId: number
  state: string
  /** The session's tag, from `SyncSession.session_tag` ('' when the provider gave none). */
  sessionTag: string
  yearStart: number
  yearEnd: number
}

/** A session handed to `snapshot`. */
export interface SnapshotSession extends SessionRef {
  /**
   * The ETag the provider returned with the last snapshot central finished a
   * pass on, for a conditional request. Null on the first pass, after the
   * state is claimed, and on a forced run, when the provider reads in full.
   */
  etag: string | null
}

/** A measure as central knows it, handed to `fetchMeasure`. */
export interface MeasureRef {
  billId: number
  /** The measure's session, when central already has a row for the measure. */
  sessionId: number | null
  /** The provider's own key for the measure, from the record core stored for a snapshot provider. */
  nativeKey?: string
  /** A snapshot provider's stored record for the measure, and its hash. */
  record?: { raw: unknown; hash: string }
  /** The measure's session row, when central has one. */
  session?: StoredSession
  /**
   * The text documents central already stores for the measure, from an earlier
   * ingest, as a snapshot provider's `fetchMeasure` sees them. A provider that
   * has to look up each text's link can reuse a stored one (a text's link
   * doesn't change for its `doc_id`) and look up only the rest. A text whose
   * download failed is listed too, so its link is reused and core retries the
   * download as before.
   */
  texts?: { docId: number; stateLink: string | null }[]
}

/** `fetchMeasure`'s result for a provider that also fetched a per-measure details response. */
export interface MeasureWithDetails {
  measure: CentralMeasure
  /**
   * The details response, whole (null when the provider found none). Core
   * stores it beside the measure's listed record, so a field the mapping
   * ignores today can be added later without fetching again, and records
   * when it was fetched, for `detailsRefresh`.
   */
  details: unknown
}

/** A session as central stores it, with what `selectSessions` and `listPeople` read. */
export interface StoredSession extends SessionRef {
  sessionName: string
  /** 1 when the session is no longer current. */
  prior: number
}

/**
 * One record a snapshot provider lists: the measure's central id, the
 * provider's own key for it, the record as listed, and a hash that moves
 * whenever the record does.
 */
export interface ProviderRecord {
  billId: number
  nativeKey: string
  raw: unknown
  hash: string
}

/** What `snapshot` returns. */
export interface ProviderSnapshot {
  records: ProviderRecord[]
  /** Legislators the listing names, for core to upsert into `people`. */
  people?: ProviderPerson[]
  /**
   * The ETag of what the provider read, opaque to core. Core stores it once
   * the pass completes and hands it back as `SnapshotSession.etag`. A
   * provider reading several files can pack their ETags into one string.
   */
  etag?: string | null
  /**
   * The feed answered `SnapshotSession.etag` with 304 Not Modified, and
   * `records` is empty. Core runs the pass on the records it stored from the
   * last full read, so matching and retries go on without the download, and
   * keeps the stored ETag.
   */
  unchanged?: boolean
  /**
   * `records` are only the records that changed since `SnapshotSession.etag`
   * (a partial snapshot). Core runs the pass on its stored records with
   * these replacing the ones they name, by bill id, and never removes a
   * record one leaves out. Answering a null ETag (a read in full) with a
   * partial snapshot is an error, and the pass fails closed.
   */
  partial?: boolean
}

/**
 * A legislator as a provider lists them, for core to upsert into `people`
 * under the provider's id. A field left undefined is left alone on an existing
 * row, and null clears it.
 */
export interface ProviderPerson {
  people_id: number
  name: string
  state_id?: number
  role?: string
  role_id?: number
  first_name?: string | null
  middle_name?: string | null
  last_name?: string | null
  /** The member's Bioguide id, for Congress. A cutover matches people on it when both providers have one. */
  bioguide_id?: string | null
  bio?: MeasurePerson['bio']
}

/** What `importMeasures` returns. */
export interface ProviderImport {
  /** Numbers that aren't any of the provider's measure numbers, as given. */
  invalid: string[]
  /** Numbers the provider looked for and didn't find. */
  notFound: string[]
  /**
   * What it found, by session, with the numbers found there. A session may
   * have no records, and core creates it anyway.
   */
  sessions: { state: string; session: SyncSession; records: ProviderRecord[]; numbers: string[] }[]
}

/** A document's bytes, from the provider's own copy (`Provider.fetchDocument`). */
export interface ProviderDocument {
  bytes: ArrayBuffer
  /** Media type, when the provider records one. */
  mime?: string
  /** Size in bytes, as the provider declares it. */
  size?: number
}

/** One session, as `listSessions` returns it. The flags are 1 for yes. */
export interface SyncSession {
  session_id: number
  session_name: string
  year_start: number
  year_end: number
  /** The provider's numeric id for the state, when it has one. */
  state_id?: number
  /** A short label for the session, when the provider has one. */
  session_tag?: string
  prefile?: number
  sine_die?: number  // 1 = adjourned
  prior?: number     // 1 = not the current session for this state
  special?: number
  /**
   * The session's number among the state's special sessions for its year
   * ("Second Special Session" is 2), 0 for a regular session. Central orders
   * a state's sessions by year_start, newest first, then by this, highest first.
   */
  sequence?: number
}

/** One measure in a session's list, as `listMeasures` returns it. */
export interface SyncEntry {
  bill_id: number
  number: string
  change_hash: string
  title: string
  description: string
  status?: number
  status_date?: string
  last_action?: string
  last_action_date?: string
  url?: string
  /**
   * The provider's own page for the bill. LegiScan masterlists don't carry it
   * (getBill fills it later); LIMS sets it so monitor stubs link out too.
   */
  state_link?: string
  /** Bill type label, when the provider's list carries one (LIMS: "Emergency Bill", "Permanent Bill", ...). */
  bill_type?: string
}

/** One measure's change hash, as `listChangeHashes` returns it. */
export type SyncHashEntry = Pick<SyncEntry, 'bill_id' | 'number' | 'change_hash'>

interface MeasureText {
  doc_id: number
  date: string
  type: string
  type_id: number
  mime: string
  mime_id: number
  url: string
  state_link: string
  text_size: number
  /**
   * Never empty for a text a bill can be read from. An instance runs AI only
   * for a bill whose texts arrive with a hash, and uses it to skip a text the
   * model already read, so a provider that sends none gets no AI on any of its
   * bills. A feed that publishes a checksum sends it. One that doesn't sends any
   * stable token naming the document, such as a hash of its `doc_id`, which
   * changes only when a different text becomes the newest. A provider that
   * implements `fetchDocument` sends the MD5 of the document's bytes, which core
   * checks the provider's copy against.
   */
  text_hash: string
  alt_bill_text: number
  alt_mime: string
  alt_mime_id: number
  alt_state_link: string
  alt_text_size: number
  alt_text_hash: string
}

/**
 * A legislator, in LegiScan's getPerson shape. Each sponsor carries one, and a
 * vote dataset holds one per `people/*.json` file. Core persists these into
 * `people` (lib/people.ts) so names resolve without a separate bulk seed.
 */
export interface MeasurePerson {
  people_id: number
  name: string
  party: string
  role: string
  role_id: number
  district: string
  person_hash?: string
  party_id?: string
  state_id?: number
  first_name?: string
  middle_name?: string
  last_name?: string
  suffix?: string
  nickname?: string
  ftm_eid?: number
  votesmart_id?: number
  opensecrets_id?: string
  knowwho_pid?: number
  ballotpedia?: string
  /** The member's Bioguide id. Absent leaves a stored one alone on ingest, and null clears it. */
  bioguide_id?: string | null
  bio?: {
    social?: {
      biography?: string
    }
  }
}

interface MeasureSponsor extends MeasurePerson {
  sponsor_type_id: number  // 1=Primary, 2=Co-Sponsor, 3=Joint Sponsor
  sponsor_order: number
}

interface MeasureHistoryEntry {
  date: string
  action: string
  chamber: string
  chamber_id: number
  importance: number  // 1=major, 2=minor
  /**
   * A recording of the meeting the action happened at, when the provider
   * publishes one (LIMS: hearing, mark-up, and floor-reading videos). Core
   * keeps only an http(s) URL.
   */
  video_url?: string
}

interface MeasureSast {
  type_id: number
  type: string            // "Same As", "Carry Over", etc.
  sast_bill_number: string
  sast_bill_id: number
}

interface MeasureVote {
  roll_call_id: number
  date: string
  desc: string
  yea: number
  nay: number
  nv: number
  absent: number
  total: number
  passed: number
  chamber: string
  chamber_id: number
  url: string
  state_link: string
  /**
   * Per-member votes. getBill never returns these (LegiScan needs a getRollCall
   * per vote); providers that include them inline, such as DC LIMS, set this and
   * the ingestor writes roll_call_votes. vote_id follows LegiScan: 1 Yea, 2 Nay,
   * 3 NV, 4 Absent. Virginia's Abstain, which LegiScan has no id for, is 5.
   */
  member_votes?: { people_id: number | null; vote_id: number; vote_text: string }[]
}

/**
 * One calendar entry on a measure: a hearing, mark-up, meeting, or deadline.
 * Its kind comes from the vocabulary's event type for `type_id`. Core keeps
 * each entry under a stable identity (lib/billCalendar.ts), so list every
 * entry the provider publishes, past ones too, never numbered by position.
 */
export interface MeasureCalendarEntry {
  type_id: number
  type: string
  date: string
  time: string
  location: string
  description: string
  event_hash: string
  /**
   * The entry's identity, when it has one that never changes: the feed's own
   * id for the event, or a key that names one event of the measure for good
   * (LIMS's deadlines use their kind of deadline). Never a position, a
   * counter, or anything that changes when the event moves or is retitled.
   * Without it, the identity is the kind, date, and description.
   */
  event_id?: string
  /**
   * Positive evidence that the event was cancelled: a notice tied to it, or a
   * removed flag in the feed. Core cancels the entry with the same identity at
   * once. An entry that is just missing is cancelled only after two pulls.
   */
  cancelled?: boolean
}

/**
 * One event on a legislature's own calendar (`Provider.listBodyEvents`): a
 * hearing, roundtable, mark-up, or meeting, with or without bills on its
 * agenda. Core links the agenda's bills, and a bill's calendar entry on the
 * same day is then shown once, as this event.
 */
export interface BodyEvent {
  /** The provider's own id for the event, which it publishes and keeps. The event's identity. */
  event_id: string
  /** What the event is. Every one of the provider's events of one type should share a kind. */
  kind: CalendarKind
  /** The provider's own name for the event's type ("Performance Oversight Hearing"). */
  type: string
  /** YYYY-MM-DD, in `timezone`. */
  date: string
  /** HH:MM, in `timezone`, or null when the feed gives no time. */
  time: string | null
  /** The IANA zone the date and time are in. */
  timezone: string
  /**
   * The committee holding it, or null for a meeting of the whole body. Its id,
   * name, and chamber are the ones the provider gives the committee in its
   * referrals (for a minted id, `ctx.ids('committee', ...)` under the same
   * key), so both point at one committees row.
   */
  committee: { committee_id: number; name: string; chamber: string } | null
  /** The committees it is held jointly with, as the feed words it. */
  joint_with: string | null
  location: string | null
  /** A short name for the event, such as "Health roundtable". Keep it stable. */
  title: string
  /** The agenda, in order. `bill_number` is the measure number as the provider's bills carry it. */
  agenda: { topic: string; bill_number: string | null }[]
  /** The event's own page, http(s). */
  url: string | null
  /** Changes whenever anything shown changes, which is what instances bump an event's ICS sequence on. */
  event_hash: string
  /** Positive evidence that the event was cancelled: a cancelled status on the event itself. */
  cancelled?: boolean
}

interface MeasureAmendment {
  amendment_id: number
  adopted: number
  chamber: string
  date: string
  title: string
  description: string
  mime: string
  url: string
  state_link: string
  amendment_size: number
  amendment_hash: string
}

interface MeasureSupplement {
  supplement_id: number
  date: string
  type_id: number
  type: string
  title: string
  description: string
  mime: string
  url: string
  state_link: string
  supplement_size: number
  supplement_hash: string
}

interface MeasureSubject {
  subject_id: number
  subject_name: string
}

/** One measure's full record, as `fetchMeasure` returns it: the shape the ingest writes. */
export interface CentralMeasure {
  bill_id: number
  bill_number: string
  title: string
  description: string
  state: string
  state_id: number
  change_hash: string
  status: number
  status_date: string
  bill_type: string
  bill_type_id: string
  body: string
  body_id: number
  current_body: string
  current_body_id: number
  url: string
  state_link: string
  pending_committee_id: number
  session_id: number
  session: { session_id: number; session_name: string; year_start: number; year_end: number }
  committee: { committee_id: number; chamber: string; chamber_id: number; name: string } | null | []
  referrals: { date: string; committee_id: number; chamber: string; chamber_id: number; name: string }[]
  progress: { date: string; event: number }[]
  sponsors: MeasureSponsor[]
  /**
   * People the measure names besides its sponsors, such as the members who
   * voted on it (`votes`' `member_votes`), so a vote shows under a name and
   * not a number. Core adds each one it has no `people` row for and leaves an
   * existing row alone, so a sponsor's fuller record from another measure is
   * never cut down to what a roll call says.
   */
  people?: MeasurePerson[]
  history: MeasureHistoryEntry[]
  sasts: MeasureSast[]
  subjects: MeasureSubject[]
  votes: MeasureVote[]
  texts: MeasureText[]
  /**
   * Every calendar entry the provider lists for the measure. An empty list is
   * a calendar with nothing on it, which counts toward cancelling entries that
   * are missing. Leave it out only when the provider has no calendar to say
   * anything about (a bad answer, say), which core reads as no evidence.
   */
  calendar?: MeasureCalendarEntry[]
  amendments: MeasureAmendment[]
  supplements: MeasureSupplement[]
  /**
   * Values of the provider's extras (`ProviderVocabulary.extras`), by key.
   * Core replaces the bill's stored extras with these on every ingest, so a
   * key left out (or null or empty) clears that extra. A `date` is
   * YYYY-MM-DD and a `link` an http(s) URL. Core drops a value that isn't, or
   * whose key the vocabulary doesn't declare.
   */
  extras?: Readonly<Record<string, string | null>>
  /**
   * The form of the history, for a provider that builds it more than one way
   * (LIS: 'lis-events' when merged from the event API, unset from the files
   * alone). Unset is the plain form. Core stores it with the history, and on
   * the ingest where it changes, the lines may be reworded or filled in rather
   * than new, so core doesn't count lines: it reports the newest line as an
   * action added exactly when it is dated later than the stored history's
   * newest. Every other ingest, and every other change, is reported as usual.
   */
  historyForm?: string
}

/** Where a bill stood on a calendar day, from its stored record (`Provider.asOfRecord`). */
export interface RecordAsOf {
  /** Whether the bill was introduced after the day. */
  introducedAfter: boolean
  /** The status code the bill held on the day and when it took it, or null when the record can't say. */
  status: { status: number; statusDate: string } | null
  /**
   * The newest action on or before the day. Null when none is, and absent
   * when the record can't say what it was.
   */
  lastAction?: { date: string; text: string } | null
}
