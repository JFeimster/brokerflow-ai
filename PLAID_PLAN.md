# Distilled Connect — Phase 00–01 (incomplete Sandbox foundation)

> **Workspace relocation, December 15, 2026:** The checkout is now `C:\Users\jason\OneDrive\Desktop\Sites\brokerflow-ai`. The single Sandbox environment file is `%LOCALAPPDATA%\DistilledConnect\sandbox.env`, outside OneDrive. Both `npm run preview:connect` and `npm run test:plaid:sandbox` load that file through `scripts/distilled-connect-run.js`. Earlier instructions below referring to a checkout-local `.env` describe the pre-relocation setup and are superseded. Encrypted local vault files live under `%LOCALAPPDATA%\DistilledConnect\vault`; `node_modules` is a junction to `%LOCALAPPDATA%\DistilledConnect\node_modules`. In PowerShell set `$env:DISTILLED_CONNECT_ENABLED='true'` and `$env:DISTILLED_CONNECT_SYNTHETIC_ONLY='true'` before either command.

## Goal
Shared financial connectivity for financial document acquisition and funding application completion. Plaid workflow `wf_78832a23a639c1ca`. This is local development only; do not push or deploy.

## Ownership and scope
BrokerFlow is the recommended initial backend owner: it has a Node/Vercel runtime, workspace-scoped workflow access checks (`lib/mcp/context.js`, `lib/workflows/rpc.js`), and existing workflow migrations. Moonshine Capital Portal owns borrower-facing intake and Notion Funding Leads, PCC owns partner operations and link policy, and Funding for ANY Reason owns acquisition and attribution. Existing authorization is not applicant authorization. No authenticated borrower session bridge, restricted vault or document storage policy is proven here; keep all new functions off HTTP routes until these exist. The existing `platform-core` database includes organizational membership and BrokerFlow document-request structures, but no banking vault/storage policies were established by this review. No migrations were made.

Only Statements is integrated in the Sandbox adapter. Other future adapters include Identity, Transactions, Assets, Balance, Income, Liabilities, Enrich and optional Auth and Identity Verification. Plaid Check must have a distinct approved purpose and regulated access boundary. Do not confuse original institution statement PDFs with generated Assets reports. Sandbox PDFs are synthetic fixtures. Link uses Statements as its only product; its request requires a date window (STMT-002/003). A live flow would require fallback for unsupported institutions (STMT-003). Required products and statement windows affect coverage and pricing; production use is outside this batch.

## Security / cost constraints
- Sandbox only, both explicit flags on, explicit environment `sandbox`, production Vercel/Node environment rejected, fixed SDK sandbox endpoint (GUIDE-001/002/003/004). No live data or paid calls.
- Service accepts a trusted server session, checks expiry, scope, purpose, tenant and synthetic status through an injected authorization contract. The injection point does not authenticate users by itself; actor/session binding, revocation, replay controls and persistent purpose-scoped consent remain implementation dependencies.
- A trusted vault must encrypt access tokens and documents, bind connections and references to organization and session, enforce access and retention, and persist token exchange atomically. No such implementation or live storage is included. No public routes, logging, or external submissions are included.
- Implement one-time public token handling, atomic idempotency and recovery, and bounded authenticated retrieval before exposing any route. Retrieve only the chosen account and three consecutive monthly PDFs; validate content hash and PDF header (STMT-001). Treat hash encoding as unverified against real Sandbox responses.
- `DISTILLED_CONNECT_ENABLED=true`, `DISTILLED_CONNECT_SYNTHETIC_ONLY=true`, `PLAID_ENV=sandbox` are all required. They do not themselves prove inputs are synthetic; trusted authentication and synthetic fixture provisioning are required.

## Human tasks and dependencies
| Task | Why | State |
|---|---|---|
| Establish Sandbox CLI authentication and select intended Plaid team | Run synthetic API tests without exposing keys | verified |
| Provide approved applicant-session and authorization contract | Prevent cross-applicant access | needs_design |
| Design encrypted token/document vault, lifecycle and local-only test storage | Persist safely and enforce retention | needs_design |
| Verify Sandbox hash format and three-month institution fixture | Complete synthetic statement retrieval | verified |
| Confirm exact product access, client ownership, agreements, pricing, trial status and permissions before any live work | Dashboard access is not commercial authorization | future_only |
| Evaluate dependency audit findings before deployment | Compatible dependency updates applied; re-audit before deployment | verified |

No production access requests, external infrastructure changes, paid operations, actual applicant data or deployment are authorized.

## Implementation checklist
- [x] Sandbox-only SDK adapter, provider interface and explicit switches.
- [x] Session, purpose/consent and restricted vault interfaces with injectable authorization.
- [x] Per-account consecutive-month statement selection and integrity guard, mocked tests.
- [ ] Real authenticated applicant binding, persistent consent and partner requirement registry.
- [ ] Encrypted durable token/document storage, access policies, idempotency and recovery.
- [ ] Safe browser Link, OAuth configuration, account selection, fallback and end-to-end Sandbox demonstration.
- [x] Confirm actual SDK response/hash representation with Sandbox.

## Acceptance
Phase 01B: real Plaid Sandbox fixture creation, token exchange, statement listing, three PDF downloads and Item cleanup succeeded. This bypassed Link; it does not establish a working browser Link journey or a production-ready vault. Plaid product support may vary by institution and date.

### Phase 01B — actual Sandbox verification
The explicit command `npm run test:plaid:sandbox` uses Plaid's `/sandbox/public_token/create` against First Platypus Bank (`ins_109508`) with Statements and a six-month window, exchanges the resulting token, lists statements, downloads up to three consecutive monthly PDFs from one account, verifies the PDF signature, EOF marker and SHA-256 header, and removes the synthetic Item. It stores tokens and document bytes only in memory. It bypasses the Link UI as Plaid recommends for automated Sandbox testing. It is opt-in and must not run against live credentials or actual borrowers. On December 15, 2026, the selected account returned seven statement entries; three distinct PDFs for October, November and December 2026 passed these checks and the Sandbox Item was removed. The test confirms PDF structure markers and checksum, not a full independent PDF rendering or content audit.

Configure the Sandbox `.env` via `plaid keys write --env sandbox --gitignore` after selecting the intended team, without printing credentials. The official CLI was installed in Ubuntu on WSL, using Homebrew; the Individual account was selected for Sandbox testing only. CLI login defaulted to Production, and was explicitly switched to Sandbox before writing credentials and executing tests. Its chmod operation failed on the Windows-mounted file; the `.env` was written with Sandbox settings and Windows ACLs restricted it to the current user and SYSTEM. In PowerShell in this checkout, explicitly opt in for the current shell with `$env:DISTILLED_CONNECT_ENABLED='true'` and `$env:DISTILLED_CONNECT_SYNTHETIC_ONLY='true'`, then run `npm run test:plaid:sandbox`. `.env` is ignored; never commit it or paste secrets into chat. A missing `.env` prevents execution. SDK failures are deliberately redacted; inspect only the safe error code and stage.

Dependency audit before remediation identified transitive packages under `@modelcontextprotocol/sdk`: `@hono/node-server` 2.1.5 (moderate path parsing and WebSocket issues), `hono` 4.13.13 (moderate routing and validation issues), `body-parser` 2.3.0 (high compressed-body denial of service), `fast-uri` 3.1.8 (moderate URI parsing issues), and `cross-spawn` 7.0.6 (critical Windows command injection under vulnerable call conditions). `cross-spawn` is also used by the development `serve` chain. These are dependency advisories; exploitability in BrokerFlow's deployed routes was not established. Narrow lockfile updates within dependency ranges moved them respectively to 2.1.13, 4.13.27, 2.4.0, 3.1.9 and 7.1.2. `npm audit --omit=dev` then reported zero known vulnerabilities. Full tests and build must still pass.

## How to test
From the repository, install dependencies with `npm ci`, then run `node --test tests/distilled-connect.test.js` and `npm run build` for mock checks. The separate opt-in Sandbox integration command is documented above. There is no local preview of a working browser bank-link journey in this batch.

## Decisions made
BrokerFlow is the recommended initial backend owner; the portal remains the borrower-facing candidate. Separate deployment is deferred. These are architecture recommendations, not authorization to deploy. The user requested Sandbox only and no paid activation or infrastructure modification.

## Open questions
- Which Plaid client will own any eventual live use? The Individual account was selected solely for Sandbox tests.
- How will portal applicant identity and consent be proven to BrokerFlow without relying on public referral parameters or self-asserted session fields?
- Which scoped storage and cryptographic key boundary will hold connection secrets and original PDFs?
- What are production institution coverage, supported date ranges and contracted terms? Sandbox checksum and three periods were verified only for the selected fixture.

## Maintenance
Before modifying Plaid code, consult `build_guidance`; run `build_check_acceptance` after changes. Acceptance applies only to checked code. Review product configuration and explicitly authorize live usage separately.

## Phase 01C — local browser preview

Start PowerShell in this checkout, set `$env:DISTILLED_CONNECT_ENABLED='true'` and `$env:DISTILLED_CONNECT_SYNTHETIC_ONLY='true'`, and run `npm run preview:connect`. Open `http://127.0.0.1:4173`. Use the synthetic consent checkbox, select First Platypus Bank (not an OAuth variant), and sign in with `user_good` / `pass_good`. Select the checking account and retrieve statements. Browser Link, exchange and three downloads were exercised using the real Plaid Sandbox API on December 15, 2026. A later UI change displaying available periods and a configurable count was built and unit-tested but the full browser journey was not repeated after that change. The default partner requirement is three; the local-only `DISTILLED_CONNECT_REQUIRED_STATEMENTS` supports integers 1–3.

Sessions are per-browser bearer cookies, expire after 30 minutes, and are revoked on disconnect. The local vault encrypts each connection and PDF with an ephemeral AES-256-GCM process key; encrypted files use an isolated temporary directory. This is local demonstration storage, not a multi-user or production-grade vault. Clean disconnect removes the Sandbox Item and encrypted files; an abrupt process termination may leave encrypted files or an orphan synthetic Item. Expiration denies access immediately and periodic cleanup follows. Manual upload is deferred.

Available-statement selection includes the most recent statement months. The alternate selection excludes the current calendar month; it is not a reliable determination that an institution's statement cycle is complete. Original Sandbox fixture PDFs are distinguishable from generated asset reports, but the result is synthetic. OAuth redirect registration is absent; OAuth and update-mode recovery are not verified. Link shows generic fallback copy for failed or unsupported institutions. No production configuration or data is authorized.

Security validation: 200 repository tests and the build passed; `npm audit --omit=dev` reports zero findings. HTTP checks returned 401 for no session, 403 for a foreign Origin and 400 for missing consent; unit tests cover expiry, authorization, environment gates and cross-session vault access. A short-lived Sandbox Link token appeared in browser automation accessibility output; avoid exposing any token in future logs and use a newly created Sandbox Link session. No Production secret or persistent access token was printed. Plaid's complete integration acceptance check remains failed: OAuth, recovery and multiple-persona acceptance remain unverified, and token output must be prevented.
