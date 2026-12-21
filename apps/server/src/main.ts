import http from 'node:http';
import { loadConfig } from './config.js';
import { createLogger } from './logger.js';
import { createDatabases } from './db/client.js';
import { migrate } from './db/migrate.js';
import { Sealer } from './auth/crypto.js';
import { OidcService } from './auth/oidc.js';
import { SessionStore } from './auth/sessions.js';
import { applyBootstrap, loadBootstrapFile } from './bootstrap/connections.js';
import { EventBus } from './events/bus.js';
import { WebhookPipeline } from './events/webhooks.js';
import { buildApp } from './http/app.js';
import { LiveKitAdapter } from './livekit/adapter.js';
import { AuditWriter } from './services/audit.js';
import { EventsService } from './services/events.js';
import { ProjectRegistry } from './services/projects.js';
import { RoomService } from './services/rooms.js';
import { AuditLogService } from './services/auditLog.js';
import { PlatformService } from './services/platform.js';
import { OverviewService } from './services/overview.js';
import { WhereIsService } from './services/whereIs.js';
import { SessionService } from './services/sessions.js';
import { StorageService } from './services/storage.js';
import { EgressService } from './services/egress.js';
import { RecordingService } from './services/recordings.js';
import { IngressService } from './services/ingress.js';
import { TokenService } from './services/tokens.js';
import { WebhookViewerService } from './services/webhookViewer.js';
import { S3ObjectStore } from './storage/s3.js';
import { SipService } from './services/sip.js';
import { AgentService } from './services/agents.js';
import { ConsoleEventWriter, WideEventService } from './services/wideEvents.js';
import { autoRecordHook, loadPlatformTelemetry, SettingsService } from './services/settings.js';
import { senderFor, testExport } from './otel/export.js';
import { startTelemetry } from './telemetry/index.js';
import { startJobs } from './jobs/worker.js';
import { AlertService } from './services/alerts.js';
import { AutomationEngine, AutomationService } from './services/automations.js';
import { ListViewService } from './services/listViews.js';
import { ChannelService, Notifier } from './services/notify.js';
import { PlatformSettingsService } from './services/platformSettings.js';
import { FlowService } from './services/flows.js';
import { loadProjectSettings } from './services/settings.js';
import { Deprovisioner } from './services/deprovision.js';
import { KeycloakAdmin } from './auth/keycloakAdmin.js';
import { McpRateLimiter } from './mcp/server.js';

/** One image, three roles (doc/11 §4.1): ROLE=api | jobs | migrate (or `main.js migrate`). */
async function main() {
  const cfg = loadConfig();
  const role = process.argv[2] === 'migrate' ? 'migrate' : cfg.ROLE;
  const log = createLogger(cfg.LOG_LEVEL, cfg.NODE_ENV === 'development' && process.stdout.isTTY);

  if (role === 'migrate') {
    const url = cfg.DATABASE_URL_MIGRATE;
    if (!url) throw new Error('DATABASE_URL_MIGRATE is required for migrate');
    const files = await migrate(url, log);
    log.info({ migrations: files.length }, 'database is up to date');
    return;
  }

  const db = createDatabases(cfg.DATABASE_URL, cfg.DATABASE_URL_JOBS);
  const registry = new ProjectRegistry(db.system);
  const livekit = new LiveKitAdapter(cfg.SECRETS_DIR);
  const audit = new AuditWriter(db.system, log);
  const sealer = new Sealer(cfg.SESSION_ENC_KEY);
  const sessions = new SessionStore(
    db.system,
    sealer,
    cfg.SESSION_IDLE_MINUTES * 60_000,
    cfg.SESSION_ABSOLUTE_HOURS * 3600_000,
  );

  if (cfg.CONNECTIONS_BOOTSTRAP) {
    await applyBootstrap(db.system, await loadBootstrapFile(cfg.CONNECTIONS_BOOTSTRAP), log);
  }

  const stopTelemetry = await startTelemetry(
    cfg,
    process.env['npm_package_version'] ?? '0.0.0',
    role,
  );
  const shutdown: Array<() => Promise<void>> = [() => db.close(), stopTelemetry];

  if (role === 'jobs') {
    const stop = await startJobs({ cfg, log, db, registry, livekit, audit, sessions });
    shutdown.unshift(stop);
    // Liveness endpoint for the jobs pod (doc/11 §4.1). Answers only while the process is up.
    const health = http.createServer((req, res) => {
      res.writeHead(req.url === '/healthz' ? 200 : 404).end();
    });
    health.listen(cfg.PORT, cfg.HOST);
    shutdown.unshift(() => new Promise<void>((resolve) => health.close(() => resolve())));
  } else {
    const oidc = await OidcService.create(cfg);
    const bus = new EventBus(cfg.DATABASE_URL_JOBS, log);
    await bus.start();
    shutdown.unshift(() => bus.stop());
    const roomService = new RoomService({
      livekit,
      audit,
      features: {
        participantMove: cfg.FEATURE_PARTICIPANT_MOVE,
        participantRpc: cfg.FEATURE_PARTICIPANT_RPC,
      },
    });
    const store = new S3ObjectStore(cfg.SECRETS_DIR);
    const storage = new StorageService(db.app, store, audit);
    const egress = new EgressService({ db: db.app, livekit, storage, store, audit });
    const sip = new SipService(db.app, livekit, audit);
    const agents = new AgentService(db.app, livekit, audit);
    const wideEvents = new WideEventService(db.app, audit);
    const history = new SessionService(db.app, audit);
    const auditLog = new AuditLogService(db.app, audit);
    const whereIs = new WhereIsService(db.app, roomService, audit);
    const overview = new OverviewService(db.app, roomService, audit);
    const notifier = new Notifier({
      secretsDir: cfg.SECRETS_DIR,
      smtpUrl: cfg.SMTP_URL,
      from: cfg.ALERTS_EMAIL_FROM,
    });
    const automationEngine = new AutomationEngine({
      pool: db.systemPool,
      registry,
      rooms: roomService,
      egress,
      agents,
      notifier,
      log,
    });
    const webhooks = new WebhookPipeline(
      db.systemPool,
      registry,
      livekit,
      log,
      autoRecordHook(db.systemPool, egress, log),
      (project, event) => automationEngine.onEvent(project, event),
    );
    const platformSettings = new PlatformSettingsService(
      db.systemPool,
      audit,
      { enabled: cfg.MCP_ENABLED, writeEnabled: cfg.MCP_WRITE_ENABLED },
      cfg.PUBLIC_URL,
    );
    const recordings = new RecordingService(db.app, storage, store, audit);
    const ingress = new IngressService(db.app, livekit, audit);
    const automations = new AutomationService(db.app, audit);
    const alerts = new AlertService(db.app, audit);
    const consoleEvents = new ConsoleEventWriter(db.systemPool, log);
    shutdown.unshift(() => consoleEvents.flush());
    const app = await buildApp({
      log,
      db,
      oidc,
      sessions,
      registry,
      rooms: roomService,
      history,
      auditLog,
      whereIs,
      overview,
      platform: new PlatformService(registry, livekit, audit, db.systemPool),
      auth: { cfg, oidc, sessions, sealer, audit },
      events: {
        bus,
        events: new EventsService(db.app, audit),
        webhooks,
      },
      media: {
        storage,
        egress,
        recordings,
        ingress,
        tokens: new TokenService(db.app, livekit, audit),
        webhooks: new WebhookViewerService(db.app, webhooks, audit),
        db: db.app,
      },
      ops: {
        sip,
        agents,
        wideEvents,
        settings: new SettingsService(db.app, db.systemPool, audit),
        traceLink: async () =>
          (await loadPlatformTelemetry(db.systemPool)).traceLinkTemplate ?? null,
        testExport: async () =>
          testExport(
            senderFor(await loadPlatformTelemetry(db.systemPool), cfg.SECRETS_DIR),
            cfg.DEPLOYMENT_ENVIRONMENT,
          ),
      },
      phase3: {
        automations,
        alerts,
        channels: new ChannelService(db.app, audit, notifier),
        listViews: new ListViewService(db.app, audit),
        platformSettings,
        rooms: roomService,
      },
      flows: {
        flows: new FlowService(db.app, audit),
      },
      mcp: {
        services: {
          registry,
          rooms: roomService,
          history,
          auditLog,
          whereIs,
          overview,
          egress,
          recordings,
          ingress,
          sip,
          agents,
          wideEvents,
          automations,
          alerts,
        },
        audit,
        limiter: new McpRateLimiter(),
        version: process.env['npm_package_version'] ?? '0.0.0',
        publicUrl: cfg.PUBLIC_URL,
        issuer: cfg.OIDC_ISSUER,
        gate: {
          platform: () => platformSettings.effectiveMcp(),
          project: async (p) => (await loadProjectSettings(db.systemPool, p.id)).mcp,
        },
      },
      ...(cfg.KEYCLOAK_EVENTS_SECRET
        ? {
            keycloakEvents: {
              secret: cfg.KEYCLOAK_EVENTS_SECRET,
              pool: db.systemPool,
              ...(cfg.KEYCLOAK_REALM ? { realm: cfg.KEYCLOAK_REALM } : {}),
              deprovision: (sub: string, source: 'event') =>
                new Deprovisioner({
                  pool: db.systemPool,
                  registry,
                  livekit,
                  sessions,
                  audit,
                  // Only deprovision() runs here; it never calls Keycloak.
                  keycloak: new KeycloakAdmin({
                    baseUrl: cfg.KEYCLOAK_ADMIN_URL ?? cfg.OIDC_ISSUER,
                    realm: cfg.KEYCLOAK_REALM ?? '',
                    clientId: cfg.KEYCLOAK_ADMIN_CLIENT_ID ?? '',
                    clientSecret: cfg.KEYCLOAK_ADMIN_CLIENT_SECRET ?? '',
                  }),
                  log,
                }).deprovision(sub, source),
            },
          }
        : {}),
      consoleEvents,
    });
    await app.listen({ host: cfg.HOST, port: cfg.PORT });
    shutdown.unshift(() => app.close());
  }

  for (const sig of ['SIGTERM', 'SIGINT'] as const) {
    process.once(sig, async () => {
      log.info({ sig }, 'shutting down');
      for (const fn of shutdown)
        await fn().catch((err) => log.error({ err }, 'shutdown step failed'));
      process.exit(0);
    });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
