---
description: "Which data providers FloorVote has, the API key each needs, and how to switch a state or Congress to a legislature's own data."
---

# Using data directly from legislatures

Every state, DC, and Congress syncs from [LegiScan](https://legiscan.com) by default, and you don't need to do anything to stay on it. For a few legislatures, FloorVote can read the legislature's own data instead. This is optional, and you can switch one state at a time.

## Providers and their keys

This table lists every provider FloorVote has. It doesn't say which one your deployment uses: every state starts on LegiScan until you switch it.

<!-- provider-table:start. Generated from central/src/providers: change a provider, then run `npm run gen:state-coverage`. -->
| Provider | ID | Covers | API key | Maintainers |
| --- | --- | --- | --- | --- |
| LegiScan\* | [`legiscan`](https://github.com/floorvote/floorvote/tree/main/central/src/providers/legiscan) | All 50 states, the District of Columbia, and Congress | [`LEGISCAN_API_KEY`](https://legiscan.com/legiscan) | [@wtadler](https://github.com/wtadler) |
| GovInfo Bill Status | [`govinfo`](https://github.com/floorvote/floorvote/tree/main/central/src/providers/govinfo) | United States (Congress) (US) | Optional: [`CONGRESS_API_KEY`](https://api.congress.gov/sign-up/) adds committee hearings and markups | [@wtadler](https://github.com/wtadler) |
| Alabama Legislature | [`alison`](https://github.com/floorvote/floorvote/tree/main/central/src/providers/alison) | Alabama (AL) | None | [@anotherpanacea-eng](https://github.com/anotherpanacea-eng) |
| California Legislative Information | [`leginfo`](https://github.com/floorvote/floorvote/tree/main/central/src/providers/leginfo) | California (CA) | None | [@anotherpanacea-eng](https://github.com/anotherpanacea-eng) |
| Connecticut General Assembly | [`cga`](https://github.com/floorvote/floorvote/tree/main/central/src/providers/cga) | Connecticut (CT) | None | [@anotherpanacea-eng](https://github.com/anotherpanacea-eng) |
| DC Council | [`lims`](https://github.com/floorvote/floorvote/tree/main/central/src/providers/lims) | District of Columbia (DC) | [`LIMS_API_KEY`](https://lims.dccouncil.gov/api/help/index.html) | [@anotherpanacea-eng](https://github.com/anotherpanacea-eng) |
| Maryland General Assembly | [`mga`](https://github.com/floorvote/floorvote/tree/main/central/src/providers/mga) | Maryland (MD) | None | [@anotherpanacea-eng](https://github.com/anotherpanacea-eng) |
| Michigan Legislature | [`mileg`](https://github.com/floorvote/floorvote/tree/main/central/src/providers/mileg) | Michigan (MI) | None | [@anotherpanacea-eng](https://github.com/anotherpanacea-eng) |
| Minnesota Revisor of Statutes | [`mnleg`](https://github.com/floorvote/floorvote/tree/main/central/src/providers/mnleg) | Minnesota (MN) | None | [@anotherpanacea-eng](https://github.com/anotherpanacea-eng) |
| Montana Legislature | [`mtleg`](https://github.com/floorvote/floorvote/tree/main/central/src/providers/mtleg) | Montana (MT) | None | [@anotherpanacea-eng](https://github.com/anotherpanacea-eng) |
| North Dakota Legislative Assembly | [`ndleg`](https://github.com/floorvote/floorvote/tree/main/central/src/providers/ndleg) | North Dakota (ND) | None | [@anotherpanacea-eng](https://github.com/anotherpanacea-eng) |
| Pennsylvania General Assembly | [`palegis`](https://github.com/floorvote/floorvote/tree/main/central/src/providers/palegis) | Pennsylvania (PA) | None | [@anotherpanacea-eng](https://github.com/anotherpanacea-eng) |
| Virginia General Assembly | [`lis`](https://github.com/floorvote/floorvote/tree/main/central/src/providers/lis) | Virginia (VA) | Optional: [`LIS_API_KEY`](https://lis.virginia.gov/developers) adds bill text and current bill history (non-commercial use only) | [@anotherpanacea-eng](https://github.com/anotherpanacea-eng) |
| Washington State Legislature | [`waleg`](https://github.com/floorvote/floorvote/tree/main/central/src/providers/waleg) | Washington (WA) | None | [@anotherpanacea-eng](https://github.com/anotherpanacea-eng) |

\* For bills that don't match any team's keywords and that no admin has picked to analyze, LegiScan keeps only the title, status, and latest action. Other providers keep every bill's history, sponsors, votes, and text.
<!-- provider-table:end -->

Set a key as a secret on central, from inside `central/`:

```bash
wrangler secret put LIS_API_KEY --env legiscan
```

Use your central's environment name if it isn't `legiscan`. Setting a key doesn't move a state. Only switching does.

Maintainers review changes to their provider's code. To add a provider for another legislature, see [Adding a data provider](/contributing/providers).

## Switch a state no one tracks yet

If no instance has bills from the state yet, switch it with one call, using the provider's ID from the table:

```bash
curl -X POST "$CENTRAL/api/admin/state-providers/VA" \
  -H "x-admin-secret: $ADMIN_SECRET" -H "content-type: application/json" \
  -d '{"provider":"lis"}'
```

The state syncs from its new provider at the next pass. The dashboard's States page shows it as "Claimed". If instances already track bills from the state, central refuses and names them.

> [!TIP]
> **Bind the provider's ingest queue first** (`MGA_INGESTOR_QUEUE`, `LIS_INGESTOR_QUEUE`, `LIMS_INGESTOR_QUEUE`, `PALEGIS_INGESTOR_QUEUE`, `LEGINFO_INGESTOR_QUEUE`, `ALISON_INGESTOR_QUEUE`, `MTLEG_INGESTOR_QUEUE`, `MILEG_INGESTOR_QUEUE`, `MNLEG_INGESTOR_QUEUE`, `WALEG_INGESTOR_QUEUE`, `CGA_INGESTOR_QUEUE`, `NDLEG_INGESTOR_QUEUE`, or `GOVINFO_INGESTOR_QUEUE`). Create the queue (`wrangler queues create central-govinfo-ingestor`, for example), uncomment its producer and consumer in `central/wrangler.toml` as in `wrangler.example.toml`, and deploy central. Without it the provider still works, but its bills share a queue with every other state's and arrive more slowly.

## Congress

GovInfo's Bill Status data comes from the Government Publishing Office and the Library of Congress. It spends no LegiScan calls, and it adds Congressional Research Service summaries, links between identical House and Senate bills, member votes, and bill text formatted as in the printed bill.

- **Bills and votes need no key.** Committee hearings and markups need the optional `CONGRESS_API_KEY`. Without it, Congress's calendars stay empty.
- **Bill text** is formatted from the XML GovInfo publishes beside each PDF. When the XML can't be used, as for public laws, central stores the PDF instead.
- **Instances credit "Congress.gov"** for Congress in the footer's "Data:" line, in place of LegiScan.

## Alabama

Bills, resolutions, confirmations, histories, amendments, and fiscal notes come from the Legislature's own [public API](https://alaleg.gov/api/docs/), which it offers for "3rd Party Access" and which needs no key. Bill text comes from the PDFs the API links to.

- **No vote counts.** The API numbers each roll call and doesn't say how anyone voted, or the totals. A bill's history shows the roll call numbers, and its page on the Legislature's site has the votes.
- **No hearings on calendars.** The provider doesn't read the API's meetings and agendas yet.
- **Sponsors have a name only.** The API doesn't give a member's party or district.
- **Companion bills are linked.** The Legislature names each bill's companion in the other house.

## California

Bills, votes, hearings, analyses, and bill text come from the Legislature's [bulk data files](https://downloads.leginfo.legislature.ca.gov/), which are rebuilt every night and need no key. California law (Government Code section 10248) has the Legislature publish them, and the State keeps its copyright in them.

- **Changes arrive overnight.** An action taken during the day shows up the next morning.
- **Member votes are included,** for committees and both floors. A member the Legislature lists without a vote shows as Not Voting.
- **Keywords match a bill's subject,** such as "Personal Income Tax Law: young child tax credit." The Legislative Counsel's longer digest is only in the bill's text.
- **House and Senate resolutions get their titles over the first few syncs,** since each one's has to be read from its text. Until then one is called "House Resolution 12".

## Michigan

Bills, resolutions, histories, roll call counts, analyses, and bill text come from the [Legislature's website](https://legislature.mi.gov), which allows programs to collect them at one request a second and needs no key.

- **It's slow to start.** The Legislature keeps one file per bill, and a two-year session has about 4,500. Reading them all takes FloorVote about twelve hourly syncs, and Michigan's bills appear once it has. Their text and analyses fill in over the next day. After that, FloorVote reads only the files that change, every hour.
- **A state instances already track needs a head start.** Before a cutover, run its dry run once an hour until it lists matched bills. Each run reads some of the files, and the cutover is refused until every one has been read.
- **Roll calls have counts only.** The Legislature publishes who voted which way in its journals, which are PDFs, so a bill shows how many voted yes and no without names.
- **No hearings or party labels.** FloorVote doesn't read Michigan's committee calendar yet, and the files don't give a legislator's party.

## Minnesota

Bills, resolutions, histories, roll call counts, companions, and bill text come from the [Revisor of Statutes' Bill Status API](https://www.revisor.mn.gov/bills/service), which is public and needs no key.

- **It's slow to start.** The Revisor keeps one record per bill, and a two-year session ends with about 10,600. Claimed late in a session, Minnesota takes FloorVote a little over a day to read, and its bills appear once it has. Claimed in the session's first weeks, it takes an hour or two. After that, FloorVote looks for new and changed bills every hour.
- **A state instances already track needs a head start.** Before a cutover, run its dry run once an hour until it lists matched bills. Each run reads some of the bills, and the cutover is refused until every one has been read.
- **Signings and vetoes can take a few hours to show.** The Revisor's search doesn't say when the Governor acts, so FloorVote checks the bills that are waiting on the Governor in turn.
- **Sponsors have surnames only.** The Revisor lists authors as "Murphy" or "Lee, K.", with no party or district.
- **Roll calls have counts only,** and there are no hearings. The API has neither.

## Montana

Bills, resolutions, histories, hearings, floor votes, committee votes, and bill text come from the Legislature's own [public APIs](https://www.legmt.gov/reference/api/), which need no key.

- **It's slow to fill in.** The Legislature asks programs to wait ten seconds between requests, and a bill takes about a minute. After a switch, or at the start of a session, it can take more than a day for every bill to have its text and votes. Titles, statuses, and sponsors arrive with the first sync.
- **It starts with 2025.** The APIs have the 2025 regular session and those after it.
- **No amendments or fiscal notes.** FloorVote doesn't read them yet. A bill's history shows when each fiscal note was asked for and printed, and its page on the Legislature's site has the documents.

## Pennsylvania

Bills, votes, amendments, and fiscal notes come from the General Assembly's [bill history export](https://www.palegis.us/data), which is rebuilt every hour and needs no key.

- **Votes are totals only.** The export doesn't say how each member voted.
- **Hearings aren't included,** so Pennsylvania bills have no calendar entries.
- **Sponsors are listed by surname,** as the General Assembly lists them, with an initial where two members share one.

## Virginia

Bills, votes, and committee dockets come from the Legislative Information System's public data files and need no key. Bill text needs the optional `LIS_API_KEY`, and the LIS API's terms allow non-commercial use only, so setting the key accepts them. Without it, Virginia bills have no text. The key also brings each bill's full, current history from the API: the history file the LIS publishes stopped updating in mid-2026, so without the key a Virginia bill shows only each chamber's latest action since then.

## Washington

Bills, memorials, resolutions, initiatives, appointments, histories, sponsors, hearings, roll calls with each member's vote, committee meetings, and bill text come from the Legislature's [web services](https://wslwebservices.leg.wa.gov), which need no key.

- **Read the site's terms and access rules first.** FloorVote sends at most one request a second.
- **It takes most of a day to fill in.** Every bill's title, status, and latest action arrive with the first sync. Late in a two-year session there are about 3,600 measures, and FloorVote then fetches their text and votes about 400 at a time.
- **No subjects or fiscal note documents.** The services have no subjects. A bill shows whether it has a fiscal note, and its page on the Legislature's site has the document.

## Connecticut

Bills, resolutions, histories, sponsors, subjects, public hearings, fiscal notes, and bill analyses come from the [General Assembly's data files](https://www.cga.ct.gov/asp/menu/legdownload.asp), which are rebuilt every hour and need no key.

- **One session at a time.** The files hold the current session only, and change over when the next session's first bills are filed. An earlier session can't be loaded from them.
- **Bill text is PDF only.** The General Assembly publishes no web page or plain text of a bill, so FloorVote reads the text from the PDF.
- **No roll calls.** The files say that a chamber passed a bill, and not by how many votes or who voted which way.
- **Hearings have a date and a committee,** with no time or place.

## North Dakota

Bills, resolutions, histories, sponsors, roll calls, hearings, amendments, and links to testimony and video come from the Legislative Assembly's [documented JSON files](https://ndlegis.gov/legislative-api-documentation), which need no key.

- **Regular and special sessions are separate.** An assembly lasts two years, and a special session's bills have a session of their own.
- **The next assembly's bills appear when they are filed,** from the December before it convenes. FloorVote follows both assemblies until then.
- **Bill text is PDF only.** The Legislative Assembly publishes no web page or plain text of a bill, so FloorVote reads the text from the PDF.
- **Fiscal notes and subjects aren't in the files.** The Legislative Assembly's own bill page links to the fiscal notes.

## DC

DC's Council data needs `LIMS_API_KEY`. Central refuses to switch DC until it's set.
