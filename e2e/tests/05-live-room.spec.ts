import { expect, test } from '@playwright/test';
import { login, PROJECT, roomName, startBot } from './helpers';

/** doc/14 scenario 5 and the Phase 1 criterion: a new room shows up in ≤ 3 s, with no refresh. */
test('5. a new room appears within 3 seconds without reloading', async ({ page }) => {
  const room = roomName('live');
  await login(page, 'operator', `/p/${PROJECT}/rooms`);
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  // The list is loaded and idle: from here on, only the live channel can bring the room in.
  await page.waitForLoadState('networkidle');

  const bot = startBot(`${PROJECT}--${room}`, 'live-bot');
  try {
    // Measure from the moment the bot is connected to the room (its own "connected" log line).
    await bot.connected;
    const started = Date.now();
    await expect(page.getByRole('link', { name: room })).toBeVisible({ timeout: 3_000 });
    expect(Date.now() - started).toBeLessThan(3_000);
  } finally {
    bot.stop();
  }
});
