import { PgBoss } from 'pg-boss';
import type { Logger } from 'pino';
import type { Config } from '../config.js';
import type { Databases } from '../db/client.js';
import type { LiveKitAdapter } from '../livekit/adapter.js';
import type { AuditWriter } from '../services/audit.js';
import type { ProjectRegistry } from '../services/projects.js';
import type { SessionStore } from '../auth/sessions.js';
import { reconcileRooms, runRetention } from './reconcile.js';

export type JobDeps = {
  cfg: Config;
  log: Logger;
  db: Databases;
  registry: ProjectRegistry;
  livekit: LiveKitAdapter;
  audit: AuditWriter;
  sessions: SessionStore;
};

type JobDef = { name: string; cron: string; run: () => Promise<unknown> };

/**
 * Jobs worker (ROLE=jobs, doc/01 §2.3). pg-boss keeps schedules in Postgres and guarantees one
 * run per tick even with several replicas. Uses the console_jobs role (BYPASSRLS).
 */
export async function startJobs(d: JobDeps): Promise<() => Promise<void>> {
  const boss = new PgBoss({ connectionString: d.cfg.DATABASE_URL_JOBS, schema: 'pgboss' });
  boss.on('error', (err) => d.log.error({ err }, 'pg-boss error'));
  await boss.start();

  const jobs: JobDef[] = [
    {
      name: 'reconcile-rooms',
      cron: '* * * * *',
      run: () =>
        reconcileRooms({
          pool: d.db.systemPool,
          registry: d.registry,
          livekit: d.livekit,
          log: d.log,
        }),
    },
    { name: 'retention', cron: '17 3 * * *', run: () => runRetention(d.db.systemPool, d.log) },
    { name: 'purge-sessions', cron: '*/30 * * * *', run: () => d.sessions.purgeExpired() },
  ];

  for (const job of jobs) {
    await boss.createQueue(job.name);
    await boss.schedule(job.name, job.cron);
    await boss.work(job.name, async () => {
      const started = Date.now();
      try {
        await job.run();
      } finally {
        d.log.debug({ job: job.name, ms: Date.now() - started }, 'job run');
      }
    });
  }
  // Partitions must exist before the first webhook of a new month.
  await runRetention(d.db.systemPool, d.log).catch((err) =>
    d.log.error({ err }, 'initial retention failed'),
  );
  d.log.info({ jobs: jobs.map((j) => j.name) }, 'jobs worker started');
  return () => boss.stop({ graceful: true, timeout: 20_000 });
}
