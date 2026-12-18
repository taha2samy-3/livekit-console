import {
  mcpPlatformSettingsSchema,
  type McpPlatformSettings,
  type McpStatusDto,
} from '@lkc/shared';
import type pg from 'pg';
import type { Actor } from '../auth/actor.js';
import type { AuditWriter } from './audit.js';
import { assertPermission, audited } from './authz.js';

const CACHE_MS = 5_000;

/**
 * Platform-wide switches stored in `platform_settings` (doc/10 §5). The MCP switch sits under the
 * deployment's MCP_ENABLED / MCP_WRITE_ENABLED: the platform admin can turn MCP off at runtime,
 * never on when the deployment turned it off.
 */
export class PlatformSettingsService {
  private cache: { at: number; mcp: McpPlatformSettings } | null = null;

  constructor(
    private readonly pool: Pick<pg.Pool, 'query'>,
    private readonly audit: AuditWriter,
    private readonly env: { enabled: boolean; writeEnabled: boolean },
    private readonly publicUrl: string,
  ) {}

  private async loadMcp(): Promise<McpPlatformSettings> {
    if (this.cache && Date.now() - this.cache.at < CACHE_MS) return this.cache.mcp;
    const { rows } = await this.pool.query<{ value: unknown }>(
      `SELECT value FROM platform_settings WHERE key = 'mcp'`,
    );
    const r = mcpPlatformSettingsSchema.safeParse(rows[0]?.value ?? {});
    const mcp = r.success ? r.data : mcpPlatformSettingsSchema.parse({});
    this.cache = { at: Date.now(), mcp };
    return mcp;
  }

  /** What the MCP route enforces. No actor: called before the tool runs. */
  async effectiveMcp(): Promise<{ enabled: boolean; writeEnabled: boolean }> {
    const s = await this.loadMcp();
    const enabled = this.env.enabled && s.enabled;
    return { enabled, writeEnabled: enabled && this.env.writeEnabled && s.writeEnabled };
  }

  async mcpStatus(actor: Actor): Promise<McpStatusDto> {
    await assertPermission(this.audit, actor, null, 'platform:admin', 'platform.mcp.get');
    const base = this.publicUrl.replace(/\/+$/, '');
    return {
      env: this.env,
      settings: await this.loadMcp(),
      endpoint: `${base}/mcp`,
      resourceMetadata: `${base}/.well-known/oauth-protected-resource`,
    };
  }

  async setMcp(actor: Actor, raw: unknown): Promise<McpStatusDto> {
    await assertPermission(this.audit, actor, null, 'platform:admin', 'platform.mcp.update');
    const next = mcpPlatformSettingsSchema.parse(raw);
    await audited(
      this.audit,
      { actor, projectId: null, action: 'platform.mcp.update', details: next },
      async () => {
        await this.pool.query(
          `INSERT INTO platform_settings (key, value) VALUES ('mcp', $1::jsonb)
           ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
          [JSON.stringify(next)],
        );
        this.cache = null;
      },
    );
    return this.mcpStatus(actor);
  }
}
