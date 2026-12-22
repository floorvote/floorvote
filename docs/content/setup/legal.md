---
description: "Publish Terms of Use and Privacy Policy for a team, choose who can read each document and decide when members must accept changes."
---

# Legal documents

You can publish your own Terms of Use and Privacy Policy for each [team instance](/setup/tenants). Both are optional. By default, only signed-in members can read them. Members can open the documents from the sidebar and from the acceptance screen. Demo instances show neither document.

## Publish documents

Start with a running instance. Prepare two UTF-8 Markdown files and keep them outside the public repository. Choose whether to require acceptance in the instance’s `[env.example.vars]` section of `api/wrangler.toml`. Replace `example` with your environment name throughout.

- **Show documents without requiring acceptance.** Leave `LEGAL_TERMS_UPDATED` unset.
- **Require acceptance.** Set `LEGAL_TERMS_UPDATED` to the date of the last material change, for example `"2026-01-31"`. Members must accept both documents before they can use the app.

From `api/`, publish the Terms first and the Privacy Policy second. The command reads the date and database binding from the selected environment and saves both documents together in that instance’s D1 database.

```sh
node legal.mjs publish example --remote /path/to/terms.md /path/to/privacy.md
```

If you changed `wrangler.toml`, run `npm run deploy:tenant -- example` **after publishing**. The running instance uses the documents for its deployed date until the new configuration takes effect.

## Choose who can read each document

A plain file path makes the document available to signed-in members. To let people read a document before signing in, prefix its path with `public=` every time you publish. For example, this command keeps the Terms private and links the Privacy Policy from the login page.

```sh
node legal.mjs publish example --remote /path/to/terms.md public=/path/to/privacy.md
```

When acceptance is off, you can use `off` in either position to omit that document. Check `/terms` and `/privacy` while signed in and signed out to confirm the visibility you intended.

## Update the documents

For a correction, keep the date unchanged and publish again with both files and their visibility settings. The change takes effect immediately. Members who already accepted can keep working.

To require renewed acceptance, set a later `LEGAL_TERMS_UPDATED` date, publish both files, then deploy the configuration. The date identifies a version. A future date still takes effect as soon as you deploy it.

FloorVote records the exact revisions presented when a member accepts. If the documents change while the acceptance screen is open, the member must reload and review the current pair.
