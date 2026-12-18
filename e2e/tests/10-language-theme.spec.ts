import { expect, test } from '@playwright/test';
import { login, PROJECT } from './helpers';

test('10. switching language and theme is reflected and persisted', async ({ page }) => {
  await login(page, 'operator', `/p/${PROJECT}/rooms`);
  await expect(page.locator('html')).toHaveAttribute('lang', /^(ar|en)/);

  await page.getByRole('button', { name: /language|اللغة/i }).click();
  await page.getByRole('menuitemradio', { name: 'English' }).click();
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  await expect(page.locator('html')).toHaveAttribute('dir', 'ltr');
  await page.getByRole('button', { name: /language/i }).click();
  await page.getByRole('menuitemradio', { name: 'العربية' }).click();
  await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');

  await page.getByRole('button', { name: /theme|السمة|المظهر/i }).click();
  await page.getByRole('menuitemradio', { name: /Dark|داكن/ }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');

  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
});
