// Creates USERS operator accounts, signs each in through the real login page, and creates ROOMS rooms.
// Writes sessions.json (git-ignored) for api.k6.js and sse.mjs. Dev stack only.
import { writeFileSync } from 'node:fs';
import { chromium } from '@playwright/test';
import { createRoom, keycloakAdmin, PROJECT, ROOMS, USERS, WEB } from './common.mjs';

const kc = await keycloakAdmin();
const browser = await chromium.launch();
const sessions = [];
for (let i = 1; i <= USERS; i++) {
  const username = `load-${i}`;
  const res = await kc('/users', {
    method: 'POST',
    body: JSON.stringify({
      username,
      enabled: true,
      email: `${username}@example.test`,
      emailVerified: true,
      firstName: 'Load',
      lastName: String(i),
      credentials: [{ type: 'password', value: 'dev', temporary: false }],
      groups: ['/teams/operators', `/projects/${PROJECT}`],
    }),
  });
  if (res.status !== 201 && res.status !== 409)
    throw new Error(`create ${username}: ${res.status}`);
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  await page.goto(WEB);
  await page.locator('#username').fill(username);
  await page.locator('#password').fill('dev');
  await page.locator('#kc-login').click();
  await page.waitForURL(/\/p\/[^/]+\//);
  const cookie = (await ctx.cookies()).find((c) => c.name === 'lkc_session');
  if (!cookie) throw new Error(`no session cookie for ${username}`);
  sessions.push(cookie.value);
  await ctx.close();
}
await browser.close();
writeFileSync(new URL('./sessions.json', import.meta.url), JSON.stringify({ sessions }));
console.log(`signed in ${sessions.length} users`);

const t0 = Date.now();
for (let i = 0; i < ROOMS; i += 25) {
  await Promise.all(
    Array.from({ length: Math.min(25, ROOMS - i) }, (_, j) =>
      createRoom(`${PROJECT}--load-room-${i + j}`),
    ),
  );
}
console.log(`created ${ROOMS} rooms in ${Date.now() - t0} ms`);
