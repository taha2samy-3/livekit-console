import { spawn, execFileSync } from 'node:child_process';
import { expect, test } from '@playwright/test';
import { login, PROJECT, roomName } from './helpers';

/**
 * doc/20 M2 criterion: "RTMP from OBS enters a room". ffmpeg plays OBS here: same protocol,
 * a generated test pattern instead of a camera.
 */
test('9. an RTMP ingress brings a stream into the room', async ({ page }) => {
  test.setTimeout(180_000);
  const room = roomName('ing');
  const name = `cam-${Date.now().toString(36)}`;
  await login(page, 'developer', `/p/${PROJECT}/ingress`);

  await page.getByRole('button', { name: 'New ingress' }).first().click();
  const dlg = page.getByRole('dialog');
  await dlg.getByLabel('Name', { exact: true }).fill(name);
  await dlg.getByLabel('Room', { exact: true }).fill(room);
  await dlg.getByLabel('Participant identity', { exact: true }).fill(name);
  await dlg.getByRole('button', { name: 'New ingress' }).click();

  // The key is shown once, next to the server URL.
  const ready = page.getByRole('dialog', { name: 'Ingress ready' });
  const key = await ready.getByLabel('Stream key', { exact: true }).inputValue();
  expect(key.length).toBeGreaterThan(8);
  await ready.getByRole('button', { name: 'Done' }).click();

  const container = `e2e-ffmpeg-${Date.now()}`;
  const ff = spawn(
    'docker',
    [
      'run',
      '--rm',
      '--name',
      container,
      '--network',
      'host',
      'jrottenberg/ffmpeg:7.1-ubuntu2404',
      '-hide_banner',
      '-loglevel',
      'warning',
      '-re',
      '-f',
      'lavfi',
      '-i',
      'testsrc=size=640x360:rate=30',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=440',
      '-c:v',
      'libx264',
      '-preset',
      'veryfast',
      '-tune',
      'zerolatency',
      '-g',
      '60',
      '-c:a',
      'aac',
      '-t',
      '120',
      '-f',
      'flv',
      `rtmp://127.0.0.1:1935/live/${key}`,
    ],
    { stdio: ['ignore', 'inherit', 'inherit'] },
  );
  try {
    // The ingress participant joins the room…
    await page.goto(`/p/${PROJECT}/rooms/${room}`);
    await expect(async () => {
      await page.reload();
      await expect(page.getByRole('row', { name: new RegExp(name) })).toBeVisible({
        timeout: 2_000,
      });
    }).toPass({ timeout: 90_000, intervals: [3_000] });
    await expect(
      page.getByRole('row', { name: new RegExp(name) }).getByText('Ingress', { exact: true }),
    ).toBeVisible();

    // …and the ingress list shows it live.
    await page.goto(`/p/${PROJECT}/ingress`);
    await expect(
      page.getByRole('row', { name: new RegExp(name) }).getByText('Live', { exact: true }),
    ).toBeVisible({
      timeout: 30_000,
    });
  } finally {
    try {
      execFileSync('docker', ['rm', '-f', container], { stdio: 'ignore' });
    } catch {
      /* already gone */
    }
    ff.kill();
  }
});
