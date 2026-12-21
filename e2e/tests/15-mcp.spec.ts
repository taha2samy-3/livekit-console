import { expect, test } from '@playwright/test';
import { login, PROJECT } from './helpers';

/** Dedicated /p/:project/mcp page: endpoints, setup guide tabs, and role-filtered tool catalog. */
test('15. mcp page guide, endpoints and role filtering', async ({ browser }) => {
  const adminCtx = await browser.newContext();
  const page = await adminCtx.newPage();
  await login(page, 'admin', `/p/${PROJECT}/mcp`);
  await expect(page.getByRole('heading', { level: 1, name: 'MCP server' })).toBeVisible();

  // Status badges and public discovery URLs are shown.
  await expect(page.getByText('MCP active')).toBeVisible();
  await expect(page.getByText('Streamable HTTP endpoint', { exact: true })).toBeVisible();
  await expect(page.getByText(/oauth-protected-resource/).first()).toBeVisible();

  // Switch between setup guide tabs.
  await expect(page.getByText(/claude mcp add --transport http/)).toBeVisible();
  await page.getByRole('tab', { name: 'JSON config' }).click();
  await expect(page.getByText(/"mcpServers"/)).toBeVisible();
  await page.getByRole('tab', { name: 'MCP Inspector' }).click();
  await expect(page.getByText(/npx @modelcontextprotocol\/inspector/)).toBeVisible();

  // Tool catalog includes the newly added safe tools.
  const search = page.getByRole('searchbox');
  await search.fill('list_egress_presets');
  await expect(page.getByText('list_egress_presets')).toBeVisible();
  await search.fill('list_automations');
  await expect(page.getByText('list_automations')).toBeVisible();
  await adminCtx.close();

  // Viewer sees read tools as available and destructive tools hidden under "Only tools I can call".
  const viewerCtx = await browser.newContext();
  const vpage = await viewerCtx.newPage();
  await login(vpage, 'viewer', `/p/${PROJECT}/mcp`);
  await expect(vpage.getByRole('heading', { level: 1, name: 'MCP server' })).toBeVisible();
  await vpage.getByLabel('Only tools I can call').check();
  await expect(vpage.getByText('list_egress_presets')).toBeVisible();
  await expect(vpage.getByText('end_room')).toBeHidden();
  await viewerCtx.close();
});
