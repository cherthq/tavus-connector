<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/chert-logo-white.png">
    <img src="assets/chert-logo.png" alt="Chert" width="320">
  </picture>
</p>
<p align="center"><sub><b>Tavus connected</b> · your Tavus PAL on FaceTime</sub></p>

# Tavus PAL on FaceTime

A hosted connector that lets a verified creator call an existing Tavus PAL from FaceTime Video. Chert supplies the Apple line and transport; Tavus supplies the PAL's face, voice, perception, turn-taking, and optional memory.

**Status: deployed to production with calling disabled.** Open [Tavus PAL on FaceTime](https://connector-production-cade9d27.up.railway.app). The connector and Chert's companion authorization routes are live, and the anonymous sign-in handoff has been verified. Physical iPhone acceptance remains deferred. See [HANDOFF.md](HANDOFF.md) and [PLAN.md](PLAN.md).

## What this repository is for

A creator already has a PAL in Tavus. This connector puts that same PAL on a real FaceTime line, so the creator opens the FaceTime app on an iPhone and talks to the PAL face to face. Nothing about the PAL is rebuilt: Tavus keeps its face, voice, knowledge, turn-taking and memory, and the connector only carries audio and video between the FaceTime call and the PAL's Tavus conversation.

This repository holds the whole hosted service: the setup pages, the scoped Chert sign-in, the call journal that admits, reconciles and cleans up each paid conversation, and the per-call media worker that bridges the call to Tavus.

## Set up your PAL

You need a Tavus account with a PAL that has a face, and an iPhone with FaceTime.

1. **Connect Chert.** Open the connector page and choose **Connect Chert**. Sign in or create a Chert account, verify your phone, and pick the line your PAL will answer on. A trial line works, with its limits shown. You never paste a Chert project key.
2. **Connect Tavus.** In PAL Maker, create an API key named Chert and paste it once. The connector checks it, stores it encrypted, and lists your PALs.
3. **Choose your PAL.** Pick one PAL with a face. If a PAL has no face yet, add one in PAL Maker and choose **Refresh**. You can let the PAL remember you across calls with Tavus memory.
4. **FaceTime your PAL.** Tap **FaceTime [PAL name]** on your iPhone, choose **Save contact**, or scan the QR code from a computer. Calls are accepted from your verified phone only.

The ready page shows your Chert line and remaining minutes. Tavus bills conversation usage to your connected Tavus account. **Change PAL**, **Replace Tavus key** and **Disconnect** are on the same page; Disconnect ends any active call and removes the saved Tavus key, and your PAL stays in Tavus.

During the pilot, new connections are open to invited Chert projects, and calling stays off until device acceptance passes.

## Architecture

- TypeScript/Hono serves the three-step onboarding flow, signed setup sessions, CSRF-protected actions, local QR/vCard actions, and unchanged rich-link assets.
- Chert's Tavus-specific authorization gateway grants only the approved project, line and verified caller. It never asks for a Chert project key. The companion changes live on `cherthq/facetime`, branch `codex/tavus-connector-auth`.
- Postgres journals call creation, decisions, cancellation, and cleanup. Credentials and replayable decisions are encrypted with AES-256-GCM and record/field-specific authenticated data. A session-level advisory lock prevents overlapping service instances.
- A per-call Python process bridges raw audio/video between a private Tavus Daily conversation and a call-scoped LiveKit room. It joins Daily only after Chert reports `bridge_ready`, preserving the opening greeting. There is no substitute speech model or avatar-only integration.
- Signed Tavus callbacks retain only safe metadata and event digests. Logs allow only explicit identifiers, reason codes and timings. Conversation media/transcripts are not retained by this connector.

The Chert relay protocol/transport and sealing design derive from the Nomi reference at `75b044756a02f0c7857e80ec71449a3a7d77f5a5`. The Tavus adapter, media worker and durable call lifecycle are separate.

## Local verification

Node 22.12+ and Postgres 16 are required. Python 3.11+ is required for the media worker.

```sh
npm ci --ignore-scripts
npm run check
npm run smoke:local
python3 -m venv .venv
.venv/bin/pip install -r media-worker/requirements.txt
.venv/bin/python -m unittest discover -s media-worker -p 'test_*.py'
.venv/bin/python media-worker/smoke.py
```

`npm run check` runs strict TypeScript checking, deterministic tests, a disposable real Postgres cluster, and the build. Set `TAVUS_TEST_POSTGRES_BIN` if Postgres binaries are outside standard locations. Missing Postgres fails verification; it does not silently skip database tests. Tests use synthetic identities and no provider credentials.

Preview all onboarding/recovery states with `npm run preview`, then open the printed loopback URL with `?state=start`, `signin`, `key`, `empty`, `single`, `multiple`, `missing`, `ready`, `busy`, `allowance`, `disconnecting`, or `disconnected`. This synthetic gallery cannot connect accounts or start calls.

## Container

The Dockerfile uses Debian Trixie and validates native SDK imports, media formats and teardown during the build. Bookworm's ARM64 runtime cannot load the pinned Daily wheel; do not change the base image without rerunning native checks. Both Linux ARM64 and AMD64 were verified.

```sh
docker build --platform linux/amd64 -t tavus-connector:pilot .
docker run --rm --platform linux/amd64 --network none --read-only --tmpfs /tmp \
  tavus-connector:pilot .venv/bin/python media-worker/smoke.py
```

See [media-worker/README.md](media-worker/README.md) for media contracts and both-architecture verification commands.

## Runtime configuration

Copy `.env.example` to an untracked `.env` and fill it using the deployment's secret store. Never put values in chat, source control, URLs, logs or command arguments.

| Setting | Purpose |
| --- | --- |
| `PUBLIC_ORIGIN` | Public HTTPS connector origin; used for canonical metadata and callbacks |
| `CHERT_ORIGIN` | Matching control plane with the Tavus authorization extension |
| `CHERT_RELAY_ORIGIN` | Relay serving that same control plane and real test Apple worker |
| `CHERT_TAVUS_CLIENT_SECRET` | Shared client authentication secret, at least 32 characters |
| `DATABASE_URL` | Dedicated Postgres database with a migration-capable owner role |
| `SEAL_KEY` | Stable base64 encoding of 32 random bytes; retain securely for restart/decryption |
| `LIVEKIT_URL`, `LIVEKIT_API_KEY`, `LIVEKIT_API_SECRET` | Configured LiveKit project, with the host allowed by Chert's project configuration |
| `PILOT_PROJECT_IDS` | Comma-separated invited Chert project UUIDs; empty denies all new connections |
| `CALLS_ENABLED` | Defaults to `false`; set `true` only for a prepared pilot |
| `MAX_CALL_SECONDS` | Pilot backstop, defaults to 300 seconds, also capped by allowance and relay lifetime |
| `MEDIA_PYTHON`, `MEDIA_SCRIPT` | Python environment and worker entry point |

The companion control plane also needs its migration, `CHERT_TAVUS_SIGNUP_ENABLED=1`, `CHERT_TAVUS_ORIGIN`, `CHERT_TAVUS_CONNECTOR_ORIGIN`, and the matching client secret. Existing control-plane identity/phone-verification configuration must work in that environment. Connector deployment does not deploy the companion control plane automatically.

Use one service replica with no rollout overlap. Startup refuses a second database holder. Initial startup creates additive connector tables/indexes with RLS and no public/browser-role access. Keep its database isolated from unrelated applications.

```sh
npm run build
node --env-file=.env dist/src/main.js
npm run smoke -- https://your-staging-origin.example
```

The smoke only fetches health/readiness, public metadata and original assets. It never starts onboarding or a conversation. `npm run status` reads aggregate call counts/minutes from `DATABASE_URL`; it prints no account identities or conversations.

## Call and recovery guarantees

- Signup, page views, previews and QR generation never create a Tavus conversation.
- Admission rechecks saved scope, verified caller, video eligibility and allowance. Calls are owner-only during the pilot.
- Call IDs and one-active-call-per-binding constraints prevent duplicate paid sessions across restarts. Cancellation is journaled even before admission finishes.
- A lost create response is ambiguous. Reconciliation searches all conversation pages by the persisted opaque name. No automatic replacement conversation is created while the outcome is unknown. If a provider cannot identify the result, the binding remains blocked for operator reconciliation.
- A setup change cannot switch PAL or key during an active/unresolved call. Returning sign-in requires fresh Chert phone proof and possession of the existing connector credential before adopting its binding.
- Disconnect blocks new work immediately, clears pending setup credentials, and stops active sessions. The UI remains **Disconnecting** while cleanup is pending. Encrypted cleanup credentials are retained only until terminal state is confirmed; then the grant is revoked and saved credentials are removed.
- Chert shutdown being queued is not proof of completion. Cleanup uses a scope-limited endpoint that can finish only already-owned calls even after grant revocation. Tavus shutdown is confirmed by status or a signed `system.shutdown` callback.
- Provider errors leave durable cleanup records and are retried. Provider duration/absence limits are backstops, not evidence that billing stopped.

## Pilot boundaries

The current Chert runtime supports one active connector per project. Multiple eligible lines can be selected in an otherwise free project; a project with another active connector is rejected without displacing it. Supporting simultaneous connectors on different lines in one project needs a separate change to the existing project-scoped routing/ownership contract.

The media bridge has passed offline native SDK and container checks, not live FaceTime interoperability. Production calling remains disabled until device acceptance. Cold-start preparation must fit the relay's actual deadline. Codec negotiation, opening greeting, lip sync, camera perception, interruptions, enabled PAL memory, iMessage preview, and actual provider billing cessation remain physical-device acceptance gates.

## Rollback

Disable new pilot admissions, stop/drain the single service, and keep cleanup running until every call has provider-confirmed terminal state. Then restore a compatible prior image. Do not erase the database, seal key or pending cleanup credentials to roll back. The companion migration is additive and preserves Nomi behavior; do not drop grant/cleanup tables while calls or bindings remain.
