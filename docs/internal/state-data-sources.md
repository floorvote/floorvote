# State legislature data sources

A survey of what each of the 50 state legislatures publishes, done on December 22, 2026, to decide which providers to add next. It looks for four things: a feed that carries FloorVote's fields, no API key, terms that allow the use, and population, largest first. DC and Congress already have providers and are not covered here.

Feeds and terms change. Before building a provider, read that state's terms again and open the feed yourself.

## How far to trust each entry

The "How checked" column in [the table](#all-50-states) says what was done for each state:

- **Tested** (11 states): the feed itself was opened. For Georgia, the test is what ruled the feed out.
- **Documentation only**: the legislature's documentation, or a summary of it, was read. The feed was not opened, so its fields and limits are as described, not as seen.
- **Terms read**: the terms were read at the source, but the feed was not opened.
- **Searched only**: a light search and then a deeper one found no feed. That doesn't prove there is none.

"None found" under Terms means the survey found no terms. It is not the same as permission.

## Build order

These states have a keyless feed. Read each one's current terms and access rules again before opening its pull request. [How the built sources compare](#how-the-built-sources-compare) has each one's bulk access, limits, and gaps.

1. **Pennsylvania**: in review as [#1321](https://github.com/floorvote/floorvote/pull/1321).
2. **California, Alabama, Montana, Michigan, Minnesota, and Washington**: providers are written and have been run against the live feeds. Their pull requests follow #1321, in that order.
3. **Illinois**: qualifies, with [one connection question](#illinois) to settle first.
4. **Connecticut, Kansas, New Hampshire, and North Dakota**: good on paper. None of these feeds has been opened yet.
5. **Oregon**: good on paper, but its terms must be accepted by a person first.
6. **Wisconsin**: good on paper, but its site dropped every connection from the cloud machine used for this survey, on two tries. It may refuse cloud servers, Workers included.

**South Dakota** serves open JSON, but nothing documents it. The [provider rules](../content/contributing/providers.md#official-feeds-only) allow an undocumented endpoint only when its failure changes nothing, so it can't be a state's main source unless the maintainers decide otherwise.

**Texas** needs a decision first. The Legislative Council [requires data companies](https://capitol.texas.gov/billlookup/filedownloads.aspx) to use its FTP server and stop mining the website. Central has no FTP client. The history files were not at the three web addresses tried.

**New York** has a well-documented API that needs a free key.

**Virginia's** optional API and **Massachusetts** wait, because their terms are unclear or restrictive. Virginia's provider works without the API. Massachusetts forbids copying beyond fair use.

**Tennessee's** bill site refuses requests from programs, so there is nothing to build on.

**Arizona** serves its bills as JSON that nothing documents, so South Dakota's rule applies to it too.

## How the built sources compare

The first four rows are providers FloorVote already has, for comparison. "Limit" is what the source states. "None stated" means the survey found no published number, and is not a promise that there is none. FloorVote's own pace is in the last column.

| State | Bulk access | Limit | A full read | FloorVote's pace |
|---|---|---|---|---|
| DC | Bulk endpoint, one call per category | None stated; needs a key | 5 calls per Council Period | 1 a second |
| Maryland | One JSON file per session, about 8 MB | None stated | 1 request, or none when unchanged | 1 a second |
| Virginia | Ten CSV files per session, about 16 MB | None stated for the files | 10 requests | 2 a second |
| Congress | One zip per bill type, 54 MB in all | See [sync-pipeline.md](sync-pipeline.md) | 8 zips and 8 listings | 2 a second |
| Pennsylvania | One zip per session, 1.7 MB, rebuilt hourly | None stated | 1 request | 1 a second |
| California | One zip per session, 1.3 GB, rebuilt nightly. Partial reads work | None stated | Parts of 1 file, about 11 MB | 4 a second |
| Alabama | No file. Whole-session lists in pages of 500 | None stated | 39 requests, 12 MB | 2 a second |
| Montana | No file. Whole-session lists in pages of 250 | 10 seconds between requests | About 13 requests, then up to 4 and its texts for each bill | 1 every 10 seconds |
| Michigan | No session file found. A folder with one XML file per bill | 1 request a second, and automated access may be blocked under heavy load | About 4,500 requests once, then only changed files | 1 every 2 seconds, or 1 a second for the first read |
| Minnesota | None found. One record per bill, found by search | None stated | About 10,600 requests once, then new and changed bills | 1 a second |
| Washington | No file. One request lists a whole two-year session, 9 MB | None stated | 1 request a day, then up to 5 and its texts for each changed bill | 1 a second |

What each built provider fills in:

| State | Vote counts | Members' votes | Hearings | Subjects | Related bills | Amendments | Main weakness |
|---|---|---|---|---|---|---|---|
| Pennsylvania | Yes | No | No | No | No | Yes | Sponsors are surnames only |
| California | Yes | Yes | Yes | No | No | As amended versions | Updated once a night |
| Alabama | No | No | Not yet | Yes | Yes | Yes | Roll calls have numbers but no counts |
| Montana | Yes | Yes | Yes | Yes | No | No | Slow, and nothing before 2025 |
| Michigan | Yes | No | No | Yes | Yes | No | The bill folders are browsable but not named in the policy |
| Minnesota | Yes | No | No | No | Yes | No | No list of changes, so some arrive hours late |
| Washington | Yes | Yes | Yes | No | Yes | Yes | Up to 5 requests for each bill |

How each gives a bill's full text. HTML or XML is better than PDF, because it says which words are struck and which are added, and a PDF only draws a line through them.

| State | Text | Struck and added law marked | Extra wall |
|---|---|---|---|
| DC | PDF | No | Needs a key |
| Maryland | PDF | No | None |
| Virginia | PDF | No | The optional API key |
| Congress | XML | Yes | None |
| Pennsylvania | Word processor file, set as HTML. A few versions are PDF only | Yes | None |
| California | XML, in the session file | Yes | None |
| Alabama | PDF. The API links nothing else | No | None |
| Montana | PDF. The document service has nothing else | No | None |
| Michigan | HTML, beside each PDF | Yes | None |
| Minnesota | HTML | Yes | None |
| Washington | HTML | Yes | None |

What makes a source more viable, in the order it has mattered so far:

1. **Terms.** The legislature offers the feed to other programs, with no term against the use.
2. **A list of what changed, or one file with everything.** Without either, a provider has to re-read bills in turn, as Minnesota's does.
3. **Bill text as HTML or XML,** with struck and added law marked.
4. **Members' votes and hearings.** They are what sources most often lack.
5. **A pace that lets a session load in a day.** At 10 seconds a request, a large state would take weeks.
6. **Whether a cloud server can connect.** Illinois and Wisconsin are both held up here.

## Illinois

- **Permission.** The site sends automated and bulk retrieval to a file server, `https://ftp.ilga.gov/`, and asks programs to wait 10 seconds between requests. The file server describes itself as a public file repository. 25 ILCS 145/5.09 requires public electronic access, bars fees except for customized services, and keeps the State's copyright. The statute was read through a summary of a stored copy, so check its text before relying on it.
- **Layout.** `/Legislation/104/BillStatus/XML/` lists 13,276 XML files, one for each bill, resolution, and amendment, with sizes and dates. Members and committees have files of their own. The server syncs once a day, outside business hours.
- **Open question.** The server leaves out its intermediate certificate. Browsers fill the gap, but `curl` with verification on refuses the connection. A Worker's `fetch` might too, and that has not been tested. If it does, the fix is for the legislature to send the full chain. Turning verification off is not an option.

## Virginia: does "personal" cover a team?

The terms don't settle it, so the API is not something to build more on for now.

What the [terms](https://lis.virginia.gov/tos) say, read on December 22, 2026:

- Section 2 limits the services to "personal and non-commercial use only."
- Section 5 makes each login for one user, who may not share it.
- "Personal" is not defined.

A reading, which is not legal advice:

- The two conditions are joined by "and," so being noncommercial is not enough. The use must also be personal.
- The single-user login rule points away from a key shared by a team. Section 5 also makes the user responsible for third parties they authorize to use their login, which suggests DLAS expected some such use.

What it means for FloorVote:

- By default, the Virginia provider reads the public CSV files, with no key. `LIS_API_KEY` is optional and adds bill text and current history.
- The terms cover DLAS services that link or refer to them. Whether that includes the public files isn't stated.
- The safe course is to leave the key unset.

Utah's API raises the same question: its terms also speak of personal use and bar commercial use.

## All 50 states

States run from most to least populous by the 2020 census. The order was written from general knowledge and not checked against the census tables.

| State | Fit | Feed | Key | Terms | How checked |
|---|---|---|---|---|---|
| California | Provider written, PR to follow | Daily zip files: bills, history, authors, member votes, hearings, text | No | Public by statute, no fee; the State keeps its copyright | **Tested** on all of 2025-2026 |
| Texas | Decide first | Bill history XML by FTP | No | Data companies must use FTP | Terms read; feed not tested |
| Florida | Weak | RSS bill tracker | No | None found on reuse | Documentation only |
| New York | Needs a key | Open Legislation JSON API | Free key | Site content has a Creative Commons noncommercial license, with added permissions | Documentation only |
| Pennsylvania | Provider in review (#1321) | Hourly XML file | No | As-is disclaimer, no limit found | **Tested** |
| Illinois | Good, one connection question | XML file per bill, with a dated listing | No | The site sends automated retrieval to the file server; statute bars access fees; the State keeps its copyright | **Tested** in a browser |
| Ohio | Weak | Undocumented JSON behind the website | No | "All Rights Reserved" footer | Tried; direct request failed |
| Georgia | No | Website's own API answers 401 without a login token | Not offered | None found | **Tested** |
| North Carolina | Weak | RSS only | No | None found | Documentation only |
| Michigan | Provider written, PR to follow | Web service, and folders of XML files | No | Automated collection allowed at one request a second | **Tested** on 2025-2026 |
| New Jersey | Possible | Microsoft Access database files | No | "All rights reserved" footer | Documentation only |
| Virginia | Built already | Public CSV files, optional API | Optional | Personal and noncommercial only (API) | Terms read; provider in FloorVote today |
| Washington | Provider written, PR to follow | Web services, XML | No | Offered free of charge to all interested parties | **Tested** on 2025 through 2028 |
| Arizona | Possible | Undocumented JSON behind the website | No | None found on use; liability disclaimer only | **Tested** |
| Massachusetts | No | None confirmed | n/a | Copying beyond fair use forbidden | Terms read |
| Tennessee | No | None found | n/a | Bill site refuses automated readers | Searched only; site refused |
| Indiana | Needs a key | JSON API | Key by emailed request | Not reviewed | Documentation only |
| Maryland | Built already | Open data files | No | Not reviewed again | Not checked again; provider in FloorVote today |
| Missouri | Possible | House XML exports, hourly; Senate unclear | No | None found | Documentation only |
| Wisconsin | Good, one connection question | JSON version of each page | No | No warranty, may change without notice | Documentation only |
| Colorado | Weak | Web pages only | n/a | None found | Searched only; home page read |
| Minnesota | Provider written, PR to follow | Bill Status API, XML | No | None found | **Tested** on 2025-2026 |
| South Carolina | Weak | Web pages only | n/a | None found | Searched only; home page read |
| Alabama | Provider written, PR to follow | Official open JSON API: bills, histories, hearings, agendas, fiscal notes | No | Offered for "3rd Party Access"; "All rights reserved" footer | **Tested** on 2023 through 2026 |
| Louisiana | Weak | None found | n/a | Accuracy disclaimer only | Searched only; disclaimer read |
| Kentucky | Weak | None found | n/a | "All rights reserved"; use at your own risk | Searched only; disclaimer read |
| Oregon | Good | OData service | No | Databases allowed; one full refresh a day, 5 PM to 6 AM Pacific; terms must be accepted | Documentation only |
| Oklahoma | Weak | None found | n/a | Site materials protected by copyright | Searched only; terms read |
| Connecticut | Good | CSV files | No | None found | Documentation only |
| Utah | No | JSON API | Token | Personal use; commercial use barred | Documentation only |
| Iowa | Weak | State open-data listing, last updated in 2023 | No | No license given | Searched only; disclaimer read |
| Nevada | Weak | None found | n/a | None found | Searched only |
| Arkansas | Possible | Web file folders | No | None found | Documentation only |
| Mississippi | Possible | XML per session | No | None found | Documentation only |
| Kansas | Good | JSON API | No | None found; 30 requests a minute | Documentation only |
| New Mexico | Possible | File downloads | No | None found | Documentation only |
| Nebraska | Weak | Web pages only | n/a | "All rights reserved"; asks for 3 seconds between requests | Searched only; FAQ read |
| Idaho | Weak | None found | n/a | Liability disclaimer only | Searched only; disclaimer read |
| West Virginia | Weak | Web pages only | n/a | No permitted-use terms; use limited to the site's intended purposes | Searched only; terms read |
| Hawaii | Weak | RSS feed per bill | No | None found | Documentation only |
| New Hampshire | Good | Delimited text files | No | None found | Documentation only |
| Maine | Weak | Web search page only | n/a | Accuracy disclaimer only | Searched only; disclaimer read |
| Rhode Island | Weak | None found | n/a | Copyright footer only | Searched only; one page read |
| Montana | Provider written, PR to follow | Official public REST APIs: bills, committees, legislators, documents | No | "Provides public access" for developers and researchers; asks for 10 seconds between requests | **Tested** |
| Delaware | Weak | RSS | No | None found | Documentation only |
| South Dakota | Good | Open JSON behind the website, undocumented | No | None found | **Tested** |
| North Dakota | Good | JSON files, with member votes | No | No limits stated | Documentation only |
| Alaska | Possible | BASIS API | No | None found | Documentation only |
| Vermont | Needs a key | JSON API | Key by request | Not reviewed | Documentation only |
| Wyoming | Possible | JSON service | No | None found | Documentation only |

## Sources

- Alabama: [API documentation](https://alaleg.gov/api/docs/)
- California: [bulk files](https://downloads.leginfo.legislature.ca.gov/) and their [readme](https://downloads.leginfo.legislature.ca.gov/pubinfo_Readme.pdf)
- Idaho: [disclaimer](https://legislature.idaho.gov/site-disclaimer)
- Illinois: [file server](https://ftp.ilga.gov/)
- Iowa: [open-data listing](https://catalog.data.gov/dataset/iowa-legislation) and [disclaimer](https://www.legis.iowa.gov/law/disclaimer)
- Kentucky: [disclaimers](https://legislature.ky.gov/policies-security/Pages/Disclaimers.aspx)
- Louisiana: [disclaimer](https://legis.la.gov/LEGIS/Disclaimer.aspx)
- Maine: [disclaimer](https://legislature.maine.gov/disclaimer)
- Massachusetts: [terms](https://malegislature.gov/StateHouse/TermsAndConditions)
- Michigan: [automated data collection policy](https://legislature.mi.gov/Home/AutomatedDataCollectionPolicy)
- Montana: [data tools](https://www.legmt.gov/lsd/orpa/data-tools/) and [API documentation](https://www.legmt.gov/reference/api/)
- New Jersey: [downloads](https://njleg.gov/downloads)
- North Dakota: [API documentation](https://ndlegis.gov/node/48379)
- Ohio: [disclaimer](https://legislature.ohio.gov/legal/disclaimer)
- Oklahoma: [terms](https://www.oklegislature.gov/EBillTrack/TermsOfService.htm)
- Pennsylvania: [data downloads](https://www.palegis.us/data)
- South Dakota: [session list, as JSON](https://sdlegislature.gov/api/Sessions)
- Texas: [file downloads and acceptable use](https://capitol.texas.gov/billlookup/filedownloads.aspx)
- Virginia: [terms of service](https://lis.virginia.gov/tos)
- Washington: [web services](https://wslwebservices.leg.wa.gov/)
- West Virginia: [terms](https://www.wvlegislature.gov/termsofuse.cfm)
- Wisconsin: [machine-readable data](https://docs.legis.wisconsin.gov/help/machine-readable-data)
