import { expect, test } from '@playwright/test';
import { login, PROJECT, roomName, startBot } from './helpers';

test('3+5. a new room appears live, operator mutes and removes, the audit shows it', async ({
  page,
  browser,
}) => {
  const room = roomName('ops');
  await login(page, 'operator', `/p/${PROJECT}/rooms`);

  // 5. Webhook -> the room shows up without a refresh.
  const bot = startBot(`${PROJECT}--${room}`, 'e2e-bot');
  try {
    await expect(page.getByRole('link', { name: room })).toBeVisible({ timeout: 20_000 });

    // 3. Open the room, mute the bot's microphone, remove it.
    await page.getByRole('link', { name: room }).click();
    await expect(page.getByText('e2e-bot').first()).toBeVisible({ timeout: 20_000 });
    await page
      .getByRole('button', { name: /Mute Microphone/ })
      .first()
      .click();
    await expect(page.getByRole('button', { name: /Unmute Microphone/ }).first()).toBeVisible();

    await page
      .getByRole('button', { name: /Actions for/ })
      .first()
      .click();
    await page.getByRole('menuitem', { name: 'Remove from room' }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'Remove from room' }).click();
    await expect(page.getByText('e2e-bot')).toHaveCount(0, { timeout: 20_000 });
  } finally {
    bot.stop();
  }

  // The admin sees both actions in the audit log.
  const adminPage = await (await browser.newContext()).newPage();
  await login(adminPage, 'admin');
  const adminCtx = adminPage.context();
  const res = await adminCtx.request.get(`/api/v1/projects/${PROJECT}/audit?limit=100`);
  const actions = (
    (await res.json()) as {
      items: Array<{ action: string; targetId: string | null; actorName: string | null }>;
    }
  ).items;
  expect(actions.some((a) => a.action === 'participant.track.mute')).toBe(true);
  expect(actions.some((a) => a.action === 'participant.remove')).toBe(true);
});
