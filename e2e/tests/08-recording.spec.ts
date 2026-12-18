import { expect, test, type BrowserContext } from '@playwright/test';
import { csrfToken, login, PROJECT, roomName, startBot } from './helpers';

/**
 * doc/20 M1, E2E 7: storage target → egress from a preset → recording appears → play →
 * download link → audit. Runs against SeaweedFS and LiveKit Egress in CI (IMP-026).
 */
test('8. record a participant with a preset, then play and download it', async ({
  page,
  context,
}) => {
  test.setTimeout(240_000);
  const room = roomName('rec');
  const target = `seaweed-${Date.now().toString(36)}`;
  await login(page, 'admin', `/p/${PROJECT}/storage`);

  // 1. Storage target, then "Test" really writes to the bucket.
  await page.getByRole('button', { name: 'Add storage target' }).first().click();
  const dlg = page.getByRole('dialog');
  await dlg.getByLabel('Name', { exact: true }).fill(target);
  await dlg.getByLabel('Bucket').fill('recordings');
  await dlg.getByLabel('Endpoint').fill('http://127.0.0.1:59000');
  await dlg.getByLabel(/Path-style/).check();
  await dlg.getByLabel('Path prefix').fill('e2e');
  await dlg.getByLabel('Credentials Secret').fill('DEV_S3');
  await dlg.getByRole('button', { name: 'Add storage target' }).click();
  const row = page.getByRole('row', { name: new RegExp(target) });
  await row.getByRole('button', { name: 'Test' }).click();
  await expect(row.getByText('Works')).toBeVisible({ timeout: 15_000 });

  // 2. A preset that records to it (made through the API, as a builder would).
  const token = await csrfToken(context);
  const targets = await (
    await context.request.get(`/api/v1/projects/${PROJECT}/storage-targets`)
  ).json();
  const targetId = (targets.items as Array<{ id: string; name: string }>).find(
    (t) => t.name === target,
  )!.id;
  const preset = `e2e-preset-${Date.now().toString(36)}`;
  const created = await context.request.post(`/api/v1/projects/${PROJECT}/egress-presets`, {
    headers: { 'x-csrf-token': token },
    data: { name: preset, type: 'participant', options: {}, output: { storageTargetId: targetId } },
  });
  expect(created.status()).toBe(201);

  const bot = startBot(`${PROJECT}--${room}`, 'rec-bot');
  try {
    await bot.connected;
    // 3. Start from the preset in the wizard.
    await page.goto(`/p/${PROJECT}/egress`);
    await page.getByRole('button', { name: 'Start egress' }).click();
    const wiz = page.getByRole('dialog');
    await wiz.getByLabel('Preset', { exact: true }).selectOption({ label: preset });
    await wiz.getByLabel('Room', { exact: true }).fill(room);
    await wiz.getByLabel('Participant identity', { exact: true }).fill('rec-bot');
    await wiz.getByRole('button', { name: 'Start egress' }).click();
    await expect(wiz).toBeHidden();
    const active = page.getByRole('row', { name: new RegExp(room) });
    await expect(active.getByText('Recording')).toBeVisible({ timeout: 60_000 });

    // Record a few seconds, then stop.
    await page.waitForTimeout(8_000);
    await active.getByRole('button', { name: 'Stop' }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'Stop' }).click();
  } finally {
    bot.stop();
  }

  // 4. The finished egress becomes a recording (egress_ended webhook, or reconcile-egress).
  await page.goto(`/p/${PROJECT}/recordings?room=${room}`);
  await expect(async () => {
    await page.reload();
    await expect(page.getByRole('row', { name: new RegExp(room) })).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 150_000, intervals: [3_000] });
  const rec = page.getByRole('row', { name: new RegExp(room) });

  // 5. Play: a presigned link into the player.
  await rec.getByRole('button', { name: 'Play' }).click();
  const video = page.getByRole('dialog').locator('video');
  await expect(video).toHaveAttribute('src', /127\.0\.0\.1:59000\/recordings\/e2e\//);
  await page.keyboard.press('Escape');

  // 6. Download: the object is really there, and the download is audited.
  const urlRes = await context.request.post(
    `/api/v1/projects/${PROJECT}/recordings/${await recordingId(context, room)}/url`,
    { headers: { 'x-csrf-token': token }, data: { purpose: 'download' } },
  );
  const { url } = (await urlRes.json()) as { url: string };
  const file = await fetch(url);
  expect(file.status).toBe(200);
  expect(Number(file.headers.get('content-length'))).toBeGreaterThan(10_000);

  await page.goto(`/p/${PROJECT}/audit?action=recording.download`);
  await expect(page.getByText('recording.download').first()).toBeVisible();
});

async function recordingId(context: BrowserContext, room: string): Promise<string> {
  const res = await context.request.get(`/api/v1/projects/${PROJECT}/recordings?room=${room}`);
  return ((await res.json()) as { items: Array<{ id: string }> }).items[0]!.id;
}
