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


## M4 configurable whitelist enrollment — 2026-12-14 PHT

The owner approved independent per-realm settings for applicant email verification and access approval. [Issue #4](https://github.com/Syris-EkzD/WhiteTree-Realms/issues/4) is the authoritative contract.

- `emailVerification`: `disabled` or `required`.
- `approvalMode`: `manual` or `automatic`.
- `eligibilityMode`: `manual_review` (administrator review is the eligibility gate) or `configured` (backend eligibility adapter runs before either approval mode).
- Initial Arcane Homestead Lite posture: email verification disabled, manual approval, administrator review for eligibility. PookieBear remains excluded from requests.
- Email-disabled requests do not collect or persist applicant email. Required verification uses a six-digit one-time code, HMAC-protected storage, 10-minute expiry, five attempts, 60-second resend cooldown and three sends per request. The runtime supplies a minimum-32-byte `verificationSecret`; no provider credentials are committed.
- Manual requests enter the private administrator queue only after any required email verification. Automatic requests require both configured server-side eligibility and trusted Minecraft identity-binding adapters. Email ownership or a submitted username alone never grants game access. Automatic mode fails closed if adapters are absent.
- SQLite migration preserves existing records. Pending expiry remains 24 hours and terminal retention remains 30 days from final transition.

**Current source candidate:** draft [PR #5](https://github.com/Syris-EkzD/WhiteTree-Realms/pull/5), head `3654323c0d423ba843fa99763e7088ad003ad3f3`, based on accepted source `e17186277a957bf64bdb6290f6cc01c8f219c02d`.

**CI evidence:** [run #49155965453](https://github.com/Syris-EkzD/WhiteTree-Realms/actions/runs/49155965453), Node 24.15.0, `npm ci`, 38/38 tests, `npm run build` including TypeScript no-emit and Vite production build. S00 compared all 15 changed-path blob SHAs between the candidate and CI synthetic merge `523b9f192eb90c0f8f375c0fcccc1ff8dad0bbd2`; all 15 matched.

**Not yet qualified:** independent cumulative review; actual browser form journey; SMTP provider delivery and secret provisioning; private Tailscale Serve identity forwarding; AMP membership adapter and live whitelist confirmation; MixAuth/game identity binding; runtime deployment. The API origin is still unconfigured in the static frontend, and no production entrypoint is present. PR #5 remains draft. No merge, deployment, live email, AMP or Minecraft operations have occurred.
