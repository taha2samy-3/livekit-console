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
