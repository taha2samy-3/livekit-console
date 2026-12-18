# LiveKit Console

A web console for a **self-hosted LiveKit** on Kubernetes, with **Keycloak (OIDC)** login, per-project
RBAC, audit, history from webhooks, and (later) an MCP server. The full plan is in [`doc/`](doc/README.md)
(Arabic), the build order in [`doc/16-roadmap.md`](doc/16-roadmap.md), and implementation decisions in
[`doc/CHANGELOG.md`](doc/CHANGELOG.md).

## Quick start

```bash
mise install          # Node 24 + pnpm (versions in mise.toml)
pnpm install
pnpm dev              # dev stack (Postgres, Keycloak, LiveKit) + migrations + server
```

| Service  | URL                      | Login                                         |
| -------- | ------------------------ | --------------------------------------------- |
| Console  | http://localhost:5173    | `viewer` / `operator` / `developer` / `admin` / `platform`, password `dev` |
| API      | http://localhost:3000    |                                               |
| Keycloak | http://localhost:58080   | `admin` / `admin`                             |
| LiveKit  | ws://127.0.0.1:7880      | `devkey` / see `deploy/dev/livekit.yaml`      |

All credentials in this repo are **local development fixtures only**.

## Layout

```
apps/server      Fastify API + jobs (ROLE=api|jobs|migrate), Drizzle, pg-boss
apps/web         React SPA (in progress)
packages/shared  zod schemas + the permission matrix shared by server and web
deploy/dev       docker compose stack, Keycloak realm, LiveKit config
doc/             plan, decisions, roadmap
```

## Checks

`pnpm lint && pnpm typecheck && pnpm test` locally; integration tests (Testcontainers) run in CI on every pull request.

CI runs in parallel jobs: lint/typecheck/unit, integration (core, ops), E2E (core, media, sip
with SIPp), Explorer performance (5M wide events), OTel export into a real Collector, the media
stack, and the Helm chart with both images. An owner-only `/test` comment runs the load test.

## Release

Push a tag `vX.Y.Z` (or `vX.Y.Z-rc.N` for a pre-release). The release workflow runs the full CI,
then publishes:

- images `ghcr.io/taha2samy-3/livekit-console-server` and `-web` (`X.Y.Z`, `X.Y`, `latest`;
  amd64 and arm64, with SBOM and provenance),
- the Helm chart `oci://ghcr.io/taha2samy-3/charts/livekit-console` (version `X.Y.Z`),
- a GitHub Release with the packaged chart.

```sh
helm install console oci://ghcr.io/taha2samy-3/charts/livekit-console --version X.Y.Z -f values.yaml
```
