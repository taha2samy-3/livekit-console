import { instruments, withSpan } from '../telemetry/index.js';
import { PgBoss } from 'pg-boss';
import type { Logger } from 'pino';
import type { Config } from '../config.js';
import type { Databases } from '../db/client.js';
import type { LiveKitAdapter } from '../livekit/adapter.js';
import type { AuditWriter } from '../services/audit.js';
import type { ProjectRegistry } from '../services/projects.js';
import type { SessionStore } from '../auth/sessions.js';
import { KeycloakAdmin } from '../auth/keycloakAdmin.js';
import { Deprovisioner } from '../services/deprovision.js';
import { reconcileEgress, reconcileRooms, runRetention } from './reconcile.js';
import { runRecordingRetention } from '../services/recordings.js';
import { S3ObjectStore } from '../storage/s3.js';
import { buildWideEvents, ConsoleEventWriter, wideEventRetention } from '../services/wideEvents.js';
import { checkAgentHealth } from '../services/agents.js';
import { runOtelExport } from '../otel/export.js';
import { IDEMPOTENCY_TTL_HOURS } from '../services/idempotency.js';
import { AgentService } from '../services/agents.js';
import { alertEventRetention, evaluateAlerts } from '../services/alerts.js';
import { AutomationEngine, automationRunRetention } from '../services/automations.js';
import { EgressService } from '../services/egress.js';
import { Notifier } from '../services/notify.js';
import { RoomService } from '../services/rooms.js';
import { StorageService } from '../services/storage.js';
import { keycloakEventRetention } from '../http/routes/keycloakEvents.js';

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

  // Phase 3: schedules for automations and the in-console alert evaluator (doc/22).
  const notifier = new Notifier({
    secretsDir: d.cfg.SECRETS_DIR,
    smtpUrl: d.cfg.SMTP_URL,
    from: d.cfg.ALERTS_EMAIL_FROM,
  });
  const store = new S3ObjectStore(d.cfg.SECRETS_DIR);
  const automations = new AutomationEngine({
    pool: d.db.systemPool,
    registry: d.registry,
    rooms: new RoomService({ livekit: d.livekit, audit: d.audit }),
    egress: new EgressService({
      db: d.db.app,
      livekit: d.livekit,
      storage: new StorageService(d.db.app, store, d.audit),
      store,
      audit: d.audit,
    }),
    agents: new AgentService(d.db.app, d.livekit, d.audit),
    notifier,
    log: d.log,
  });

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
    {
      name: 'reconcile-egress',
      cron: '* * * * *',
      run: () =>
        reconcileEgress({
          pool: d.db.systemPool,
          registry: d.registry,
          livekit: d.livekit,
          log: d.log,
        }),
    },
    {
      name: 'recordings-retention',
      cron: '37 3 * * *',
      run: () =>
        runRecordingRetention(d.db.systemPool, new S3ObjectStore(d.cfg.SECRETS_DIR), d.log),
    },
    { name: 'retention', cron: '17 3 * * *', run: () => runRetention(d.db.systemPool, d.log) },
    { name: 'purge-sessions', cron: '*/30 * * * *', run: () => d.sessions.purgeExpired() },
    // Phase 2 (doc/20 M3–M5)
    { name: 'wide-events', cron: '* * * * *', run: () => buildWideEvents(d.db.systemPool, d.log) },
    {
      name: 'wide-events-retention',
      cron: '47 3 * * *',
      run: async () => {
        await wideEventRetention(d.db.systemPool);
        await d.db.systemPool.query(
          `DELETE FROM idempotency_keys WHERE created_at < now() - make_interval(hours => $1)`,
          [IDEMPOTENCY_TTL_HOURS],
        );
        await automationRunRetention(d.db.systemPool);
        await alertEventRetention(d.db.systemPool);
        await keycloakEventRetention(d.db.systemPool);
      },
    },
    {
      name: 'agent-health',
      cron: '* * * * *',
      run: () => checkAgentHealth(d.db.systemPool, d.log),
    },
    {
      name: 'otel-export',
      cron: '* * * * *',
      run: () =>
        runOtelExport({
          pool: d.db.systemPool,
          log: d.log,
          piiSecret: d.cfg.OTEL_PII_KEY ?? d.cfg.SESSION_ENC_KEY,
          environment: d.cfg.DEPLOYMENT_ENVIRONMENT,
          secretsDir: d.cfg.SECRETS_DIR,
        }),
    },
    // Phase 3 (doc/22)
    {
      name: 'automation-schedules',
      cron: '* * * * *',
      run: () => automations.runSchedules(new Date()),
    },
    {
      name: 'alerts',
      cron: '* * * * *',
      run: () =>
        evaluateAlerts({
          pool: d.db.systemPool,
          registry: d.registry,
          notifier,
          log: d.log,
          publicUrl: d.cfg.PUBLIC_URL,
        }),
    },
  ];
  // `console.job` wide events (doc/12 §4.4): one per run, written in batches.
  const jobEvents = new ConsoleEventWriter(d.db.systemPool, d.log, 5000);

  // Deprovisioning layers 4 and 5 (doc/02 §5). Needs the Keycloak service account; without it
  // the jobs are skipped loudly, because users removed from Keycloak would stay in rooms.
  const { KEYCLOAK_ADMIN_URL: url, KEYCLOAK_REALM: realm } = d.cfg;
  const { KEYCLOAK_ADMIN_CLIENT_ID: clientId, KEYCLOAK_ADMIN_CLIENT_SECRET: clientSecret } = d.cfg;
  if (url && realm && clientId && clientSecret) {
    const dep = new Deprovisioner({
      pool: d.db.systemPool,
      registry: d.registry,
      livekit: d.livekit,
      sessions: d.sessions,
      audit: d.audit,
      keycloak: new KeycloakAdmin({ baseUrl: url, realm, clientId, clientSecret }),
      log: d.log,
    });
    await dep.check();
    jobs.push(
      { name: 'deprovision-poll', cron: '* * * * *', run: () => dep.pollEvents() },
      { name: 'deprovision-reconcile', cron: '*/5 * * * *', run: () => dep.reconcile() },
    );
  } else {
    d.log.warn('Keycloak admin credentials not set: deprovisioning jobs are DISABLED');
  }

  for (const job of jobs) {
    await boss.createQueue(job.name);
    await boss.schedule(job.name, job.cron);
    await boss.work(job.name, async () => {
      const started = Date.now();
      let outcome = 'ok';
      try {
        await withSpan(`job ${job.name}`, { 'job.name': job.name }, () => job.run());
      } catch (err) {
        outcome = 'error';
        d.log.error({ err, job: job.name }, 'job failed');
        throw err;
      } finally {
        instruments.jobRuns.add(1, { job: job.name, outcome });
        instruments.jobDuration.record((Date.now() - started) / 1000, { job: job.name });
        jobEvents.push({
          type: 'console.job',
          projectId: null,
          start: new Date(started),
          end: new Date(),
          status: outcome,
          attrs: { job: job.name },
        });
        d.log.debug({ job: job.name, ms: Date.now() - started }, 'job run');
      }
    });
  }
  // Partitions must exist before the first webhook of a new month.
  await runRetention(d.db.systemPool, d.log).catch((err) =>
    d.log.error({ err }, 'initial retention failed'),
  );
  d.log.info({ jobs: jobs.map((j) => j.name) }, 'jobs worker started');
  return async () => {
    await boss.stop({ graceful: true, timeout: 20_000 });
    await jobEvents.flush();
  };
}
