# M1 implementation handoff — 2026-12-14 PHT

Owner authorized M1 development and optional Codex usage. M0: public repo `Syris-EkzD/WhiteTree-Realms`, static Vite/TypeScript/CSS, `realms.ekzd.me`, existing Discord, friends-only gameplay, two listed worlds. Owner reported setting up the domain; DNS ownership and records are not independently verified.

The repository is now provisioned. [Issue #1](https://github.com/Syris-EkzD/WhiteTree-Realms/issues/1) tracks integration from baseline `bfab8d13468d9d10cde4f9e730987b93dff2f73a`. The draft PR records candidate-specific checks and limitations.

## Original S00 source preparation

- Initial responsive directory, central typed registry, provisional Java status adapter, aggregate counts, joining information, Discord placeholder, original simple woodland artwork, and manual Pages workflow.
- Node's built-in test runner used instead of adding Vitest; no additional testing dependency. Node 24.15.0 is the target (existing WhiteTree convention); original local execution used Node 22.16.0 and TypeScript 5.8.3. Vite 8.4.2 selected from published package metadata; installation and build not verified.
- No automatic deployment before acceptance. No changes to AMP, Playit, Discord, DNS, or remote GitHub resources. No repository creation or Codex execution capability was available during original preparation.
- The registry leaves public endpoints and the Discord invite unset. PookieBear version is last recorded in the handoff, not a live observation. Arcane edition and version remain unknown. Whitelist is intended policy, not a verified runtime fact.

## Historical S00 evidence

| Check | Provenance | Execution | Boundary | Outcome |
|---|---|---|---|---|
| `npm run typecheck` | EXECUTED | RAN, S00 local | Node 22.16.0 / tsc 5.8.3 | PASS |
| `npm test` | EXECUTED | RAN, S00 local | Compiled TS, mocked provider, 10 cases | PASS |
| npm registry access | EXECUTED | RAN, S00 local | npm registry DNS | FAIL (EAI_AGAIN) |
| Vite production build, lockfile, CI | N/A | BLOCKED | Dependencies unavailable, repo absent | INCONCLUSIVE |
| Browser verification | EXECUTED (attempt) | BLOCKED | Chromium administrator navigation policy | INCONCLUSIVE |
| Live Minecraft and CORS | N/A | BLOCKED | Public Java endpoints not supplied | INCONCLUSIVE |
| Discord, AMP, whitelist, Pages, DNS | N/A | NOT_RUN | Operational acceptance outside this package | INCONCLUSIVE |

The original ZIP predates the repository baseline. Its SHA-256 is `dbf4c99c2c5154e3ba3c3bdec22b8380694ff4d92d97d18a1bbff3f60f039c43`. No independent review or formal acceptance has occurred.

## Next action

1. Review the integrated source, dependency lockfile and Node 24.15.0 verification receipts. Require passing CI before source acceptance.
2. Review browser evidence for desktop and mobile layouts, keyboard focus, links and failures. Once public addresses are confirmed, test the real Java endpoints through the provider with browser CORS, cache and failure handling. Validate owner-approved public connection details and whitelist policy before adding the registry values. Avoid collecting secrets in chat or repository.
3. Obtain owner acceptance for M1. Configure AMP Discord notifications under M2; deploy and configure DNS only at the authorized M3 boundary. Do not represent this source package as a published or accepted site.

References: WhiteTree Archives development workflow, WT-ENG 1.1, WT-QA 1.0, Armory lean engineering; https://mcstatus.io/docs; https://www.minecraft.net/en-us/usage-guidelines; GitHub Pages custom domain documentation linked in README.
