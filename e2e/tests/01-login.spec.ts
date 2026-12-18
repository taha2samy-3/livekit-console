import { expect, test } from '@playwright/test';
import { login, PROJECT } from './helpers';

test('1. login with Keycloak, see the overview, log out', async ({ page }) => {
  await login(page, 'operator');
  await expect(page).toHaveURL(new RegExp(`/p/${PROJECT}/overview`));
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await expect(page.getByLabel(/account/i)).toBeVisible();

  // No token is readable from the browser: the session is an HttpOnly cookie.
  expect(await page.evaluate(() => document.cookie)).not.toMatch(/lkc_session/);
  expect(
    await page.evaluate(() => JSON.stringify({ ...localStorage, ...sessionStorage })),
  ).not.toMatch(/eyJ/);

  await page.getByLabel(/account/i).click();
  await page.getByRole('menuitem', { name: 'Log out' }).click();
  await expect(page.locator('#username')).toBeVisible(); // back at Keycloak
});
