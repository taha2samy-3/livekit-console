import { spawn, execFileSync, type ChildProcess } from 'node:child_process';
import { expect, type BrowserContext, type Page } from '@playwright/test';

export const PROJECT = 'support';
export const KEYCLOAK = process.env['E2E_KEYCLOAK_URL'] ?? 'http://localhost:58080';
const LK_URL = process.env['E2E_LIVEKIT_URL'] ?? 'ws://127.0.0.1:7880';
const LK_KEY = 'devkey';
const LK_SECRET = 'devsecret-devsecret-devsecret-devsecret';

/** Unique room names keep scenarios independent of each other and of earlier runs. */
export const roomName = (label: string) => `e2e-${label}-${Date.now().toString(36)}`;

/** Signs in through the real Keycloak login page (dev users have the password "dev"). */
export async function login(page: Page, user: string, path = '/') {
  await page.goto(path);
  await page.locator('#username').fill(user);
  await page.locator('#password').fill('dev');
  await page.locator('#kc-login').click();
  await expect(page).toHaveURL(/\/p\/[^/]+\//);
}

export async function csrfToken(context: BrowserContext): Promise<string> {
  const res = await context.request.get('/api/v1/me');
  return ((await res.json()) as { csrfToken: string }).csrfToken;
}

export type Bot = {
  stop: () => void;
  /** Resolves when the bot reports that it is connected to the room. */
  connected: Promise<void>;
};

/** A test participant: the `lk` CLI publishing demo tracks, so no camera is needed (doc/14). */
export function startBot(fullRoom: string, identity: string): Bot {
  const name = `lkbot-${identity}-${Date.now()}`;
  const child: ChildProcess = spawn(
    'docker',
    [
      'run',
      '--rm',
      '--name',
      name,
      '--network',
      'host',
      '-e',
      'LIVEKIT_LEGACY_AUTH=1',
      '-e',
      `LIVEKIT_URL=${LK_URL}`,
      '-e',
      `LIVEKIT_API_KEY=${LK_KEY}`,
      '-e',
      `LIVEKIT_API_SECRET=${LK_SECRET}`,
      'livekit/livekit-cli:v3.0.2',
      'room',
      'join',
      '--identity',
      identity,
      '--publish-demo',
      fullRoom,
    ],
    { stdio: ['ignore', 'pipe', 'pipe'] },
  );
  let markConnected: () => void = () => undefined;
  const connected = new Promise<void>((resolve) => (markConnected = resolve));
  // Bot output goes to the test log: when a room never appears, this says why.
  const relay = (d: Buffer) => {
    const text = d.toString().trim();
    console.log(`[bot ${identity}] ${text}`);
    if (text.includes('connected to room')) markConnected();
  };
  child.stdout?.on('data', relay);
  child.stderr?.on('data', relay);
  child.on('exit', (code) => console.log(`[bot ${identity}] exited with ${code}`));
  return {
    connected,
    stop: () => {
      try {
        execFileSync('docker', ['rm', '-f', name], { stdio: 'ignore' });
      } catch {
        /* already gone */
      }
      child.kill();
    },
  };
}

/** Keycloak admin REST, with the master-realm bootstrap admin (dev stack only). */
export async function keycloakAdminToken(): Promise<string> {
  const res = await fetch(`${KEYCLOAK}/realms/master/protocol/openid-connect/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'password',
      client_id: 'admin-cli',
      username: 'admin',
      password: 'admin',
    }),
  });
  expect(res.ok).toBe(true);
  return ((await res.json()) as { access_token: string }).access_token;
}
