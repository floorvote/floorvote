# Contributing to FloorVote

Thanks for your interest in improving FloorVote. The full contributor guide is on the docs site: **[floorvote.org/docs/contributing](https://floorvote.org/docs/contributing/)** (source: [`docs/content/contributing/index.md`](docs/content/contributing/index.md)). It covers local development, tests, coding conventions, pull requests, and adding a data provider.

The short version:

1. Install with `npm install` at the root and again in `central/`, then run `npm run dev:local` for a seeded local copy at `http://localhost:5173`.
2. Keep each pull request to one feature or fix, and run the tests in `api/`, `central/`, and `web/` before you open it.
3. Sign off every commit with `git commit -s`. The project uses the [Developer Certificate of Origin](DCO) instead of a CLA.

To report a security problem, follow [SECURITY.md](SECURITY.md) instead of opening a public issue.

## Coding conventions

[`AGENTS.md`](AGENTS.md) holds the project's coding conventions. Coding agents such as Claude Code or Codex read it directly, and it's written tersely enough for a person to read too.
