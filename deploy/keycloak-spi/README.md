# LiveKit Console — Keycloak Event Listener SPI (P3-07, optional)

Sends `USER_DISABLED` and `USER_DELETED` admin events immediately to the Console's
`POST /internal/keycloak-events` endpoint ([`doc/02-auth-keycloak.md`](../../doc/02-auth-keycloak.md) §5.3 method A).
Polling (B) and reconciliation (C) continue running as the safety net.

## Build

```bash
mvn -f deploy/keycloak-spi/pom.xml -B package
```

Output: `deploy/keycloak-spi/target/livekit-console-keycloak-spi-1.0.0.jar`

## Install in Keycloak

1. Copy the JAR to `/opt/keycloak/providers/`.
2. Set environment variables on Keycloak:
   - `LKC_EVENTS_URL=http://<console-api>/internal/keycloak-events`
   - `LKC_EVENTS_SECRET=<same value as KEYCLOAK_EVENTS_SECRET, >= 32 chars>`
3. Run `kc.sh build` (or rebuild your Keycloak image).
4. In **Realm Settings → Events → Event listeners**, add **`livekit-console`**.
5. Ensure **Admin Events** (`Save events` and `Include representation`) are enabled.

## Security

Every request is signed with `X-LKC-Signature: sha256=HMAC-SHA256(<timestamp>.<body>)` and
`X-LKC-Timestamp` (rejected outside ±5 minutes or on duplicate event ID).
