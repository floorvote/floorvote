# Per-Member Votes for LegiScan States

Bill pages list how each legislator voted on each roll call: the tally ("Yea 11 · Nay 2") is a button that opens the voter list. The page maps every provider's vote words onto one vocabulary and order (Yea, Nay, Not voting, Absent, then other words as their own groups) in `web/src/lib/voteWords.ts`. Central serves these as `legislatorVotes` on each vote in `GET /api/bills/:id`, read from `roll_call_votes` joined to `people`. The display reads that table whatever the provider, so a provider whose feed carries per-member votes only needs to write it (`writeMemberVotes` in `central/src/lib/rollCallVotes.ts`). Each voter also carries a `url`, the profile page their provider declares through `profileUrl` (LegiScan: the legislature's bio page, else Ballotpedia, both read from what central already stored, so no extra LegiScan call), or null. Only an http(s) URL is sent or linked, and a provider that declares none leaves its voters as plain text.

For LegiScan states, the votes come from LegiScan's weekly bulk datasets, not from `getRollCall`.

## Why the bulk dataset

`getBill` carries only each roll call's totals. Each legislator's vote is in `getRollCall`, one call per roll call. A busy session has thousands of roll calls, and the free tier is 10,000 calls a month, so per-roll-call fetching is out.

LegiScan publishes one ZIP per session, refreshed weekly, holding every `getBill`, `getRollCall`, and `getPerson` record as JSON files (`bill/`, `vote/`, and `people/`). One `getDatasetList` call per state lists every session's dataset with a `dataset_hash`, and one `getDatasetRaw` call downloads a session's archive. That makes a session's votes cost about two calls a week when its dataset changed, and one list call per state when it didn't.

## How the weekly load works

Code: `central/src/cron/vote-datasets.ts` (core), and `listVoteDatasets` and `fetchVoteDataset` in `central/src/providers/legiscan/` (the LegiScan calls). State: `sessions.votes_dataset_hash` and `sessions.votes_checked_at` (migration 0021).

The two provider members are optional parts of the Provider interface (`central/src/providers/types.ts`). Core runs the weekly load for any provider that has both and does nothing for one that doesn't. Everything that writes D1 stays in core.

1. **Daily check, at 3 ET.** The hourly cron calls `checkVoteDatasets` once a day. No default sync pass runs at 3 ET, so the check and the loads it queues don't compete with bill ingests. A session is due when its hash was last compared more than six days ago, which makes each session's check weekly, and a check that fails is retried the next day.
2. **Covered sessions only.** For votes, the check covers sessions of states an active instance tracks (all seeded states for a `*` instance), with `sync_enabled` on and at least one roll call in central, including sessions that adjourned sine die. (Subjects cover the same sessions without the roll call condition: see "Subjects from the same dataset" below.) A session with no roll calls (a seeded session row with no bills, say) would have a load write nothing, so it is skipped without a list call or a quota call, and it is left unchecked: it becomes due the day the ingest writes its first roll call, not a week later. The hourly sync stops polling an adjourned session, but a session that adjourned before its first load, or between two weekly checks, still needs one. An adjourned session's dataset hash stops changing, so after that load it costs nothing beyond sharing its state's list call (step 3).
3. **One list call per state.** For each state with a session due, the provider's `listVoteDatasets` runs once (LegiScan's `getDatasetList`). A session whose `dataset_hash` matches both `votes_dataset_hash` (or has no roll call) and `subjects_dataset_hash` is marked checked and costs nothing more. A changed session gets one `{ kind: 'vote-dataset', providerId, sessionId, key, hash, date?, votes, subjects }` message on the ingestor queue, each flag set when that kind's stored hash is behind. It shares the ingestor queue so self-hosted configs need no new binding.
4. **Streaming load.** The ingestor consumer calls `loadVoteDataset`, at most one per invocation, which gets the archive from the provider's `fetchVoteDataset` (LegiScan's `getDatasetRaw`). Further dataset messages in the same batch are re-sent with a five-minute delay. The load streams the ZIP through fflate's `Unzip` as it downloads, so the archive (tens of MB for a large state) is never read into memory whole. Every entry is started, because fflate keeps the compressed bytes of any entry that isn't. A deflate decoder registered for the load inflates `vote/*.json` and `people/*.json` and drops every other entry's bytes as they pass.
5. **Roll calls central has.** One query lists the roll calls central has for the session's bills, with how many member votes each stores. Only those roll calls are written: the bill ingest writes a roll call's totals when it fetches a bill, so these are the tracked bills (and seeded sessions). Votes for every other roll call in the session would be rows no page shows. A bill tracked later gets its votes from the next changed dataset, about a week on at most.
6. **Missing or incomplete votes only.** A roll call whose stored vote count matches the file is skipped, since LegiScan treats roll calls as static. One with no votes, or a different count (a partial write, or a correction that adds or drops a vote), is written through `writeMemberVotes`. That function packs about 2,500 votes into one statement's JSON parameter (`json_each`), deletes first only when the roll call has votes to replace, runs in one batch, and uses row ids `<roll_call_id>-<people_id>`, the same as the bulk seeder's, so the two never duplicate each other.
7. **People.** Legislators from `people/*.json` that central has no row for are inserted, with the same row mapping the bill ingest uses for sponsors (`central/src/lib/people.ts`). Without this, a legislator who never sponsored a bill would show without a name. Existing rows are left alone, because the dataset can be a week older than the `getBill` data that wrote them.
8. **Hashes recorded last, per kind.** Only a load that read the whole archive records a hash: `votes_dataset_hash` when no vote or people file was malformed, and `subjects_dataset_hash` when no bill file was, each only for the kinds the message asked for.

Roll call totals stay with the bill ingest. If the load wrote `roll_calls` rows, the ingest's change detection would see a new vote as already known, and tracked bills would never get their "vote recorded" notification. The load sends nothing to instances: bill pages read votes from central when they open.

## Subjects from the same dataset (#1201)

LegiScan adds subjects to a bill after first publishing it, pre-filed bills especially, without moving the bill's `change_hash`. The sync fetches a bill again only when that hash moves, so those subjects would never arrive. The dataset's `bill/*.json` files are `getBill` records, subjects included, so the same weekly check refreshes them. State: `sessions.subjects_dataset_hash` and `sessions.subjects_checked_at` (migration 0054), kept apart from the vote load's.

- **Every synced session.** Subjects are checked for every covered session, roll calls or not: a pre-filed session has none. That is one list call per state a week, shared with the vote check, and one download per session whose `dataset_hash` moved.
- **One download for both.** The check sends one message per changed session, `{ ..., votes, subjects }`, with each flag set when that kind's stored hash is behind, so a session due for both is downloaded once. A message without the flags (queued before this existed) is a vote load. The provider's dataset `date`, when it gives one (LegiScan's `dataset_date`), rides along.
- **Which bills.** One query reads the session's bills this provider wrote with no cutover carry, with their change hash, stored subjects, and whether an instance has them: bills central has fully ingested (`texts_fetched_at` set) on a day before the dataset's date, and bulk-seeded bills (`detail_hash` still equal to `change_hash`, no ingest since), whose detail came from a dataset no newer than this one. Masterlist stubs (no `detail_hash`) are left out. A bill/ file is compared only when its `change_hash` is the one central stores, so an older dataset never undoes a newer `getBill`. Anything else is the sync's to fetch. Just before each write, one read checks the batch's bills again, and a bill an ingest fetched since the load began is left to that ingest.
- **What changes.** A bill whose subjects differ by more than order (a renamed subject counts) gets the dataset's subjects and its `updated_at` moved, in one batch with many bills per statement (`replaceBillSubjects` in `central/src/lib/billSubjects.ts`). A bill an instance has is delivered with a `skipFetch` message naming no documents: no `getBill`, no download, no change record, so nothing on a Feed. Instances store a bill again when its `updated_at` moved, and keep its analysis unless its text changed. An unchanged bill is not written or sent. Deliveries are sent after the write. A send that fails fails the load, and its retry (a queue retry, not a continuation) re-sends the bills it finds already equal whose `updated_at` moved since the session's last subject check; an instance skips a copy it already stored.
- **Large sessions.** Bill entries are inflated and parsed one at a time as the archive streams, and changed bills are written 500 at a time. A load past the statement budget re-queues itself; whatever it wrote now compares equal, so the continuation picks up where it stopped. A session of 10,000 bills with a third changed finishes in one load (`central/test/cron/vote-datasets-subjects.test.ts`).
- **Failures.** A malformed bill file keeps `subjects_dataset_hash` unrecorded, and a malformed vote or people file keeps `votes_dataset_hash` unrecorded; each kind is retried weekly on its own.

The ingest catches the same change on any `getBill`: a re-ingest whose only difference is the bill's subjects moves `updated_at` too, with no change record.

## Worker limits

- **Memory (128 MB).** The archive is streamed, and skipped entries' bytes are dropped as they arrive. At any time the load holds one download chunk, the entry being inflated, up to 300 roll calls waiting to be written, the session's people, and the list of the session's roll call ids with their stored counts.
- **D1 queries (about 1,000 per invocation).** A load counts every statement it runs, including the roll call list, the people lookup, and the people inserts, and spends at most about 400. That leaves room for bill messages in the same consumer batch, and only one load runs per invocation. Past the budget, it stops, queues the same message again, and the next invocation re-downloads the archive (one more call) and skips what's already written. Because only roll calls of fetched bills are written, a load rarely gets near the budget.
- **CPU.** Only the entries a load reads are inflated and parsed: vote and people entries for votes, bill entries for subjects.

## Failure behavior

- A response that isn't a ZIP (an HTML error page, a LegiScan JSON error), or a ZIP with no `bill/`, `vote/`, or `people/` entries, throws. The queue retries the message after 15 minutes, and the hash isn't recorded, so the next weekly check queues it again if the retries run out.
- A vote or people file that doesn't parse is skipped and counted. Everything that did parse is written, but the hash isn't recorded and the count is logged, so the archive is retried weekly (one download) until LegiScan's data is fixed.

## Call budget

Every call goes through the provider context's `logCall` into `api_call_log`, which the dashboard counts against `legiscan_monthly_limit`, under the call types `getDatasetList` and `getDatasetRaw`. A typical month is one `getDatasetList` per covered state per week, plus one `getDatasetRaw` per covered session per week while its dataset is changing. An adjourned session costs one `getDatasetRaw` for its catch-up load and nothing after, apart from the shared list call. Since the subject refresh, every synced session of a covered state is checked weekly, roll calls or not, so each covered state costs one list call a week, and a session with no roll calls costs a `getDatasetRaw` only in a week its dataset changed. A state whose sessions have all adjourned still costs one list call a week.

## Backfilling older sessions

The weekly load covers adjourned sessions, so they need no backfill. It skips sessions with `sync_enabled` off, sessions of states no active instance tracks, and sessions central has no roll calls for. Backfill those with the bulk seeder, which reads the same dataset files from disk or the API (see `scripts/seed-legiscan.ts`):

```bash
# A session already seeded into central, from an extracted dataset directory:
npx tsx scripts/seed-legiscan.ts --individual-votes-only \
  --from-dir bulkseeds/legiscan/RI/2025-2025_Regular_Session \
  --state RI --session-id 2189 --remote

# A session not seeded yet, with its votes in one pass:
npx tsx scripts/seed-legiscan.ts --with-individual-votes \
  --from-dir bulkseeds/legiscan/RI/2025-2025_Regular_Session \
  --state RI --session-id 2189 --remote
```

`--individual-votes-only` writes only `roll_call_votes` and leaves bills, people, and roll call totals alone. It needs `--from-dir`. People must already be seeded (a full seed does it), or names fall back to person ids. For the second form, `--from-api` downloads the archive instead of reading a directory, at one `getDataset` call against the same monthly budget. The seeder writes with its own SQL through `wrangler d1 execute`, but its row ids match `writeMemberVotes`, so running both over one session is safe.

To make the weekly load revisit a session, clear its hash. The next weekly check then downloads the dataset again, and fills roll calls whose stored vote count differs from the file:

```sql
UPDATE sessions SET votes_dataset_hash = NULL, votes_checked_at = NULL WHERE session_id = 2189;
```

A correction that changes how someone voted without changing the count isn't detected that way. To rewrite every roll call of a session, delete its stored votes as well, then clear the hash:

```sql
DELETE FROM roll_call_votes WHERE roll_call_id IN (
  SELECT rc.roll_call_id FROM roll_calls rc JOIN bills b ON b.bill_id = rc.bill_id WHERE b.session_id = 2189);
UPDATE sessions SET votes_dataset_hash = NULL, votes_checked_at = NULL WHERE session_id = 2189;
```
