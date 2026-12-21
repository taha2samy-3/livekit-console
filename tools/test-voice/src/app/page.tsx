import { getConfig } from '@/lib/config';
import { readSession } from '@/lib/session';
import { VoiceApp } from './components/VoiceApp';

export const dynamic = 'force-dynamic';

export default async function Page() {
  let hasOidc = false;
  let allowGuest = false;
  let defaultRoom = 'voice-test';
  let roomPrefix = '';
  let configError: string | null = null;

  try {
    const cfg = getConfig();
    hasOidc = !!cfg.oidc;
    allowGuest = cfg.allowGuestLogin;
    defaultRoom = cfg.defaultRoom;
    roomPrefix = cfg.roomPrefix;
  } catch (err) {
    configError = (err as Error).message;
  }

  const user = configError ? null : await readSession();

  return (
    <VoiceApp
      user={user}
      hasOidc={hasOidc}
      allowGuest={allowGuest}
      defaultRoom={defaultRoom}
      roomPrefix={roomPrefix}
      configError={configError}
    />
  );
}
