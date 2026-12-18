import { expect, test } from '@playwright/test';
import { csrfToken, login, PROJECT } from './helpers';

test('2. viewer sees no write buttons and the API answers 403', async ({ page, context }) => {
  await login(page, 'viewer', `/p/${PROJECT}/rooms`);
  await expect(page.getByRole('heading', { name: 'Rooms' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'New room' })).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Audit log' })).toHaveCount(0);

  const res = await context.request.post(`/api/v1/projects/${PROJECT}/rooms`, {
    data: { name: 'viewer-should-not-create' },
    headers: { 'x-csrf-token': await csrfToken(context) },
  });
  expect(res.status()).toBe(403);
});
