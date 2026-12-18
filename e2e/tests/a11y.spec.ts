import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { login, PROJECT } from './helpers';

const ROUTES = ['overview', 'rooms', 'sessions', 'whereis'];

/** Automated WCAG checks on each main screen, in both directions and light/dark (doc/14). */
for (const [lang, theme] of [
  ['en', 'light'],
  ['ar', 'dark'],
] as const) {
  test(`a11y: no axe violations (${lang}, ${theme})`, async ({ page }) => {
    await page.addInitScript(
      ([l, t]) => {
        localStorage.setItem('lkc.lang', l as string);
        localStorage.setItem('lkc.theme', t as string);
      },
      [lang, theme],
    );
    await login(page, 'admin', `/p/${PROJECT}/overview`);
    for (const route of [...ROUTES, 'audit']) {
      await page.goto(`/p/${PROJECT}/${route}`);
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
      const results = await new AxeBuilder({ page })
        .withTags(['wcag2a', 'wcag2aa', 'wcag21aa'])
        .analyze();
      expect(
        results.violations,
        `${route}: ${results.violations.map((v) => v.id).join(', ')}`,
      ).toEqual([]);
    }
  });
}
