import { expect, test } from '@playwright/test';
import { login, PROJECT, roomName, startBot } from './helpers';

test('7. the participant drawer shows details and an operator edits permissions (audited)', async ({
  page,
  browser,
}) => {
  const room = roomName('drawer');
  await login(page, 'operator', `/p/${PROJECT}/rooms`);
  const bot = startBot(`${PROJECT}--${room}`, 'drawer-bot');
  try {
    await expect(page.getByRole('link', { name: room })).toBeVisible({ timeout: 20_000 });
    await page.getByRole('link', { name: room }).click();
    await page.getByRole('button', { name: 'Details for drawer-bot' }).click();

    const drawer = page.getByRole('dialog', { name: 'drawer-bot' });
    await expect(drawer).toBeVisible();
    await expect(drawer.getByText('drawer-bot').first()).toBeVisible();
    // Details come from the live participant: the demo bot publishes one camera track.
    await expect(drawer.getByText('Camera').first()).toBeVisible();

    // Bad attributes are rejected on the client, nothing is sent.
    await drawer.getByLabel('Attributes').fill('{oops');
    await drawer.getByRole('button', { name: 'Save changes' }).click();
    await expect(drawer.getByRole('alert')).toContainText('not valid JSON');

    await drawer.getByLabel('Attributes').fill('{"team":"e2e"}');
    await drawer.getByLabel('Can publish', { exact: true }).uncheck();
    await drawer.getByRole('button', { name: 'Save changes' }).click();
    await expect(page.getByText('drawer-bot was updated.')).toBeVisible();
  } finally {
    bot.stop();
  }

  const adminPage = await (await browser.newContext()).newPage();
  await login(adminPage, 'admin');
  const res = await adminPage.context().request.get(`/api/v1/projects/${PROJECT}/audit?limit=100`);
  const items = (
    (await res.json()) as {
      items: Array<{ action: string; result: string; details: Record<string, unknown> | null }>;
    }
  ).items;
  const entry = items.find((a) => a.action === 'participant.update');
  expect(entry?.result).toBe('success');
  expect(entry?.details).toMatchObject({
    attributes: { team: 'e2e' },
    permission: { canPublish: false },
  });
});
