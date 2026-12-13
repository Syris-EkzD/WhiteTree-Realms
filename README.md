# WhiteTree Realms

A friends-only Minecraft community directory for PookieBear World and Arcane Homestead Lite. The approved M0 design is a public static site at `realms.ekzd.me` on GitHub Pages, built with Vite, TypeScript, vanilla CSS and a central public registry. Gameplay requires server-side whitelisting. The site uses the existing Discord community and needs no backend, database, custom bot, public AMP access or new expenditure.

M1 is a source candidate for review. Publication and live integrations require separate approval.

## Setup

Use Node 24.15.0 (see `.nvmrc`) and the committed lockfile.

```sh
npm ci
npm run typecheck
npm test
npm run build
npm run dev
```

Review dependency advisories before release. `npm run preview` serves a completed production build.

## Server onboarding

Update `src/registry.ts` with owner-confirmed public endpoints and metadata. Add a unique ID; set `visible: false` to exclude a server entirely from the UI (not a privacy boundary: bundled configuration remains public). Never put private addresses, account names, AMP credentials, webhook URLs or secrets into the registry. Confirm the public Discord invite is intended for publication. Bedrock join links currently accept HTTPS `wdn.gg` hosts only; Discord links accept HTTPS Discord hosts. Extend the allowlist only for a verified requirement. No player names are rendered or retained. Status provider receives the configured public address and visitor request metadata.

## Status behavior

`mcstatus.io` Java API v2 is the provisional provider. No API calls occur for missing addresses or administrator-declared maintenance/inactive worlds. API errors, malformed responses and expired provider timestamps are unknown, not offline. An offline response describes the public Java endpoint, not AMP or Bedrock. Configured endpoints are checked on load. Manual refresh is available when an endpoint is configured, with a one-minute minimum interval; results are snapshots and may be cached. Aggregates use a plus sign for partial coverage and an em dash when no useful count exists. No server details have been guessed. Verify the actual provider CORS and live endpoints before release.

## Deployment (not authorized/executed in this package)

The repository is provisioned. After separate release approval, configure Settings → Pages → GitHub Actions. Run CI and review the build; deploy via the manual Pages workflow only after owner authorization. Verify the default Pages URL first. Verify ownership of `ekzd.me` in GitHub account Pages settings, set custom domain `realms.ekzd.me` in repository Pages settings and add DNS CNAME host `realms` pointing to `syris-ekzd.github.io` (not a repository path). Check DNS and enable HTTPS. Do not alter apex DNS or expose AMP. Do not add wildcard DNS. If abandoning Pages, remove stale DNS records. See https://docs.github.com/en/pages/configuring-a-custom-domain-for-your-github-pages-site/managing-a-custom-domain-for-your-github-pages-site and https://docs.github.com/en/pages/getting-started-with-github-pages/configuring-a-publishing-source-for-your-github-pages-site.

## Release boundaries

Live Java addresses, PookieBear Bedrock join link, Arcane Homestead Lite edition/version/modpack, Discord invite and actual whitelist enforcement need owner/runtime confirmation. AMP webhook setup and deployment belong to later milestones. See `docs/handoff.md`.
