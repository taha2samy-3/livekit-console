import { channelInputSchema, type ChannelDto, type ChannelInput } from '@lkc/shared';
import { sql } from 'drizzle-orm';
import nodemailer from 'nodemailer';
import type pg from 'pg';
import type { Actor } from '../auth/actor.js';
import { scoped, type Db } from '../db/client.js';
import { resolveSecret } from '../livekit/adapter.js';
import type { AuditWriter } from './audit.js';
import { assertPermission, audited } from './authz.js';
import { isDuplicate, notFound, ServiceError } from './errors.js';
import type { ProjectContext } from './projects.js';

export type Notification = {
  title: string;
  text: string;
  severity: 'info' | 'warning' | 'critical' | 'resolved';
  project: string;
  link?: string;
};

type ChannelRow = {
  id: string;
  project_id: string;
  name: string;
  type: 'webhook' | 'slack' | 'email';
  config: { urlRef?: string; to?: string[] };
  created_at: Date;
};

export type NotifierOptions = {
  secretsDir?: string | undefined;
  smtpUrl?: string | undefined;
  from: string;
  fetchFn?: typeof fetch;
  timeoutMs?: number;
};

/** Sends one notification to one channel. Secrets are resolved at send time (R5). */
export class Notifier {
  private mailer: nodemailer.Transporter | null = null;
  constructor(private readonly o: NotifierOptions) {}

  private async post(url: string, body: unknown): Promise<void> {
    if (!/^https?:\/\//.test(url)) throw new Error('channel URL must be http(s)');
    const res = await (this.o.fetchFn ?? fetch)(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(this.o.timeoutMs ?? 5_000),
      redirect: 'error',
    });
    if (!res.ok) throw new Error(`channel answered HTTP ${res.status}`);
  }

  async send(c: Pick<ChannelRow, 'type' | 'config'>, n: Notification): Promise<void> {
    if (c.type === 'email') {
      if (!this.o.smtpUrl) throw new Error('SMTP_URL is not set');
      this.mailer ??= nodemailer.createTransport(this.o.smtpUrl);
      await this.mailer.sendMail({
        from: this.o.from,
        to: c.config.to ?? [],
        subject: `[${n.severity}] ${n.title}`,
        text: `${n.text}\n\nProject: ${n.project}${n.link ? `\n${n.link}` : ''}\n`,
      });
      return;
    }
    const url = resolveSecret(c.config.urlRef ?? '', process.env, this.o.secretsDir);
    if (c.type === 'slack') {
      const icon = { info: 'ℹ️', warning: '⚠️', critical: '🚨', resolved: '✅' }[n.severity];
      await this.post(url, {
        text: `${icon} *${n.title}* (${n.project})\n${n.text}${n.link ? `\n<${n.link}|Open in Console>` : ''}`,
      });
      return;
    }
    await this.post(url, { source: 'livekit-console', ...n, at: new Date().toISOString() });
  }
}

const iso = (v: Date | string): string => (v instanceof Date ? v.toISOString() : String(v));

const dto = (r: ChannelRow): ChannelDto => ({
  id: r.id,
  name: r.name,
  type: r.type,
  target: r.type === 'email' ? (r.config.to ?? []).join(', ') : (r.config.urlRef ?? ''),
  createdAt: iso(r.created_at),
});

/** Notification channels per project (doc/12 §5). Managed with alerts:write; used by alerts and automations. */
export class ChannelService {
  constructor(
    private readonly db: Db,
    private readonly audit: AuditWriter,
    private readonly notifier: Notifier,
  ) {}

  private scope(actor: Actor, p: ProjectContext) {
    return { projectIds: [p.id], isPlatformAdmin: actor.isPlatformAdmin };
  }

  async list(actor: Actor, p: ProjectContext): Promise<ChannelDto[]> {
    await assertPermission(this.audit, actor, p.id, 'alerts:read', 'channel.list');
    const res = await scoped(this.db, this.scope(actor, p), (tx) =>
      tx.execute<ChannelRow>(
        sql`SELECT * FROM notification_channels WHERE project_id = ${p.id} ORDER BY name`,
      ),
    );
    return res.rows.map(dto);
  }

  async create(actor: Actor, p: ProjectContext, raw: ChannelInput): Promise<ChannelDto> {
    await assertPermission(this.audit, actor, p.id, 'alerts:write', 'channel.create');
    const i = channelInputSchema.parse(raw);
    const config = i.type === 'email' ? { to: i.to } : { urlRef: i.urlRef };
    return audited(
      this.audit,
      {
        actor,
        projectId: p.id,
        action: 'channel.create',
        target: { type: 'channel', id: i.name },
        details: { type: i.type, ...config },
      },
      async () => {
        try {
          const res = await scoped(this.db, this.scope(actor, p), (tx) =>
            tx.execute<ChannelRow>(sql`
              INSERT INTO notification_channels (project_id, name, type, config, created_by_sub)
              VALUES (${p.id}, ${i.name}, ${i.type}, ${JSON.stringify(config)}::jsonb, ${actor.sub})
              RETURNING *`),
          );
          return dto(res.rows[0]!);
        } catch (err) {
          if (isDuplicate(err))
            throw new ServiceError('conflict', 'Conflict', 'A channel with this name exists');
          throw err;
        }
      },
    );
  }

  async remove(actor: Actor, p: ProjectContext, id: string): Promise<void> {
    await assertPermission(this.audit, actor, p.id, 'alerts:write', 'channel.delete', {
      type: 'channel',
      id,
    });
    await audited(
      this.audit,
      { actor, projectId: p.id, action: 'channel.delete', target: { type: 'channel', id } },
      async () => {
        const res = await scoped(this.db, this.scope(actor, p), (tx) =>
          tx.execute(
            sql`DELETE FROM notification_channels WHERE project_id = ${p.id} AND id = ${id}::uuid`,
          ),
        );
        if (!res.rowCount) throw notFound('Channel');
      },
    );
  }

  /** Sends a test message; the error (never the secret) is returned to the admin. */
  async test(
    actor: Actor,
    p: ProjectContext,
    id: string,
  ): Promise<{ ok: boolean; error?: string }> {
    await assertPermission(this.audit, actor, p.id, 'alerts:write', 'channel.test', {
      type: 'channel',
      id,
    });
    const res = await scoped(this.db, this.scope(actor, p), (tx) =>
      tx.execute<ChannelRow>(
        sql`SELECT * FROM notification_channels WHERE project_id = ${p.id} AND id = ${id}::uuid`,
      ),
    );
    const row = res.rows[0];
    if (!row) throw notFound('Channel');
    try {
      await this.notifier.send(row, {
        title: 'Test notification',
        text: `Sent by ${actor.name} from the LiveKit Console.`,
        severity: 'info',
        project: p.slug,
      });
      await this.audit.write({
        actor,
        projectId: p.id,
        action: 'channel.test',
        targetType: 'channel',
        targetId: id,
        result: 'success',
      });
      return { ok: true };
    } catch (err) {
      const error = (err as Error).message;
      await this.audit.write({
        actor,
        projectId: p.id,
        action: 'channel.test',
        targetType: 'channel',
        targetId: id,
        result: 'error',
        details: { error },
      });
      return { ok: false, error };
    }
  }
}

/** For jobs: send to a list of channel ids of one project; returns per-channel outcomes. */
export async function notifyChannels(
  pool: Pick<pg.Pool, 'query'>,
  notifier: Notifier,
  projectId: string,
  channelIds: string[],
  n: Notification,
): Promise<Array<{ channelId: string; ok: boolean; error?: string }>> {
  if (!channelIds.length) return [];
  const { rows } = await pool.query<ChannelRow>(
    `SELECT * FROM notification_channels WHERE project_id = $1 AND id = ANY($2::uuid[])`,
    [projectId, channelIds],
  );
  return Promise.all(
    rows.map(async (c) => {
      try {
        await notifier.send(c, n);
        return { channelId: c.id, ok: true };
      } catch (err) {
        return { channelId: c.id, ok: false, error: (err as Error).message };
      }
    }),
  );
}
