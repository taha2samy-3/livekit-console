import { expect, test } from '@playwright/test';
import { login, PROJECT } from './helpers';

/** Phase 3 (P3-04, P3-05): Automations CRUD + Alerts rules/channels/history against real API & DB. */
test('13. automations and alerts lifecycle', async ({ page }) => {
  const suffix = Date.now().toString(36);
  const autoName = `e2e-auto-${suffix}`;
  const ruleName = `e2e-rule-${suffix}`;
  const channelName = `e2e-ch-${suffix}`;

  // ── Automations ──
  await login(page, 'admin', `/p/${PROJECT}/automations`);
  await expect(page.getByRole('heading', { level: 1, name: 'Automations' })).toBeVisible();

  await page.getByRole('button', { name: 'New automation' }).click();
  const autoDialog = page.getByRole('dialog');
  await autoDialog.getByLabel('Name', { exact: true }).fill(autoName);
  await autoDialog.getByLabel('Agent name', { exact: true }).fill('support-agent');
  await autoDialog.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText(autoName)).toBeVisible();

  // Reload to confirm persistence in Postgres.
  await page.reload();
  await expect(page.getByText(autoName)).toBeVisible();

  // Open runs drawer and close it.
  const autoRow = page.getByRole('row', { name: new RegExp(autoName) });
  await autoRow.getByRole('button', { name: 'Runs' }).click();
  await expect(page.getByRole('heading', { name: `Runs for ${autoName}` })).toBeVisible();
  await page.keyboard.press('Escape');

  // Clean up automation.
  await autoRow.getByRole('button', { name: 'Delete' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Delete' }).click();
  await expect(page.getByText(autoName)).toBeHidden();

  // ── Alerts & Channels ──
  await page.goto(`/p/${PROJECT}/alerts`);
  await expect(page.getByRole('heading', { level: 1, name: 'Alerts & Channels' })).toBeVisible();

  // Create alert rule.
  await page.getByRole('button', { name: 'New alert rule' }).click();
  const ruleDialog = page.getByRole('dialog');
  await ruleDialog.getByLabel('Name', { exact: true }).fill(ruleName);
  await ruleDialog.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText(ruleName)).toBeVisible();

  // Clean up alert rule.
  const ruleRow = page.getByRole('row', { name: new RegExp(ruleName) });
  await ruleRow.getByRole('button', { name: 'Delete' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Delete' }).click();
  await expect(page.getByText(ruleName)).toBeHidden();

  // Channels tab: create + delete webhook channel (secret ref only, never raw URL).
  await page.getByRole('tab', { name: 'Channels' }).click();
  await page.getByRole('button', { name: 'New channel' }).click();
  const chDialog = page.getByRole('dialog');
  await chDialog.getByLabel('Name', { exact: true }).fill(channelName);
  await chDialog.getByLabel('Secret ref', { exact: true }).fill('E2E_WEBHOOK_URL');
  await chDialog.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText(channelName)).toBeVisible();

  const chRow = page.getByRole('row', { name: new RegExp(channelName) });
  await chRow.getByRole('button', { name: 'Delete' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Delete' }).click();
  await expect(page.getByText(channelName)).toBeHidden();

  // History tab loads cleanly.
  await page.getByRole('tab', { name: 'History' }).click();
  await expect(page.getByRole('tab', { name: 'History', selected: true })).toBeVisible();
});
