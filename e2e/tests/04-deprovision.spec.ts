import { expect, test } from '@playwright/test';
import { KEYCLOAK, keycloakAdminToken, login, PROJECT, roomName, startBot } from './helpers';

/**
 * Slow (about 2 minutes): relies on the jobs process polling Keycloak admin events every minute.
 * The user is created for this test, so disabling it cannot break the other scenarios.
 */
test('4. disabling a user in Keycloak removes them from the room and audits it', async ({
  browser,
}) => {
  test.setTimeout(240_000);
  const token = await keycloakAdminToken();
  const kc = (path: string, init?: RequestInit) =>
    fetch(`${KEYCLOAK}/admin/realms/livekit-dev${path}`, {
      ...init,
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
        ...(init?.headers ?? {}),
      },
    });
  const username = `leaver-${Date.now().toString(36)}`;
  const created = await kc('/users', {
    method: 'POST',
    body: JSON.stringify({
      username,
      enabled: true,
      credentials: [{ type: 'password', value: 'dev', temporary: false }],
    }),
  });
  expect(created.status).toBe(201);
  const sub = created.headers.get('location')!.split('/').pop()!;

  const room = roomName('leave');
  const bot = startBot(`${PROJECT}--${room}`, sub); // identity = the user's Keycloak sub
  try {
    const adminPage = await (await browser.newContext()).newPage();
    await login(adminPage, 'admin', `/p/${PROJECT}/rooms`);
    await expect(adminPage.getByRole('link', { name: room })).toBeVisible({ timeout: 20_000 });

    // Disable the user. The Console must notice through admin events (or the reconcile).
    expect(
      (await kc(`/users/${sub}`, { method: 'PUT', body: JSON.stringify({ enabled: false }) }))
        .status,
    ).toBe(204);

    const ctx = adminPage.context();
    await expect
      .poll(
        async () => {
          const res = await ctx.request.get(
            `/api/v1/projects/${PROJECT}/audit?action=participant.deprovision&limit=20`,
          );
          const items = (
            (await res.json()) as { items: Array<{ targetId: string | null; result: string }> }
          ).items;
          return items.some((a) => a.targetId === sub && a.result === 'success');
        },
        { timeout: 150_000, intervals: [5_000] },
      )
      .toBe(true);
  } finally {
    bot.stop();
  }
});
