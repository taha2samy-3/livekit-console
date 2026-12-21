import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { Tooltip } from 'radix-ui';
import { describe, expect, it, vi } from 'vitest';
import {
  alertRuleInputSchema,
  automationInputSchema,
  channelInputSchema,
  projectSettingsSchema,
} from '@lkc/shared';
import '../../i18n';
import { Toaster } from '../../components/ui/Toaster';
import { McpPage } from './McpPage';
import { PlatformMcpSection } from './PlatformMcpSection';
import { SavedViewsBar } from './SavedViewsBar';
import { ShortcutsSheet } from './ShortcutsSheet';

vi.mock('@tanstack/react-router', () => ({
  Link: ({
    children,
    className,
    to,
  }: {
    children: React.ReactNode;
    className?: string;
    to: string;
  }) => (
    <a href={to} className={className}>
      {children}
    </a>
  ),
}));

vi.mock('../../lib/session', () => ({
  useMe: () => ({ isPlatformAdmin: true, permissions: ['rooms:read', 'project:settings'] }),
  useCan: () => true,
}));

function wrap(ui: React.ReactElement) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <Tooltip.Provider>
        <Toaster>{ui}</Toaster>
      </Tooltip.Provider>
    </QueryClientProvider>,
  );
}

describe('Phase 3 shared schemas', () => {
  it('validates automations, alerts, channels, and mcp project settings', () => {
    expect(
      automationInputSchema.safeParse({
        name: 'Auto dispatch',
        trigger: { type: 'event', event: 'room_started' },
        conditions: [{ field: 'room', op: 'glob', value: 'support-*' }],
        actions: [{ type: 'dispatch_agent', agentName: 'support-agent' }],
      }).success,
    ).toBe(true);

    expect(
      automationInputSchema.safeParse({
        name: 'Bad schedule',
        trigger: { type: 'schedule', cron: '0 9 * * *' },
        conditions: [{ field: 'room', op: 'eq', value: 'a' }],
        actions: [{ type: 'end_room' }],
      }).success,
    ).toBe(false);

    expect(
      alertRuleInputSchema.safeParse({
        name: 'Stalled webhooks',
        kind: 'webhooks_stalled',
        threshold: 10,
        windowMinutes: 10,
      }).success,
    ).toBe(true);

    expect(
      channelInputSchema.safeParse({
        type: 'slack',
        name: 'ops-slack',
        urlRef: 'ALERTS_SLACK_URL',
      }).success,
    ).toBe(true);

    const settings = projectSettingsSchema.parse({});
    expect(settings.mcp).toEqual({ allowed: true, writeAllowed: true });
  });
});

describe('ShortcutsSheet', () => {
  it('opens on "?" outside inputs and ignores "?" while typing', async () => {
    wrap(
      <div>
        <input aria-label="search" />
        <ShortcutsSheet />
      </div>,
    );

    const input = screen.getByLabelText('search');
    fireEvent.keyDown(input, { key: '?' });
    expect(screen.queryByRole('dialog')).toBeNull();

    fireEvent.keyDown(window, { key: '?' });
    await waitFor(() => expect(screen.getByRole('dialog')).not.toBeNull());
  });
});

describe('SavedViewsBar', () => {
  it('lists saved views and applies params when clicked', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          items: [
            {
              id: '00000000-0000-0000-0000-000000000001',
              name: 'VIP rooms',
              params: { range: '24h', room: 'vip' },
              createdAt: '2026-12-20T00:00:00.000Z',
            },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      ),
    );
    const onApply = vi.fn();
    wrap(
      <SavedViewsBar project="demo" scope="sessions" params={{ range: '7d' }} onApply={onApply} />,
    );

    const btn = await screen.findByRole('button', { name: 'VIP rooms' });
    fireEvent.click(btn);
    expect(onApply).toHaveBeenCalledWith({ range: '24h', room: 'vip' });
    fetchMock.mockRestore();
  });
});

describe('PlatformMcpSection', () => {
  it('disables switches when MCP_ENABLED=false in deployment env', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          env: { enabled: false, writeEnabled: false },
          settings: { enabled: true, writeEnabled: true },
          endpoint: 'https://console.example.com/mcp',
          resourceMetadata: 'https://console.example.com/.well-known/oauth-protected-resource',
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      ),
    );

    wrap(<PlatformMcpSection enabled />);
    const checkbox = await screen.findAllByRole('checkbox');
    expect((checkbox[0] as HTMLInputElement).disabled).toBe(true);
    expect((checkbox[1] as HTMLInputElement).disabled).toBe(true);
    fetchMock.mockRestore();
  });
});

describe('McpPage', () => {
  it('shows endpoints, switches setup tabs, and filters tools', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          endpoint: 'https://console.example.com/mcp',
          resourceMetadata: 'https://console.example.com/.well-known/oauth-protected-resource',
          issuer: 'https://kc.example.com/realms/livekit',
          platformEnabled: true,
          platformWriteEnabled: true,
          projectAllowed: true,
          projectWriteAllowed: true,
          effectiveEnabled: true,
          effectiveWriteEnabled: true,
          tools: [
            {
              name: 'list_egress_presets',
              title: 'List egress presets',
              description: 'Saved recording presets.',
              permission: 'egress:read',
              kind: 'read',
              scoped: true,
              allowed: true,
            },
            {
              name: 'end_room',
              title: 'End a room',
              description: 'Disconnect everyone.',
              permission: 'rooms:write',
              kind: 'destructive',
              scoped: true,
              allowed: false,
            },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      ),
    );

    wrap(<McpPage project="demo" />);
    expect(await screen.findByText(/claude mcp add --transport http/)).toBeTruthy();
    expect(screen.getByText('list_egress_presets')).toBeTruthy();
    expect(screen.getByText('end_room')).toBeTruthy();

    fireEvent.click(screen.getByRole('tab', { name: 'إعداد JSON' }));
    expect(screen.getByText(/"mcpServers"/)).toBeTruthy();

    fireEvent.click(screen.getByLabelText('الأدوات المتاحة ليا فقط'));
    expect(screen.getByText('list_egress_presets')).toBeTruthy();
    expect(screen.queryByText('end_room')).toBeNull();

    fetchMock.mockRestore();
  });
});
