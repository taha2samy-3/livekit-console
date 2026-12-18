import { expect, test } from '@playwright/test';
import { csrfToken, login, PROJECT, roomName, startBot } from './helpers';

test('6. history and timeline after the room ends', async ({ page, context }) => {
  const room = roomName('hist');
  await login(page, 'operator', `/p/${PROJECT}/rooms`);
  const bot = startBot(`${PROJECT}--${room}`, 'hist-bot');
  await expect(page.getByRole('link', { name: room })).toBeVisible({ timeout: 20_000 });
  bot.stop(); // the room closes when its last participant leaves (empty timeout)

  // The operator ends it explicitly if it lingers.
  const token = await csrfToken(context);
  await context.request.delete(`/api/v1/projects/${PROJECT}/rooms/${room}`, {
    headers: { 'x-csrf-token': token },
  });

  await page.goto(`/p/${PROJECT}/sessions?range=24h&room=${room}`);
  const link = page.getByRole('link', { name: room });
  await expect(link).toBeVisible({ timeout: 30_000 });
  await link.click();
  await expect(page.getByRole('heading', { name: room })).toBeVisible();
  await expect(page.getByText('hist-bot').first()).toBeVisible();
  await expect(page.getByText(/joined/).first()).toBeVisible();
  await expect(page.getByText('Room finished')).toBeVisible({ timeout: 30_000 });
});
