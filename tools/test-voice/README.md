# LiveKit Test Voice (Next.js + Node.js)

A minimal, self-contained **test-only** app (frontend + API routes in one container) to validate
a self-hosted **LiveKit** cluster and **Keycloak** login end-to-end.

It is **not** part of the main LiveKit Console images or workspace.

## What it does
- **Keycloak OIDC login** (Authorization Code + PKCE, encrypted `HttpOnly` cookie — no DB).
- Mints short-lived LiveKit tokens with **`identity = Keycloak sub`** (matches `doc/02 §5.4`, so
  Console **deprovisioning**, **Where is**, **Sessions**, and **Audit** work end-to-end).
- Supports optional **`ROOM_PREFIX`** so test rooms appear inside your Console project.
- Lets two users (or two browser tabs) join a room and **talk with a real microphone** — OR click
  **Play simulated voice** to publish a real WebRTC audio track (pulsed tone via Web Audio API)
  even without a microphone.

## Keycloak client setup
Create a client `livekit-test-voice` in your realm:
- Standard flow (Authorization Code + PKCE S256)
- Valid redirect URI: `<PUBLIC_URL>/api/auth/callback`
- Confidential client (`OIDC_CLIENT_SECRET`) or public client (leave secret unset)

## Run locally
```bash
cd tools/test-voice
cp .env.example .env.local
npm install
npm run dev   # http://localhost:3100
```

## Build & deploy to Kubernetes
```bash
docker build -t ghcr.io/<org>/livekit-test-voice:latest tools/test-voice
kubectl apply -f tools/test-voice/k8s.yaml
```
Update the Secret and `PUBLIC_URL` / `LIVEKIT_URL` / `OIDC_ISSUER` in `k8s.yaml` first.
