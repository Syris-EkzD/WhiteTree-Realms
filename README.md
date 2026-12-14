# WhiteTree Realms

A friends-only Minecraft community directory for PookieBear World and Arcane Homestead Lite. The approved M0 design is a public static site at `realms.ekzd.me` on GitHub Pages, built with Vite, TypeScript, vanilla CSS and a central public registry. Gameplay requires server-side whitelisting. The original directory needs no backend. The owner-approved M4 extension introduces an optional self-hosted request service while preserving static hosting and private AMP access.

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

## Whitelist request preparation (M4)

The realm registry has an additional `acceptWhitelistRequests` flag and an explicit `accessPolicy` per realm. Configure `emailVerification` as `disabled` or `required`, `approvalMode` as `manual` or `automatic`, and `eligibilityMode` as `manual_review` or `configured`. These settings are independent and are not tied to server names, HNU, or a hardcoded email domain. With email verification disabled, the applicant email field is omitted and no applicant email is collected or stored. With verification required, a six-digit code must be verified before the request advances. Manual mode waits for explicit private administrator approval; `manual_review` uses that decision as the eligibility gate, while `configured` runs the server-side eligibility adapter before manual review. Automatic mode requires `configured` eligibility plus a trustworthy Minecraft identity-binding adapter, and fails closed without either. The initial Arcane policy is email verification disabled + manual approval + administrator review for eligibility. PookieBear remains excluded from requests. The request form derives eligible worlds and editions from the registry and supported execution adapters. The form deliberately cannot submit until the backend is qualified; no email or Minecraft command is sent.

`src/request-policy.ts` defines the shared validation boundary. `service/request-store.mjs` is an internal SQLite persistence component with duplicate suppression for pending, applying and uncertain requests, bounded global intake (10 per 10 minutes, 50 per day), 24-hour pending expiry, notification outcome recording and atomic claims. A historical applied request does not permanently block a new administrator-reviewed request; approval still verifies actual membership before issuing any mutation. Preserve exact Java username spelling; case-fold only for duplicate detection, pending runtime qualification against Arcane's offline-mode membership semantics. Interrupted applying requests become uncertain and must be reconciled; do not replay automatically.

The source contains separate dependency-injected public/private Node HTTP servers, a single-process service lifecycle composition root (`service/request-service.mjs`) that enforces kernel-managed exclusive database ownership, runs interrupted-operation recovery once before binding listeners, and requires an explicit owner-only (`0600`) Unix domain socket for the private administrator listener, a private review page, HMAC-bound expiring POST confirmations, optional applicant email verification using a short-lived six-digit code (10-minute expiry, five attempts, 60-second resend cooldown and three sends per request), and a workflow that persists generation-fenced configured-eligibility outcomes with an explicit policy revision, independently revalidates configured eligibility on approval, claims once under the active policy revision and generation, verifies actual membership through an injected adapter and reconciles uncertain operations without replaying mutations. Verification codes are stored only as keyed HMAC digests; the verification secret is supplied by the runtime and never committed. Private review pages use `strict-origin` while retaining exact Origin checks and HMAC confirmations. The review queue uses stable keyset pagination, includes applying/uncertain work and only exposes manual requests after any required email verification and configured eligibility succeed. No production entrypoint or public API origin is configured. Owner-notification failure is retained for private manual review; applicant verification delivery can be retried within bounded cooldown/attempt limits. Global intake limits are persistent; source-IP attribution and per-client abuse limits require qualification of the actual proxy boundary. The public registry exposes only non-secret policy choices; detailed eligibility rules and provider credentials remain server-side. Do not trust client-supplied forwarded headers. In deployment, bind the private review listener to a permission-restricted Unix domain socket behind Tailscale Serve rather than a shared TCP loopback port (see `docs/handoff.md`).

Terminal records in the rejected, applied, failed and expired states are retained for 30 days after their final state transition, then automatically purged. Pending requests expire after 24 hours and begin their 30-day retention period when expiry is recorded. Applying and uncertain requests are never automatically purged while unresolved. A maintenance task runs at store startup, every 10 minutes, and before review-queue reads. Existing terminal rows from the pre-retention schema receive a one-time 30-day grace period from migration because their original transition times were not recorded. Purging removes rows from the active SQLite database; it does not claim secure physical erasure from storage media or separately managed backups. Before activation, qualify the actual mail/AMP adapters, identity stripping and ACLs on the trusted Serve proxy, separate loopback listeners, verified client abuse controls, confirmed membership, private database directory permissions and restart recovery, independent review and live acceptance under [Issue #4](https://github.com/Syris-EkzD/WhiteTree-Realms/issues/4). No private endpoints or credentials belong in the frontend or repository.

## Deployment (not authorized/executed in this package)

The repository is provisioned. After separate release approval, configure Settings → Pages → GitHub Actions. Run CI and review the build; deploy via the manual Pages workflow only after owner authorization. Verify the default Pages URL first. Verify ownership of `ekzd.me` in GitHub account Pages settings, set custom domain `realms.ekzd.me` in repository Pages settings and add DNS CNAME host `realms` pointing to `syris-ekzd.github.io` (not a repository path). Check DNS and enable HTTPS. Do not alter apex DNS or expose AMP. Do not add wildcard DNS. If abandoning Pages, remove stale DNS records. See https://docs.github.com/en/pages/configuring-a-custom-domain-for-your-github-pages-site/managing-a-custom-domain-for-your-github-pages-site and https://docs.github.com/en/pages/getting-started-with-github-pages/configuring-a-publishing-source-for-your-github-pages-site.

## Release boundaries

PookieBear's public endpoint activation remains withheld until whitelist enforcement is verified. Arcane is listed with owner-provided edition/version/modpack metadata, but private endpoints are intentionally omitted and monitoring disabled. Confirm actual modloader/modlist versions with the administrator; verify the Discord invite and restricted channels before publication. Arcane's offline-mode impersonation risk remains an operational limitation. AMP webhook setup and deployment belong to later milestones. See `docs/handoff.md`.
