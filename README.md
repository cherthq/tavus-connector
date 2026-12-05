# Tavus PAL on FaceTime

Connect a creator's existing Tavus PAL to a Chert FaceTime Video line.

Status: implementation in progress on `codex/tavus-facetime-pilot`. No production deployment or physical iPhone acceptance has been performed. See [PLAN.md](PLAN.md).

## Development

Node 22.12 or later and Postgres 16 are required for verification.

```sh
npm ci
npm run check
```

`npm run check` runs strict TypeScript checks, deterministic tests including an isolated Postgres cluster, and a production build. Set `TAVUS_TEST_POSTGRES_BIN` if Postgres binaries are outside standard locations. Tests require no provider credentials and do not create live conversations.

The control protocol and relay transport reuse the Nomi implementation pinned at `75b044756a02f0c7857e80ec71449a3a7d77f5a5`. The Tavus conversation pipeline and media bridge are implemented separately.

## Milestones

- Foundation: relay protocol and transport, encryption with binding-specific authenticated data, metadata-only logging, persistent records, atomic call admission, single-process database ownership, restart tests.
- Pending: onboarding, scoped Tavus authorization, full PAL media bridge, lifecycle integration, preproduction operator runbook and physical iPhone test.

Every verified milestone is committed and pushed to the feature branch. Production deployment remains disabled until explicitly requested.
