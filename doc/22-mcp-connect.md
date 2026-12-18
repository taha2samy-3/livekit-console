# 22 — Connecting Claude or an IDE to the Console MCP server

The Console serves an MCP server at `https://<console>/mcp` (Streamable HTTP, stateless). It is
the same Service Layer as the REST API: same roles, same project scope, and every tool call is
audited with `via = mcp` (doc/10).

## 1. Turn it on
| Where | Setting |
|---|---|
| Deployment (env / Helm) | `MCP_ENABLED=true`, and `MCP_WRITE_ENABLED=true` for write tools |
| Platform → MCP (`PUT /api/v1/platform/mcp`) | `enabled`, `writeEnabled`: runtime kill switches, can only turn off what the env allows |
| Project → Settings | `mcp.allowed`, `mcp.writeAllowed` (both default `true`) |

## 2. Keycloak
- Client `livekit-console-mcp`: public client, PKCE, standard flow; redirect URIs of your MCP clients
  (e.g. `http://localhost:*` for Claude Code / IDEs).
- An audience mapper adding `livekit-console-api` to the access token (the Console rejects any
  other audience: no token passthrough).
- The same client roles and `/projects/<slug>` groups as the web Console.

The Console publishes `/.well-known/oauth-protected-resource` (RFC 9728), so MCP clients find
Keycloak by themselves after the first `401`.

## 3. Clients
**Claude Code**
```bash
claude mcp add --transport http livekit-console https://console.example.com/mcp
```
Run `/mcp` in Claude Code to sign in through Keycloak.

**Any client with a static token (scripts, CI)**: get an access token for `livekit-console-mcp`
and send `Authorization: Bearer <token>` on every POST. Tokens live 5 minutes.

**MCP Inspector**
```bash
npx @modelcontextprotocol/inspector
# Transport: Streamable HTTP, URL: https://console.example.com/mcp
```

## 4. What you get
- Read tools for everyone with the matching permission (rooms, sessions, egress, SIP, agents,
  health, audit, wide events).
- Write tools (`create_room`, `end_room`, `mute_track`, `remove_participant`,
  `update_participant_permissions`, `start_egress` from a preset, `stop_egress`, `dispatch_agent`,
  `make_outbound_call`, `transfer_call`) only for roles that hold the permission. A viewer gets no
  write tool in the list at all.
- `project` is optional when you belong to one project.
- Limits: 60 calls/min per user, 5/min for destructive tools.
- Never exposed: LiveKit tokens, SIP trunk/rule writes, storage targets, connections, deleting
  recordings, secret values.

## 5. Example prompts
- "Who is in room ticket-4821?"
- "Mute the microphone of the caller in ticket-4821."
- "Which SIP calls failed in the last hour, and why?"
- "Group today's aborted connections by kind."
