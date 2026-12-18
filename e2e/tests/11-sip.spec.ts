import { spawn, execFileSync } from 'node:child_process';
import { expect, test, type Page } from '@playwright/test';
import { login, PROJECT } from './helpers';

/**
 * doc/20 M3 criterion (IMP-028): the test-call wizard follows a real inbound call. SIPp plays
 * the carrier: it dials the LiveKit SIP service on 127.0.0.1:5060 (CI job `e2e-sip`).
 */
const hasSipp = (() => {
  try {
    execFileSync('sipp', ['-v'], { stdio: 'ignore' });
    return true;
  } catch (e) {
    // `sipp -v` exits non-zero on some builds but still exists.
    return (e as { code?: string }).code !== 'ENOENT';
  }
})();

const NUMBER = `+1555${String(Date.now()).slice(-7)}`;

async function step(page: Page, name: string) {
  return page
    .getByRole('list', { name: 'Test steps' })
    .getByRole('listitem')
    .filter({ hasText: name });
}

test.describe('11. telephony', () => {
  test.skip(!hasSipp, 'SIPp is installed only in the e2e-sip CI job');

  test('trunk and rule from the UI, then the wizard follows a SIPp call', async ({ page }) => {
    test.setTimeout(240_000);
    const trunkName = `e2e-in-${Date.now().toString(36)}`;
    await login(page, 'developer', `/p/${PROJECT}/telephony`);

    // Inbound trunk for the number.
    await page.getByRole('tab', { name: 'Trunks' }).click();
    await page.getByRole('button', { name: 'New inbound trunk' }).click();
    let dlg = page.getByRole('dialog');
    await dlg.getByLabel('Name', { exact: true }).fill(trunkName);
    await dlg.getByLabel('Numbers', { exact: true }).fill(NUMBER);
    await dlg.getByRole('button', { name: 'Create' }).click();
    await expect(dlg).toBeHidden();
    await expect(page.getByText(NUMBER)).toBeVisible();

    // Dispatch rule: one room per caller, under the project prefix.
    await page.getByRole('tab', { name: 'Dispatch rules' }).click();
    await page.getByRole('button', { name: 'New dispatch rule' }).click();
    dlg = page.getByRole('dialog');
    await dlg.getByLabel('Name', { exact: true }).fill(`e2e-rule-${Date.now().toString(36)}`);
    await dlg.getByLabel('Inbound trunk', { exact: true }).selectOption({ label: trunkName });
    await dlg.getByLabel('Room name prefix', { exact: true }).fill('call-');
    await dlg.getByRole('button', { name: 'Create' }).click();
    await expect(dlg).toBeHidden();

    // The wizard checks config, then waits for the call.
    await page.getByRole('tab', { name: 'Test call' }).click();
    await page.getByLabel('Number you will call', { exact: true }).fill(NUMBER);
    await page.getByRole('button', { name: 'Start test' }).click();
    await expect(await step(page, 'Trunk')).toContainText('OK');
    await expect(await step(page, 'Dispatch rule')).toContainText('OK');
    await expect(await step(page, 'Room')).toContainText('Waiting');

    const sipp = spawn(
      'sipp',
      [
        '-sn',
        'uac',
        '-s',
        NUMBER,
        '127.0.0.1:5060',
        '-m',
        '1',
        '-d',
        '20000',
        '-nostdin',
        '-trace_err',
        '-p',
        '5072',
      ],
      { stdio: 'inherit' },
    );
    try {
      await expect(await step(page, 'Room')).toContainText('OK', { timeout: 90_000 });
      await expect(await step(page, 'Caller joined')).toContainText('OK');
      // The call shows in the live list with its number masked for nobody (developer has sip:write).
      await page.getByRole('tab', { name: 'Calls' }).click();
      await expect(page.getByRole('cell', { name: 'Inbound' }).first()).toBeVisible();
    } finally {
      sipp.kill('SIGTERM');
    }
  });

  test('a number no trunk lists fails at the first step with the reason', async ({ page }) => {
    await login(page, 'developer', `/p/${PROJECT}/telephony`);
    await page.getByRole('tab', { name: 'Test call' }).click();
    await page.getByLabel('Number you will call', { exact: true }).fill('+15550000000');
    await page.getByRole('button', { name: 'Start test' }).click();
    const trunk = await step(page, 'Trunk');
    await expect(trunk).toContainText('Failed');
    await expect(trunk).toContainText('…0000');
    await expect(await step(page, 'Audio')).toContainText('Skipped');
  });
});
