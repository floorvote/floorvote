import { sqliteTable, text, integer, primaryKey, index, uniqueIndex } from 'drizzle-orm/sqlite-core'
import { sql } from 'drizzle-orm'

export const sessions = sqliteTable('sessions', {
  sessionId:    integer('session_id').primaryKey(),
  state:        text('state').notNull(),
  stateId:      integer('state_id').notNull(),
  yearStart:    integer('year_start').notNull(),
  yearEnd:      integer('year_end').notNull(),
  prefile:      integer('prefile').notNull().default(0),
  sineDie:      integer('sine_die').notNull().default(0),
  prior:        integer('prior').notNull().default(0),
  special:      integer('special').notNull().default(0),
  /** The session's number among its state's specials for its year, 0 for a regular session (lib/sessionOrder.ts). */
  sequence:     integer('sequence').notNull().default(0),
  sessionTag:   text('session_tag').notNull().default(''),
  sessionTitle: text('session_title').notNull(),
  sessionName:  text('session_name').notNull(),
  lastSyncedAt: text('last_synced_at'),
  syncEnabled:     integer('sync_enabled', { mode: 'boolean' }).notNull().default(true),
  fullSyncHoursEt: text('full_sync_hours_et'),
  rawSyncHoursEt:  text('raw_sync_hours_et'),
  /** The id of the provider that wrote the row (src/providers): 'legiscan' unless another provider did. */
  provider:        text('provider').notNull().default('legiscan'),
  /** The SESSION in /STATE/SESSION/BILL, unique within the state. Null until lib/sessionSlugs.ts assigns it. */
  slug:            text('slug'),
  // Weekly per-member vote load from the provider's vote datasets (cron/vote-datasets.ts).
  votesDatasetHash: text('votes_dataset_hash'),
  votesCheckedAt:   text('votes_checked_at'),
  // Weekly subject refresh from the same datasets, for every synced session (0054).
  subjectsDatasetHash: text('subjects_dataset_hash'),
  subjectsCheckedAt:   text('subjects_checked_at'),
  /** A snapshot provider's ETag for the session's file, as of its last completed pass (cron/sync-snapshots.ts). */
  snapshotEtag:     text('snapshot_etag'),
})

export const people = sqliteTable('people', {
  peopleId:      integer('people_id').primaryKey(),
  personHash:    text('person_hash'),
  stateId:       integer('state_id'),
  partyId:       text('party_id'),
  party:         text('party'),
  roleId:        integer('role_id'),
  role:          text('role'),
  name:          text('name').notNull(),
  firstName:     text('first_name'),
  middleName:    text('middle_name'),
  lastName:      text('last_name'),
  suffix:        text('suffix'),
  nickname:      text('nickname'),
  district:      text('district'),
  ftmEid:        integer('ftm_eid'),
  votesmartId:   integer('votesmart_id'),
  opensecretsId: text('opensecrets_id'),
  knowwhoPid:    integer('knowwho_pid'),
  ballotpedia:   text('ballotpedia'),
  bioguideId:    text('bioguide_id'),
  bioJson:       text('bio_json'),
  /** The id of the provider that wrote the row (src/providers): 'legiscan' unless another provider did. */
  provider:      text('provider').notNull().default('legiscan'),
})

export const bills = sqliteTable('bills', {
  billId:            integer('bill_id').primaryKey(),
  changeHash:        text('change_hash').notNull(),
  sessionId:         integer('session_id').notNull(),
  state:             text('state').notNull(),
  stateId:           integer('state_id').notNull(),
  billNumber:        text('bill_number').notNull(),
  billType:          text('bill_type').notNull().default('B'),
  billTypeId:        text('bill_type_id').notNull().default('1'),
  body:              text('body').notNull().default(''),
  bodyId:            integer('body_id').notNull().default(0),
  currentBody:       text('current_body').notNull().default(''),
  currentBodyId:     integer('current_body_id').notNull().default(0),
  title:             text('title').notNull(),
  description:       text('description'),
  status:            integer('status').notNull().default(1),
  statusDate:        text('status_date'),
  completed:         integer('completed').notNull().default(0),
  pendingCommitteeId: integer('pending_committee_id'),
  url:               text('url'),
  stateLink:         text('state_link'),
  progressJson:      text('progress_json'),
  lastAction:        text('last_action'),
  lastActionDate:    text('last_action_date'),
  createdAt:       text('created_at').notNull().default(sql`(datetime('now'))`),
  updatedAt:       text('updated_at').notNull().default(sql`(datetime('now'))`),
  textsFetchedAt:  text('texts_fetched_at'),
  /** When a tenant last asked for the bill to be fetched without tracking it (0040). A lock on asking again, never read as a fetch. */
  textsRequestedAt: text('texts_requested_at'),
  /** The change_hash the bill's detail was last fetched at, by an ingest (0041). Differs from changeHash while the detail is stale. */
  detailHash:      text('detail_hash'),
  /** The form of the stored history, as its provider named it (CentralMeasure.historyForm, 0058); null for the plain form. Written with the history. */
  historyForm:     text('history_form'),
  /** The change_hash a page view last queued a detail refresh for, and when (0041, lib/stubRefresh.ts). A lock, never read as a fetch. */
  detailRequestedHash: text('detail_requested_hash'),
  detailRequestedAt:   text('detail_requested_at'),
  /** The id of the provider that wrote the row (src/providers): 'legiscan' unless another provider did. */
  provider:        text('provider').notNull().default('legiscan'),
  /**
   * The provider whose data a bill a cutover moved still holds, until its new
   * provider's first ingest, which is quiet and carries its calendar over
   * (0036, lib/cutover.ts). Null otherwise.
   */
  carriedFrom:     text('carried_from'),
  /**
   * How many of those ingests came with no calendar, so the carry-over waited
   * (0036). Null for none. Nullable with no default, so multi-row inserts
   * don't bind one more parameter per row.
   */
  carriedWaits:    integer('carried_waits'),
  /**
   * How many times the ingestor ran the bill's first full ingest under a
   * provider's ingestAll without one landing (0048, 0049, queue/processor.ts).
   * A pass sets it one past the limit when it gives the bill up (cron/sync.ts).
   * Null for none, and with no default, as above.
   */
  firstIngestTries: integer('first_ingest_tries'),
  /**
   * When a pass last queued that first full ingest, cleared when the message
   * runs (0049). Null when none waits.
   */
  firstIngestQueuedAt: text('first_ingest_queued_at'),
}, (t) => [
  index('idx_bills_session').on(t.sessionId),
  index('idx_bills_state').on(t.state),
  index('idx_bills_detail_requested_at').on(t.detailRequestedAt).where(sql`detail_requested_at IS NOT NULL`),
  index('idx_bills_first_ingest_queued').on(t.provider, t.firstIngestQueuedAt).where(sql`first_ingest_queued_at IS NOT NULL`),
])

export const committees = sqliteTable('committees', {
  committeeId: integer('committee_id').primaryKey(),
  state:       text('state').notNull(),
  sessionId:   integer('session_id').notNull(),
  chamber:     text('chamber').notNull().default(''),
  chamberId:   integer('chamber_id').notNull().default(0),
  name:        text('name').notNull(),
  /** The id of the provider that wrote the row (0035). Ids come from the provider: LegiScan's own, or minted from provider_ids. */
  provider:    text('provider').notNull().default('legiscan'),
})

export const billReferrals = sqliteTable('bill_referrals', {
  id:          text('id').primaryKey(),
  billId:      integer('bill_id').notNull(),
  date:        text('date').notNull(),
  committeeId: integer('committee_id'),
  chamber:     text('chamber'),
  chamberId:   integer('chamber_id'),
  name:        text('name'),
}, (t) => [index('idx_bill_referrals_bill').on(t.billId)])

export const billHistory = sqliteTable('bill_history', {
  id:        text('id').primaryKey(),
  billId:    integer('bill_id').notNull(),
  date:      text('date').notNull(),
  action:    text('action').notNull(),
  chamber:   text('chamber'),
  chamberId: integer('chamber_id'),
  importance: integer('importance').notNull().default(1),
  seq:       integer('seq').notNull(),
  // A recording of the meeting, when the provider publishes one (0033).
  videoUrl:  text('video_url'),
}, (t) => [index('idx_bill_history_bill').on(t.billId)])

export const billSponsors = sqliteTable('bill_sponsors', {
  id:              text('id').primaryKey(),
  billId:          integer('bill_id').notNull(),
  peopleId:        integer('people_id'),
  sponsorTypeId:   integer('sponsor_type_id').notNull().default(1),
  sponsorOrder:    integer('sponsor_order').notNull().default(0),
  committeeSponsor: integer('committee_sponsor').notNull().default(0),
  committeeId:     integer('committee_id'),
}, (t) => [index('idx_bill_sponsors_bill').on(t.billId)])

export const billSasts = sqliteTable('bill_sasts', {
  id:             text('id').primaryKey(),
  billId:         integer('bill_id').notNull(),
  typeId:         integer('type_id').notNull(),
  type:           text('type').notNull(),
  sastBillNumber: text('sast_bill_number').notNull(),
  sastBillId:     integer('sast_bill_id').notNull(),
}, (t) => [index('idx_bill_sasts_bill').on(t.billId), index('idx_bill_sasts_sast_bill_id').on(t.sastBillId)])

export const billSubjects = sqliteTable('bill_subjects', {
  id:          text('id').primaryKey(),
  billId:      integer('bill_id').notNull(),
  subjectId:   integer('subject_id').notNull(),
  subjectName: text('subject_name').notNull(),
}, (t) => [index('idx_bill_subjects_bill').on(t.billId)])

/**
 * Values of a bill's provider extras (0032). The provider's vocabulary holds
 * each key's label and display type. The ingest replaces a bill's rows each time.
 */
export const billExtras = sqliteTable('bill_extras', {
  billId:   integer('bill_id').notNull(),
  provider: text('provider').notNull(),
  key:      text('key').notNull(),
  value:    text('value').notNull(),
}, (t) => [primaryKey({ columns: [t.billId, t.provider, t.key] })])

export const billTexts = sqliteTable('bill_texts', {
  docId:        integer('doc_id').primaryKey(),
  billId:       integer('bill_id').notNull(),
  date:         text('date').notNull(),
  type:         text('type').notNull(),
  typeId:       integer('type_id').notNull().default(1),
  mime:         text('mime').notNull().default('text/html'),
  mimeId:       integer('mime_id').notNull().default(1),
  url:          text('url'),
  stateLink:    text('state_link'),
  textSize:     integer('text_size'),
  textHash:     text('text_hash'),
  altBillText:  integer('alt_bill_text').notNull().default(0),
  altMime:      text('alt_mime'),
  altMimeId:    integer('alt_mime_id'),
  altStateLink: text('alt_state_link'),
  altTextSize:  integer('alt_text_size'),
  altTextHash:  text('alt_text_hash'),
  r2Key:        text('r2_key'),
  /**
   * Why the last download attempt failed, or null when it succeeded / has not
   * run. Without this a failed fetch is indistinguishable from one that never
   * happened, since both simply leave `r2_key` null.
   */
  fetchError:       text('fetch_error'),
  fetchAttemptedAt: text('fetch_attempted_at'),
}, (t) => [
  index('idx_bill_texts_bill').on(t.billId),
  index('idx_bill_texts_unattempted').on(t.billId).where(sql`r2_key IS NULL AND fetch_attempted_at IS NULL AND state_link IS NOT NULL`),
])

export const billSupplements = sqliteTable('bill_supplements', {
  supplementId:   integer('supplement_id').primaryKey(),
  billId:         integer('bill_id').notNull(),
  date:           text('date'),
  typeId:         integer('type_id'),
  type:           text('type'),
  title:          text('title'),
  description:    text('description'),
  mime:           text('mime'),
  mimeId:         integer('mime_id'),
  url:            text('url'),
  stateLink:      text('state_link'),
  supplementSize: integer('supplement_size'),
  supplementHash: text('supplement_hash'),
  r2Key:          text('r2_key'),
}, (t) => [index('idx_bill_supplements_bill').on(t.billId)])

export const billAmendments = sqliteTable('bill_amendments', {
  amendmentId:   integer('amendment_id').primaryKey(),
  billId:        integer('bill_id').notNull(),
  adopted:       integer('adopted').notNull().default(0),
  chamber:       text('chamber'),
  date:          text('date'),
  title:         text('title'),
  description:   text('description'),
  mime:          text('mime'),
  url:           text('url'),
  stateLink:     text('state_link'),
  amendmentSize: integer('amendment_size'),
  amendmentHash: text('amendment_hash'),
}, (t) => [index('idx_bill_amendments_bill').on(t.billId)])

export const billChangeLog = sqliteTable('bill_change_log', {
  id:         text('id').primaryKey(),
  billId:     integer('bill_id').notNull(),
  changeType: text('change_type').notNull(),
  oldValue:   text('old_value'),
  newValue:   text('new_value'),
  detail:     text('detail'),
  detectedAt: text('detected_at').notNull(),
}, (t) => [
  index('idx_bill_change_log_bill_date').on(t.billId, t.detectedAt),
  index('idx_bill_change_log_date').on(t.detectedAt),
])

// A bill's calendar entries, kept under a stable identity and never deleted
// (lib/billCalendar.ts, migration 0034).
export const billCalendar = sqliteTable('bill_calendar', {
  id:          text('id').primaryKey(),
  billId:      integer('bill_id').notNull(),
  typeId:      integer('type_id'),
  eventHash:   text('event_hash'),
  type:        text('type'),
  date:        text('date'),
  time:        text('time'),
  location:    text('location'),
  description: text('description'),
  eventId:     text('event_id'),
  // The identity instances know the entry by. Null on a row written before 0034.
  identityKey: text('identity_key'),
  missedPulls: integer('missed_pulls').notNull().default(0),
  missedHash:  text('missed_hash'),
  cancelledAt: text('cancelled_at'),
}, (t) => [
  index('idx_bill_calendar_bill').on(t.billId),
  index('idx_bill_calendar_date').on(t.date),
])

// A legislature's own calendar: hearings, roundtables, and meetings, with or
// without bills on the agenda, kept under the provider's event id and never
// deleted (lib/bodyEvents.ts, migration 0037).
export const bodyEvents = sqliteTable('body_events', {
  id:          integer('id').primaryKey({ autoIncrement: true }),
  provider:    text('provider').notNull(),
  eventId:     text('event_id').notNull(),
  state:       text('state').notNull(),
  kind:        text('kind').notNull(),
  type:        text('type'),
  date:        text('date').notNull(),
  time:        text('time'),
  timezone:    text('timezone'),
  committeeId: integer('committee_id'),
  committee:   text('committee'),
  jointWith:   text('joint_with'),
  location:    text('location'),
  title:       text('title').notNull(),
  agendaJson:  text('agenda_json').notNull().default('[]'),
  url:         text('url'),
  eventHash:   text('event_hash').notNull(),
  missedPulls: integer('missed_pulls').notNull().default(0),
  emptyPulls:  integer('empty_pulls').notNull().default(0),
  cancelledAt: text('cancelled_at'),
  createdAt:   text('created_at').notNull().default(sql`(datetime('now'))`),
  updatedAt:   text('updated_at').notNull().default(sql`(datetime('now'))`),
}, (t) => [
  uniqueIndex('idx_body_events_provider_event').on(t.provider, t.eventId),
  index('idx_body_events_state_date').on(t.state, t.date),
])

// The bills on a body event's agenda.
export const bodyEventBills = sqliteTable('body_event_bills', {
  bodyEventId: integer('body_event_id').notNull(),
  billId:      integer('bill_id').notNull(),
}, (t) => [
  primaryKey({ columns: [t.bodyEventId, t.billId] }),
  index('idx_body_event_bills_bill').on(t.billId),
])

export const rollCalls = sqliteTable('roll_calls', {
  rollCallId:  integer('roll_call_id').primaryKey(),
  billId:      integer('bill_id').notNull(),
  date:        text('date').notNull(),
  description: text('description'),
  yea:         integer('yea').notNull().default(0),
  nay:         integer('nay').notNull().default(0),
  nv:          integer('nv').notNull().default(0),
  absent:      integer('absent').notNull().default(0),
  total:       integer('total').notNull().default(0),
  passed:      integer('passed').notNull().default(0),
  chamber:     text('chamber'),
  chamberId:   integer('chamber_id'),
  url:         text('url'),
  stateLink:   text('state_link'),
}, (t) => [index('idx_roll_calls_bill').on(t.billId)])

export const rollCallVotes = sqliteTable('roll_call_votes', {
  id:          text('id').primaryKey(),
  rollCallId:  integer('roll_call_id').notNull(),
  peopleId:    integer('people_id'),
  voteId:      integer('vote_id'),
  voteText:    text('vote_text'),
}, (t) => [index('idx_roll_call_votes_rc').on(t.rollCallId)])

export const tenants = sqliteTable('tenants', {
  tenantId:      text('tenant_id').primaryKey(),
  name:          text('name').notNull(),
  apiUrl:        text('api_url'),
  coverageStartYear: integer('coverage_start_year'),
  stateCoverage: text('state_coverage').notNull(),
  active:        integer('active', { mode: 'boolean' }).notNull().default(true),
  registeredAt:  text('registered_at').notNull().default(sql`(datetime('now'))`),
  lastSeenAt:    text('last_seen_at'),
  // Cloudflare Queues id for this tenant's delivery queue, used for dynamic
  // HTTP fan-out when no static TENANT_QUEUE_<ID> producer binding exists.
  // Populated at registration via the Queues REST API. NULL = binding-only.
  queueId:       text('queue_id'),
  // Whether the tenant has replaced the generic default AI instructions.
  // Reported by the tenant at registration (see shared/aiDefaults.ts
  // isAiConfigDefault). Defaults to false so tenants that have not
  // re-registered since this shipped read as not-personalized.
  aiContextPersonalized: integer('ai_context_personalized', { mode: 'boolean' }).notNull().default(false),
})

export const keywordRegistry = sqliteTable('keyword_registry', {
  tenantId: text('tenant_id').notNull(),
  keyword:  text('keyword').notNull(),
}, (t) => [primaryKey({ columns: [t.tenantId, t.keyword] })])

// A new column must also go in insertLinkWhileOwner's positional INSERT…SELECT (lib/stateProviders.ts).
export const billTenants = sqliteTable('bill_tenants', {
  billId:     integer('bill_id').notNull(),
  tenantId:   text('tenant_id').notNull(),
  notifiedAt: text('notified_at'),
  matchType:  text('match_type'),
  /** When the instance last asked for the bill through POST /tenants/fetch-bills (0046, lib/fetchRequests.ts). */
  fetchRequestedAt: text('fetch_requested_at'),
}, (t) => [primaryKey({ columns: [t.billId, t.tenantId] })])

export const apiCallLog = sqliteTable('api_call_log', {
  id:        integer('id').primaryKey({ autoIncrement: true }),
  loggedAt:  text('logged_at').notNull().default(sql`(datetime('now'))`),
  callType:  text('call_type').notNull(),
  params:    text('params').notNull(),
}, (t) => [
  // Every reader filters on logged_at; call_type rides along so the counts never touch the table (0044).
  index('idx_api_call_log_logged_at').on(t.loggedAt, t.callType),
])

export const sessionSyncLog = sqliteTable('session_sync_log', {
  id:           integer('id').primaryKey({ autoIncrement: true }),
  syncedAt:     text('synced_at').notNull().default(sql`(datetime('now'))`),
  state:        text('state').notNull(),
  sessionId:    integer('session_id').notNull(),
  sessionName:  text('session_name').notNull(),
  billsChecked: integer('bills_checked').notNull().default(0),
  billsChanged: integer('bills_changed').notNull().default(0),
  billsQueued:  integer('bills_queued').notNull().default(0),
  /** 'failed' for a pass that threw, from any provider; 'ok' for every pass that finished (0045). */
  status:       text('status', { enum: ['ok', 'failed'] }).notNull().default('ok'),
  /** The message of the error that ended a failed pass, truncated; null for a pass that finished (0045). */
  error:        text('error'),
}, (t) => [
  index('idx_session_sync_log_session_synced').on(t.sessionId, t.syncedAt),
  index('idx_session_sync_log_state_synced').on(t.state, t.syncedAt),
  index('idx_session_sync_log_synced').on(t.syncedAt),
])

export const magicLinks = sqliteTable('magic_links', {
  id:         text('id').primaryKey(),
  email:      text('email').notNull(),
  tokenHash:  text('token_hash').notNull().unique(),
  expiresAt:  text('expires_at').notNull(),
  usedAt:     text('used_at'),
  createdAt:  text('created_at').notNull().default(sql`(datetime('now'))`),
}, (t) => [
  index('idx_magic_links_token').on(t.tokenHash),
])

// The table still has a `name` column from migration 0008 (NOT NULL DEFAULT ''). Nothing
// reads or writes it, and it is left out here until a later migration drops it.
export const adminSessions = sqliteTable('admin_sessions', {
  id:         text('id').primaryKey(),
  email:      text('email').notNull(),
  tokenHash:  text('token_hash').notNull().unique(),
  expiresAt:  text('expires_at').notNull(),
  createdAt:  text('created_at').notNull().default(sql`(datetime('now'))`),
}, (t) => [
  index('idx_admin_sessions_token').on(t.tokenHash),
])

export const superadminProfiles = sqliteTable('superadmin_profiles', {
  email:     text('email').primaryKey(),
  name:      text('name').notNull().default(''),
  title:     text('title').notNull().default(''),
  updatedAt: text('updated_at').notNull().default(sql`(datetime('now'))`),
})

export const settings = sqliteTable('settings', {
  key:       text('key').primaryKey(),
  value:     text('value').notNull(),
  updatedAt: text('updated_at').notNull().default(sql`(datetime('now'))`),
})

export const tenantStats = sqliteTable('tenant_stats', {
  tenantId:             text('tenant_id').notNull(),
  statDate:             text('stat_date').notNull(),
  totalMembers:         integer('total_members').notNull().default(0),
  activeMembers7d:      integer('active_members_7d').notNull().default(0),
  activeMembers30d:     integer('active_members_30d').notNull().default(0),
  votesCast:            integer('votes_cast').notNull().default(0),
  commentsWritten:      integer('comments_written').notNull().default(0),
  commentReactions:     integer('comment_reactions').notNull().default(0),
  positionsSet:         integer('positions_set').notNull().default(0),
  notesCreated:         integer('notes_created').notNull().default(0),
  customFieldValues:    integer('custom_field_values').notNull().default(0),
  billsWithEngagement:  integer('bills_with_engagement').notNull().default(0),
  rolesDefined:         integer('roles_defined').notNull().default(0),
  customFieldsDefined:  integer('custom_fields_defined').notNull().default(0),
  billsAiProcessed:     integer('bills_ai_processed').notNull().default(0),
  billsAiStalled:       integer('bills_ai_stalled').notNull().default(0),
  billsAiStalledOldestHours: integer('bills_ai_stalled_oldest_hours').notNull().default(0),
  pulledAt:             text('pulled_at').notNull().default(sql`(datetime('now'))`),
  probeLatencyMs:       integer('probe_latency_ms'),
  probeOk:              integer('probe_ok'),
  // JSON of the six user-attributable metrics recomputed with configured internal
  // domains excluded; null when no exclusion list is set (see migration 0014).
  excludedJson:         text('excluded_json'),
}, (t) => [
  primaryKey({ columns: [t.tenantId, t.statDate] }),
  index('idx_tenant_stats_date').on(t.statDate),
])

export const resendUsageDaily = sqliteTable('resend_usage_daily', {
  date:        text('date').primaryKey(),
  monthlyUsed: integer('monthly_used').notNull(),
  dailyUsed:   integer('daily_used').notNull(),
  updatedAt:   text('updated_at').notNull().default(sql`(datetime('now'))`),
})

/**
 * The raw record each snapshot provider's bill was last built from, and its hash;
 * see migrations/0025_source_provenance.sql (renamed by 0027).
 */
export const providerRecords = sqliteTable('provider_records', {
  billId:           integer('bill_id').primaryKey(),
  provider:         text('provider').notNull(),
  nativeKey:        text('native_key').notNull(),
  sessionId:        integer('session_id').notNull(),
  /** The record as the provider listed it. `rawHash` is its hash, which the snapshot sync compares. */
  rawJson:          text('raw_json').notNull(),
  rawHash:          text('raw_hash').notNull(),
  /** The per-bill details response the bill was last built from, when its provider has one (0028). */
  detailsJson:      text('details_json'),
  detailsFetchedAt: text('details_fetched_at'),
  updatedAt:        text('updated_at').notNull().default(sql`(datetime('now'))`),
})

/**
 * Which provider central reads each state from; see
 * migrations/0030_state_providers.sql and lib/stateProviders.ts. A
 * state with no row is LegiScan's.
 */
export const stateProviders = sqliteTable('state_providers', {
  state:            text('state').primaryKey(),
  provider:         text('provider').notNull(),
  status:           text('status').notNull().default('active'),
  /** The provider the state had before the row was last written. */
  previousProvider: text('previous_provider'),
  claimedAt:        text('claimed_at').notNull().default(sql`(datetime('now'))`),
})

/** Central ids that providers mint for their own keys (ProviderContext.ids); see migrations/0026_source_ids.sql (renamed by 0027) and lib/providerIds.ts. */
export const providerIds = sqliteTable('provider_ids', {
  id:        integer('id').primaryKey({ autoIncrement: true }),
  provider:  text('provider').notNull(),
  kind:      text('kind').notNull(),
  nativeKey: text('native_key').notNull(),
})

/**
 * What a provider keeps between runs (ProviderContext.cache): text entries under
 * keys it names. See migrations/0042_provider_cache.sql and lib/providerCache.ts.
 */
export const providerCache = sqliteTable('provider_cache', {
  provider:  text('provider').notNull(),
  key:       text('key').notNull(),
  value:     text('value').notNull(),
  updatedAt: text('updated_at').notNull().default(sql`(datetime('now'))`),
}, t => [primaryKey({ columns: [t.provider, t.key] })])

/**
 * Cutovers: a state moved from one provider to another with every matched bill
 * keeping its central row id (lib/cutover.ts, migrations/0036_cutovers.sql).
 */
export const cutovers = sqliteTable('cutovers', {
  id:           text('id').primaryKey(),
  state:        text('state').notNull(),
  fromProvider: text('from_provider').notNull(),
  toProvider:   text('to_provider').notNull(),
  /** The losing provider's sessions in the state and their flags before the cutover ended them, for an undo. */
  sessionsJson: text('sessions_json').notNull().default('[]'),
  /** The session slugs the cutover swapped (CutoverPlan.slugSwaps), for an undo. */
  slugSwapsJson: text('slug_swaps_json').notNull().default('[]'),
  /** The ids of the sessions the cutover switched sync off for (`?sync=false`), which its undo switches back on (0052). */
  syncOffJson:  text('sync_off_json').notNull().default('[]'),
  createdAt:    text('created_at').notNull().default(sql`(datetime('now'))`),
  undoneAt:     text('undone_at'),
}, (t) => [index('idx_cutovers_state').on(t.state, t.createdAt)])

/** Each bill a cutover moved, under its kept row id, with the new provider's own key for it. */
export const cutoverBills = sqliteTable('cutover_bills', {
  cutoverId:     text('cutover_id').notNull(),
  billId:        integer('bill_id').notNull(),
  nativeKey:     text('native_key').notNull(),
  fromSessionId: integer('from_session_id').notNull(),
  toSessionId:   integer('to_session_id').notNull(),
}, (t) => [primaryKey({ columns: [t.cutoverId, t.billId] })])

/** Each legislator a cutover matched: the person id they keep, given in place of the new provider's id for them. */
export const cutoverPeople = sqliteTable('cutover_people', {
  cutoverId:        text('cutover_id').notNull(),
  peopleId:         integer('people_id').notNull(),
  providerPeopleId: integer('provider_people_id').notNull(),
  matchedOn:        text('matched_on').notNull(),
  weak:             integer('weak').notNull().default(0),
}, (t) => [primaryKey({ columns: [t.cutoverId, t.providerPeopleId] })])
