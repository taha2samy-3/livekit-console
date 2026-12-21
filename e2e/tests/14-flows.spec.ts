import { expect, test } from '@playwright/test';
import { csrfToken, login, PROJECT } from './helpers';

/** P3-11 (ADR-009, ADR-018): Flow Builder dual-view, publish, crash checkpoint, and resume. */
test('14. flows create, diagram view, publish, crash checkpoint and resume', async ({
  page,
  context,
}) => {
  const suffix = Date.now().toString(36);
  const slug = `e2e-flow-${suffix}`;
  const name = `E2E Intake ${suffix}`;

  await login(page, 'admin', `/p/${PROJECT}/flows`);
  await expect(page.getByRole('heading', { level: 1, name: 'Flows' })).toBeVisible();

  // Create flow with default valid definition.
  await page.getByRole('button', { name: 'New flow' }).click();
  const createDialog = page.getByRole('dialog');
  await createDialog.getByLabel('Name', { exact: true }).fill(name);
  await createDialog.getByLabel('Slug', { exact: true }).fill(slug);
  await createDialog.getByRole('button', { name: 'New flow' }).click();
  await expect(page.getByRole('button', { name: new RegExp(name) })).toBeVisible();

  // Select the newly created flow explicitly.
  await page.getByRole('button', { name: new RegExp(name) }).click();
  await expect(page.getByRole('button', { name: 'Save draft' })).toBeVisible();

  // Publish v1 to production.
  await page.getByRole('button', { name: 'Publish' }).click();
  const pubDialog = page.getByRole('dialog');
  await pubDialog.getByLabel('Environment', { exact: true }).selectOption('production');
  await pubDialog.getByRole('button', { name: 'Publish' }).click();
  await expect(page.getByText('prod v1')).toBeVisible();

  // Switch to lazy-loaded React Flow diagram canvas.
  await page.getByRole('button', { name: 'Diagram' }).click();
  await expect(page.locator('.react-flow')).toBeVisible();

  // Simulate a worker starting a run and crashing with a failed checkpoint via real API.
  const csrf = await csrfToken(context);
  const headers = { 'x-csrf-token': csrf };
  const startRes = await context.request.post(`/api/v1/projects/${PROJECT}/flows/${slug}/runs`, {
    headers,
    data: {
      environment: 'production',
      roomName: `room-${slug}`,
      workerId: 'e2e-worker-1',
      initialState: { ticket_id: 'T-42' },
    },
  });
  expect(startRes.ok(), await startRes.text()).toBe(true);
  const started = (await startRes.json()) as { run: { id: string; seq: number } };

  const cpRes = await context.request.post(
    `/api/v1/projects/${PROJECT}/flows/${slug}/runs/${started.run.id}/checkpoint`,
    {
      headers,
      data: {
        expectedSeq: started.run.seq,
        workerId: 'e2e-worker-1',
        event: 'tool_completed',
        nodeId: 'create_ticket',
        nextNodeId: 'end',
        statePatch: { issue: 'audio-echo' },
        toolResult: { idempotencyKey: 'ticket-T-42-update', resultSummary: { ok: true } },
      },
    },
  );
  expect(cpRes.ok(), await cpRes.text()).toBe(true);
  const afterTool = (await cpRes.json()) as { run: { seq: number } };

  const failRes = await context.request.post(
    `/api/v1/projects/${PROJECT}/flows/${slug}/runs/${started.run.id}/checkpoint`,
    {
      headers,
      data: {
        expectedSeq: afterTool.run.seq,
        workerId: 'e2e-worker-1',
        event: 'node_failed',
        nodeId: 'end',
        status: 'failed',
        error: 'OOMKilled during final response',
      },
    },
  );
  expect(failRes.ok(), await failRes.text()).toBe(true);

  // Open Runs drawer, inspect crash state on diagram, and resume run.
  await page.getByRole('button', { name: 'Runs' }).click();
  await expect(page.getByRole('heading', { name: 'Runs & crash recovery' })).toBeVisible();
  await expect(page.getByText('OOMKilled during final response')).toBeVisible();
  await page.getByRole('button', { name: 'Show on diagram' }).first().click();
  await expect(page.getByText(/Inspecting run \(v1, attempt 1\)/)).toBeVisible();

  await page.getByRole('button', { name: 'Runs' }).click();
  await page.getByRole('button', { name: 'Resume run' }).first().click();
  await expect(page.getByText(/Run resumed at node end/)).toBeVisible();

  // Clean up flow.
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Delete' }).first().click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Delete' }).click();
  await expect(page.getByRole('button', { name: new RegExp(name) })).toBeHidden();
});
