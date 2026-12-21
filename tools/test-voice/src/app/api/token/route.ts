import { AccessToken } from 'livekit-server-sdk';
import { NextRequest, NextResponse } from 'next/server';
import { getConfig } from '@/lib/config';
import { readSession } from '@/lib/session';

const SAFE_ROOM = /^[A-Za-z0-9._:@~-]{1,128}$/;

/**
 * Mints a short-lived LiveKit token using the user's Keycloak `sub` as participant identity.
 * That matches doc/02 §5.4 so Console deprovisioning and Where-is work end-to-end.
 */
export async function POST(req: NextRequest) {
  const user = await readSession();
  if (!user) return NextResponse.json({ error: 'Authentication required' }, { status: 401 });

  const cfg = getConfig();
  const body = (await req.json().catch(() => ({}))) as { room?: string };
  const shortRoom = (body.room ?? cfg.defaultRoom).trim();
  if (!SAFE_ROOM.test(shortRoom)) {
    return NextResponse.json({ error: 'Invalid room name' }, { status: 400 });
  }
  const fullRoom = `${cfg.roomPrefix}${shortRoom}`;

  const token = new AccessToken(cfg.livekitApiKey, cfg.livekitApiSecret, {
    identity: user.sub,
    name: user.name,
    ttl: cfg.tokenTtlSeconds,
    attributes: {
      kc_sub: user.sub,
      auth_mode: user.mode,
    },
  });
  token.addGrant({
    room: fullRoom,
    roomJoin: true,
    canPublish: true,
    canSubscribe: true,
    canPublishData: true,
  });

  return NextResponse.json({
    url: cfg.livekitUrl,
    room: shortRoom,
    fullRoom,
    identity: user.sub,
    name: user.name,
    token: await token.toJwt(),
  });
}
