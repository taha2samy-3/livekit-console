import { expect, test } from '@playwright/test';
import { login, PROJECT } from './helpers';

/** doc/20 M4 + M6: Event Log query, saved view, ⌘K, and project settings with an audited change. */
test('12. event log, command palette and project settings', async ({ page }) => {
  await login(page, 'admin', `/p/${PROJECT}/events`);
  await expect(page.getByRole('heading', { level: 1, name: 'Event log' })).toBeVisible();
  await page.getByRole('button', { name: 'Run' }).click();
  await expect(page.getByText(/Took \d+ ms/)).toBeVisible();

  const view = `e2e-view-${Date.now().toString(36)}`;
  await page.getByLabel('View name', { exact: true }).fill(view);
  await page.getByRole('button', { name: 'Save view' }).click();
  await expect(page.getByRole('button', { name: `Delete view ${view}` })).toBeVisible();
  await page.getByRole('button', { name: `Delete view ${view}` }).click();
  await expect(page.getByRole('button', { name: `Delete view ${view}` })).toBeHidden();

  // ⌘K → Project settings.
  await page.keyboard.press('Control+k');
  const palette = page.getByRole('combobox', { name: 'Command palette' });
  await palette.fill('project settings');
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/settings$/);

  // Auto-record is off by default; a TTL change is saved and audited by field name.
  await expect(page.getByLabel('Record every room automatically')).not.toBeChecked();
  const ttl = page.getByLabel('Longest token lifetime (seconds)', { exact: true });
  await ttl.fill('7200');
  await page.getByRole('button', { name: 'Save' }).first().click();
  await expect(page.getByText('Saved').first()).toBeVisible();
  await page.goto(`/p/${PROJECT}/audit`);
  await expect(page.getByText('settings.update').first()).toBeVisible();
});
