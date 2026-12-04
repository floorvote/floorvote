# Release notes: next release

Releases are published as GitHub Releases (the first is `v2026.10.0`), and the repository holds no release notes file. This page holds the draft entries for the next release, so they're reviewed with the code that earns them. When the release is cut, paste the entries into the release body and clear this page.

Keep each entry to what a deployer or an admin needs: what changed, what to do, and anything that moves. Name no instance or tenant.

## Doubled actions removed from central

Central migration 0053 deletes the duplicate actions, sponsors, same-as links, subjects, and referrals an old bulk seed left on some bills. Instances keep their own copy until central sends the bill again. Before deploying, run `scripts/dedupe-seed-child-rows.ts` to list the affected bills, and after deploying, send them with `POST /admin/resend-bills`. See [Upgrading](/self-hosting/operating#upgrading).
