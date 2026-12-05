# Tavus pilot handoff

## Deployment status

On December 5, 2026, the owner subsequently authorized production deployment after Anish's six fixes were merged into `main`. The connector is now deployed; physical iPhone testing remains deferred and `CALLS_ENABLED=false`.

- Public URL: https://connector-production-cade9d27.up.railway.app
- Deployed source: `48680fac4aafbddbb328c1358fcf1ab52568f039` on `main`; GitHub Actions run `47542569863` passed.
- Railway project: `chert-tavus-connector` (`b4e9a707-565f-4e74-9ba6-4f3807a3c338`), environment `production` (`22c9bd16-43fb-4c39-9c26-eb34657b11e5`).
- Connector service: `cd41ef31-065c-4759-b15b-1dea682a58c3`; successful deployment `5bd2d6ca-125c-49c8-8b49-4cfe525570db`.
- Dedicated Postgres service: `6b90f90d-0ab7-4a82-bf73-a00d16cce75a`. The connector initialized its own new database, separately from the Chert authorization migration below.
- One replica, `/ready` health check, zero configured deployment overlap, 30-second shutdown grace. Before future deployments, stop/drain the previous instance: the database lease forbids two holders, even during a replacement's startup.
- Independent seal and Tavus client secrets are stored in Railway variables. Existing Chert media configuration was reused; no secrets were committed.
- Public `/health`, `/ready`, homepage metadata and byte-identical original assets passed the read-only smoke.
- Chert companion production deployment: `dpl_3d8d4VQ5ziJ6WgpKTxBGFekVhKGn`, source `b78a3afe9e26fd5534a426afce4c16d04cec5914`, at `https://app.chert.dev`. The integration branch is `codex/tavus-production-auth` in `cherthq/facetime`; it includes current main plus the scoped authorization and Next.js patch.
- Chert migration ledger/source version: `20261205170220_tavus_connector_grants`. Four Tavus-specific production settings were configured; existing Nomi settings were preserved.
- Anonymous production handoff passed: connector `/setup/start` returned 200 and its scoped Chert `/connect/tavus` link returned 200. This used no account, phone message, Tavus key or provider call. Synthetic setup/login records were removed afterward. Parameterized Nomi sign-in and Chert health remained healthy; both connector client routes reject unauthenticated requests.
- Chert rollback deployment: `dpl_p1vcH53L2yNvkmkURT7YD8NtYT48`. Keep the additive schema on rollback; disable Tavus signup first. The deployment-only build override did not change the project's default ignore command.

Implementation branches and companion source:

- `cherthq/tavus-connector`: `codex/tavus-facetime-pilot`
- `cherthq/facetime`: `codex/tavus-connector-auth`

Foundation `b6412f3`, main implementation `d6a6a71`, CI runner correction `1a9d2be`, and media pacing/discovery `864a56f` were pushed with remote SHAs verified. Companion authorization milestone `059a606` was also pushed and verified. Subsequent implementation commits and their checks are recorded in Git history. Pushes are not evidence of deployment or device acceptance.

## Completed implementation

Three-step Chert/Tavus/PAL onboarding, full user-PAL pagination, encrypted credentials, scoped grants, returning-owner adoption, missing-face/invalid-key/line recovery, optional memory tags, local FaceTime/QR/vCard actions, original digest-cached artwork, signed callbacks, persistent call admission and cleanup, and Daily/LiveKit raw media bridging.

The companion authorization extension implements dedicated-line phone proof and shared trial onboarding, selected-line scoping, Nomi-compatible grant isolation, relay admission checks, revocation, and post-revocation cleanup-only access. Its underlying one-active-connector-per-project rule is preserved; occupied projects are not taken over.

## Verification evidence

The following checks were completed before testing was deferred. GitHub Actions run [47488643280](https://github.com/cherthq/tavus-connector/actions/runs/47488643280) passed for implementation commit `b0a24607a2da98542a3308fdcee90888b6c59bb8`: Node 22, Node 24, and media/Docker jobs. Companion implementation and handoff are committed at `5a33251d89263fcade91ee2033ca190ca7f3b469`.

- `npm run check`: 111 tests pass, plus TypeScript and build. Includes deterministic call/setup/provider/web/relay tests and real Postgres persistence/locking/credential tests.
- `npm run smoke:local`: real service startup/shutdown against disposable Postgres, public health/readiness/metadata/assets, no bindings or calls created.
- Native Daily 0.38.0 / LiveKit 1.3.0 imports, raw frame formats and teardown tested offline.
- Linux ARM64 and AMD64 Trixie images passed native smoke and nine Python tests, including non-root, network-disabled, read-only runs.
- Browser review: 48 connector state/viewport/theme combinations and 16 Chert authorization combinations, with no horizontal overflow, broken images or script errors. Desktop connector page height remained bounded.
- Asset dimensions are 894 x 644; repository image bytes are unchanged.
- No live account/Apple call has been used as substitute for the pending device test.

## Remaining setup before the iPhone test

1. Choose the isolated device-test environment, or explicitly use the deployed owner-only pilot. The production connector and Chert authorization dependency are deployed; that does not establish live-media acceptance.
2. Assign an eligible real Apple test line and worker to the selected unused project in that environment. An unused user-owned project was identified read-only, but no line was assigned or moved.
3. For an isolated test environment, configure its database, seal key, LiveKit room host/credentials, relay origin and invited project ID. In either environment, verify project host allowlisting and that the relay and Apple worker use the same control plane.
4. Run the read-only service smoke and verify no unresolved cleanup records. Enable calls for that invited project only.
5. The creator completes Chert phone verification and enters the Tavus key into the HTTPS setup form, then selects a PAL with a face. Credentials must not be pasted into chat.

## Physical iPhone acceptance script

| Action | Required observation |
| --- | --- |
| Open setup and its iMessage link preview | Correct original preview, no Tavus room created |
| FaceTime button, desktop QR, saved contact | Each reaches the same selected Chert line from the verified iPhone |
| First cold call, then warm call | Correct PAL, opening greeting intact, two-way audio and PAL video |
| Ask a PAL-specific question | Existing PAL behavior/knowledge preserved |
| Interrupt mid-answer | PAL stops/responds without echo or duplicated voice |
| Show an object; camera off/on; switch camera | Perception works when enabled; camera-off call continues without stale frames |
| Second call with memory enabled | Same owner's context recalled; another owner has a distinct memory identity |
| Hang up from iPhone, then from provider side | Chert terminal, Tavus ended, room/worker released, usage stops |
| Cancel while connecting; network loss; allowance expiry; disconnect | No duplicate paid session, no stranded room, clear recovery action |
| Restart while call or cleanup is pending | No replacement create until reconciliation, cleanup resumes |

Record commit SHAs/image digest, environment, device model/iOS version, offer-to-answer/first-audio/first-video times, lip-sync offset, interruption recovery, provider terminal timestamps, and connected minutes. Retain metadata only, without call content, raw media, phone numbers or credentials. Set numerical latency/quality targets from the first device baseline before expanding the pilot.

The companion control-plane dependency tree still reports five production dependency advisories (cross-spawn, DOMPurify, ws, Zod, fast-uri), outside this connector change. Next.js was patched separately to 16.4.5; the remaining advisories require applicability/remediation review before security clearance. This connector's own npm production audit is clean.

Do not mark production-ready until this device evidence passes and all unresolved call/cleanup records are cleared through provider verification.
