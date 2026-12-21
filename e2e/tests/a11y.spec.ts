import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { login, PROJECT } from './helpers';

const ROUTES = [
  'overview',
  'rooms',
  'sessions',
  'whereis',
  'audit',
  'egress',
  'recordings',
  'ingress',
  'storage',
  'tokens',
  'playground',
  'webhooks',
  'telephony',
  'agents',
  'events',
  'automations',
  'alerts',
  'flows',
  'mcp',
  'settings',
];

/** doc/16 acceptance: every screen in every theme, in both languages (and so both directions). */
const COMBOS = [
  ...(['light', 'dark', 'contrast'] as const).flatMap((theme) =>
    (['en', 'ar'] as const).map((lang) => ({ lang, theme, scheme: 'light' as const })),
  ),
  // "System" follows the OS: emulate a dark OS to cover the resolved dark path.
  { lang: 'en' as const, theme: 'system', scheme: 'dark' as const },
];

async function scan(page: Page, label: string) {
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  const results = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21aa'])
    .analyze();
  expect(results.violations, `${label}: ${results.violations.map((v) => v.id).join(', ')}`).toEqual(
    [],
  );
}

for (const { lang, theme, scheme } of COMBOS) {
  test(`a11y: no axe violations (${lang}, ${theme})`, async ({ page }) => {
    test.setTimeout(180_000);
    await page.emulateMedia({ colorScheme: scheme });
    await page.addInitScript(
      ([l, t]) => {
        localStorage.setItem('lkc.lang', l as string);
        localStorage.setItem('lkc.theme', t as string);
      },
      [lang, theme],
    );
    await login(page, 'admin', `/p/${PROJECT}/overview`);
    for (const route of ROUTES) {
      await page.goto(`/p/${PROJECT}/${route}`);
      await scan(page, route);
    }
    // A session detail page (history exists: the earlier scenarios ended rooms).
    await page.goto(`/p/${PROJECT}/sessions?range=24h`);
    const first = page.locator('main a[href*="/sessions/"]').first();
    await expect(first).toBeVisible({ timeout: 20_000 });
    await first.click();
    await scan(page, 'session detail');
  });
}
