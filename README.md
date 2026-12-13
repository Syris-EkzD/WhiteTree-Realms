# WhiteTree Realms

A friends-only Minecraft community directory for PookieBear World and Arcane Homestead Lite. The approved M0 design is a public static site at `realms.ekzd.me` on GitHub Pages, built with Vite, TypeScript, vanilla CSS and a central public registry. Gameplay requires server-side whitelisting. The site uses the existing Discord community and needs no backend, database, custom bot, public AMP access or new expenditure.

M1 source is integrated. Publication and live integrations require separate approval.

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

Update `src/registry.ts` with owner-confirmed public metadata and a unique ID. Each realm has three separate controls:

- `visible`: include the realm in the directory.
- `showConnectionDetails`: display public joining addresses and links.
- `publicMonitoring`: allow browser-side Java status requests when active and configured.

**All registry content and Git history are public.** If an address must not be disclosed, omit it entirely (set it to `null`), disable public monitoring, and share it only in a restricted Discord channel. Hidden joining details with public monitoring enabled still disclose the Java address in the bundle and network requests. Never commit private addresses, account names, credentials, private modlist links or webhooks. Toggling flags cannot retract previously published addresses; rotate them if actual secrecy is needed. CI rejects contradictory endpoint configuration, but cannot prevent disclosure by committing a secret. `modpack` is public metadata regardless of connection visibility.

Confirm the public Discord invite is intended for publication and restrict private information to appropriate channels. Bedrock join links currently accept HTTPS `wdn.gg` hosts only; Discord links accept HTTPS Discord hosts. Extend the allowlist only for a verified requirement. No player names are rendered or retained. Status provider receives the configured public address and visitor request metadata.

## Status behavior

`mcstatus.io` Java API v2 is the provisional provider. No API calls occur for invisible listings, disabled monitoring, missing addresses or administrator-declared maintenance/inactive worlds. API errors, malformed responses and expired provider timestamps are unknown, not offline. An offline response describes the public Java endpoint, not AMP or Bedrock. Configured endpoints are checked on load. Manual refresh is available when an endpoint is configured, with a one-minute minimum interval; results are snapshots and may be cached. Aggregates use a plus sign for partial coverage and an em dash when no useful count exists. Unmonitored worlds are unknown, not offline; aggregate counts may be partial. Verify the actual provider CORS and live endpoints before release.

## Deployment (not authorized/executed in this package)

The repository is provisioned. After separate release approval, configure Settings → Pages → GitHub Actions. Run CI and review the build; deploy via the manual Pages workflow only after owner authorization. Verify the default Pages URL first. Verify ownership of `ekzd.me` in GitHub account Pages settings, set custom domain `realms.ekzd.me` in repository Pages settings and add DNS CNAME host `realms` pointing to `syris-ekzd.github.io` (not a repository path). Check DNS and enable HTTPS. Do not alter apex DNS or expose AMP. Do not add wildcard DNS. If abandoning Pages, remove stale DNS records. See https://docs.github.com/en/pages/configuring-a-custom-domain-for-your-github-pages-site/managing-a-custom-domain-for-your-github-pages-site and https://docs.github.com/en/pages/getting-started-with-github-pages/configuring-a-publishing-source-for-your-github-pages-site.

## Release boundaries

PookieBear's public endpoint activation remains withheld until whitelist enforcement is verified. Arcane is listed with owner-provided edition/version/modpack metadata, but private endpoints are intentionally omitted and monitoring disabled. Confirm actual modloader/modlist versions with the administrator; verify the Discord invite and restricted channels before publication. Arcane's offline-mode impersonation risk remains an operational limitation. AMP webhook setup and deployment belong to later milestones. See `docs/handoff.md`.
