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

**Current source candidate:** draft [PR #5](https://github.com/Syris-EkzD/WhiteTree-Realms/pull/5), based on accepted source `e17186277a957bf64bdb6290f6cc01c8f219c02d`. Use the exact current PR head and CI receipt recorded in the PR description; older candidate hashes and CI runs are historical only.

**CI evidence:** Use the latest successful workflow run attached to the exact current PR head. The independent reviewer must verify that the CI synthetic merge contains the exact reviewed candidate; do not reuse an earlier candidate's receipt.

**Not yet qualified:** independent cumulative review; actual browser form journey; SMTP provider delivery and secret provisioning; private Tailscale Serve Unix-socket proxy deployment and ACLs; AMP membership adapter and live whitelist confirmation; MixAuth/game identity binding; runtime deployment. The API origin is still unconfigured in the static frontend, and no production entrypoint is present. PR #5 remains draft. No merge, deployment, live email, AMP or Minecraft operations have occurred.

## M4 corrective updates (F01–F04)

### F01 — Eligibility authorization gate
Configured eligibility outcomes are persisted explicitly (`eligibility_status`, `eligibility_checked_at`, `eligibility_policy_revision`, `eligibility_generation`) in SQLite. Newly submitted `configured` requests start as `eligibility_status = 'pending'` and are excluded from `listReviewable()`, private detail approval controls, and `store.claim()` until eligibility succeeds. Each evaluation acquires a monotonically increasing database-backed `eligibility_generation` fencing token (`beginEligibilityEvaluation`) so superseded evaluations cannot record eligibility or authorize claims. Adapters must supply an explicit non-empty `policyRevision` (no implicit `default` fallback). Administrator approval independently revalidates configured eligibility, fails closed on missing/blank revisions, errors, timeouts, or non-boolean results, and rejects stale approval decisions when the server-side eligibility policy revision changes. `store.claim()` atomically enforces `eligibility_status = 'eligible'`, matching `eligibility_policy_revision`, and matching `eligibility_generation` in SQL. `manual_review` semantics remain unchanged.

### F03 — Startup interrupted-operation recovery
`service/request-service.mjs` provides the single-process composition root (`createRequestService`). On `start()`, it acquires kernel-managed exclusive cross-process database ownership via a Linux abstract namespace Unix socket derived from the canonical database path (released automatically by the kernel upon process termination, including `SIGKILL`, without PID-file reclamation or cross-process lock unlinking), opens `RequestStore`, runs `store.recoverInterrupted()` exactly once to transition any interrupted `applying` rows to `uncertain`, and only then binds the public and private HTTP listeners. Recovery is not invoked from the individual HTTP server factories, and uncertain rows are reconciled read-only without replaying mutations.

### F02 — Private administrator trust boundary (host-level enforcement proposal)
Loopback TCP (`127.0.0.1`) alone does not prevent another unprivileged local process on the host from spoofing `Tailscale-User-Login`. Adding another spoofable HTTP header does not resolve this boundary. `createRequestService` requires an explicit filesystem Unix domain socket path for `privateListen` (enforcing owner-only `0600` permissions) with no implicit loopback TCP fallback, and `createRequestServers` rejects non-Unix transport on `privateServer` unless a non-production test-only opt-in (`allowInsecureLoopbackTcpForTests`) is explicitly enabled (blocked when `NODE_ENV=production`).

**Proposed minimal host-level arrangement (not yet applied to live host):**
1. Run the request service under a dedicated unprivileged systemd user (e.g. `whitetree-realms`) with `RuntimeDirectory=whitetree-realms` (`RuntimeDirectoryMode=0700`) and bind `privateServer` exclusively to a Unix domain socket (`/run/whitetree-realms/admin.sock`, mode `0600`) with no private TCP loopback listener. `service/http.mjs` accepts Unix socket transport while retaining `tailscale-user-login`, exact `Origin`, `POST`, and expiring action-bound HMAC checks.
2. Expose the socket only through Tailscale Serve (`tailscale serve --bg unix:/run/whitetree-realms/admin.sock`, verified supported by `tailscale 1.98.9`; never Funnel). Because `tailscaled` runs as root on Linux systemd hosts, it can connect to the `0600` socket while non-root local processes (including game servers and AMP) are blocked by kernel filesystem permissions.
3. Rely on Tailscale Serve to terminate tailnet TLS, strip/overwrite any client-supplied `Tailscale-User-*` headers with the verified tailnet peer identity, and restrict access via tailnet ACLs to the owner's identity only.

**Deployment verification procedure (to execute during separate host qualification):**
1. Confirm `ss -lntp` shows no private TCP listener and `ss -lnx` shows `/run/whitetree-realms/admin.sock`.
2. Confirm `stat -c '%a %U:%G'` on `/run/whitetree-realms` and `/run/whitetree-realms/admin.sock` shows `700`/`600` owned by `whitetree-realms:whitetree-realms`.
3. Confirm an unprivileged local process cannot connect (`sudo -u nobody curl --unix-socket /run/whitetree-realms/admin.sock -H 'Tailscale-User-Login: <owner>' http://localhost/` fails with `EACCES`).
4. Confirm `tailscale serve status` maps only the private tailnet HTTPS origin to `unix:/run/whitetree-realms/admin.sock` with Funnel disabled.
5. Confirm a tailnet request with a spoofed `Tailscale-User-Login` header is overwritten by `tailscaled` and rejected (`403`) for non-owner peers.
6. Confirm same-origin `POST` with valid HMAC succeeds while `GET`, cross-origin, `Origin: null`, and expired-token requests return `405`/`403`.

### F04 — Change-size rationale
- **Why components are coupled:** Frontend policy (`src/request-policy.ts`, `src/request-form.ts`), OTP verification (`service/email-verification.mjs`), SQLite persistence (`service/request-store.mjs`), private review (`service/http.mjs`), and execution/lifecycle orchestration (`service/request-workflow.mjs`, `service/request-service.mjs`) share a single server-derived policy validation boundary and transactional request state machine. Splitting them across incomplete PRs would leave untestable or fail-open intermediate states.
- **Why no microservice or extra runtime dependencies:** Node 24's built-in `node:sqlite`, `node:http`, `node:crypto`, and `node:test` provide durable ACID state, separate listeners, HMAC/OTP primitives, and automated tests with zero additional runtime dependencies. A separate service or framework would add deployment, IPC, and maintenance overhead disproportionate to a friends-only community directory.
- **Deliberately deferred responsibilities:** Production entrypoint/config loading, live SMTP transport and secret provisioning, host-level Tailscale Serve + systemd Unix-socket deployment, live AMP membership adapter and offline-mode qualification, MixAuth/game identity binding, and live browser QA.
- **Proportionate architecture:** The public static directory on GitHub Pages remains completely decoupled from the optional self-hosted request service, with no public AMP exposure and minimal operational surface.

## M4 corrective continuation — 2026-12-14 PHT

**Owner-authorized assignment:** [PR #5 corrective continuation](https://github.com/Syris-EkzD/WhiteTree-Realms/pull/5#issuecomment-7700918117)  
**C02 scope clarification:** [minimal fail-closed socket-path rule](https://github.com/Syris-EkzD/WhiteTree-Realms/pull/5#issuecomment-7701257632)  
**Accepted base:** `e17186277a957bf64bdb6290f6cc01c8f219c02d`

### Corrective implementation

The code/test candidate is `02940429de258d01477a518bec030abcf07cbb01`, consisting of three coherent commits:

- `ca8dc37087872f3d4c0d07bf922a630fd4739ead` — reconcile persisted uncertain-operation targets.
- `2f08354798a3bd6f424f88eda721b52fac02561a` — refuse existing private socket paths.
- `02940429de258d01477a518bec030abcf07cbb01` — add focused regression coverage.

**C01 — Policy-independent historical reconciliation:** Once an operation has been validated and persisted, read-only reconciliation queries membership using the persisted realm, edition, username and reason. It no longer re-runs current public admission validation. Realm requestability being disabled, a realm becoming hidden/inactive, or email-verification policy changing cannot prevent inspection of the already-authorized operation. Reconciliation remains read-only: confirmed membership transitions uncertain to applied; absent or failed membership checks remain uncertain; the whitelist mutation is never replayed.

**C02 — Minimal private socket collision protection:** Startup refuses any existing filesystem path at the configured private Unix socket location and never unlinks it automatically. The error instructs the operator to confirm the owning service is stopped before manually removing a stale socket. No liveness probes, automatic reclamation, lock manager, retries or new dependencies were added. A focused regression test starts service A and attempts service B with a different database but the same private socket path; B must fail while A remains reachable. The SIGKILL recovery test now explicitly performs stale pathname cleanup after confirming the worker process exited.

### Source/test CI evidence

- **Code/test candidate:** `02940429de258d01477a518bec030abcf07cbb01`
- **GitHub Actions:** [run #49304059037](https://github.com/Syris-EkzD/WhiteTree-Realms/actions/runs/49304059037) — PASS.
- **CI synthetic merge:** `e275d21f343485dff9b43e6d542b2132feb32b51`.
- **Identity reconciliation:** all 19/19 changed-path blob SHAs matched between the candidate and CI synthetic merge.
- **Environment:** Node.js 24.15.0; `npm ci` installed 16 packages and reported 0 vulnerabilities; `npm test` passed 60/60 with 0 failures; TypeScript no-emit and Vite production build passed.

This CI receipt covers the exact code/test candidate above. The final PR head may be a documentation-only descendant; its exact head and latest CI/synthetic-merge evidence are recorded in the PR description and must be checked separately by the independent reviewer.

### Remaining qualification

No live browser journey, SMTP delivery/credentials, Tailscale Serve identity forwarding/ACLs, host filesystem permissions, AMP membership integration, MixAuth/game identity binding, or production runtime was exercised by this source/test CI. These remain separate NOT_RUN / unqualified gates. No deployment, merge, live email, AMP or Minecraft operation is authorized by this source correction.
