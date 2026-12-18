-- Phase 3 (doc/22): MCP kill switches, automations, notification channels, in-console alerts,
-- saved views for every list page, and Keycloak event dedupe. 0001–0003 are never edited (R12).

-- ───────────── Platform settings (MCP kill switches, doc/10 §5) ─────────────
CREATE TABLE platform_settings (
  key        text PRIMARY KEY,
  value      jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- ───────────── Notification channels (doc/12 §5) ─────────────
-- config holds a secret *reference* for URLs (R5), or the e-mail recipients.
CREATE TABLE notification_channels (
  id             uuid PRIMARY KEY DEFAULT console_uuidv7(),
  project_id     uuid NOT NULL REFERENCES projects (id),
  name           text NOT NULL,
  type           text NOT NULL CHECK (type IN ('webhook', 'slack', 'email')),
  config         jsonb NOT NULL,
  created_by_sub text,
  created_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (project_id, name)
);

-- ───────────── Automations (doc/15 §2) ─────────────
CREATE TABLE automations (
  id             uuid PRIMARY KEY DEFAULT console_uuidv7(),
  project_id     uuid NOT NULL REFERENCES projects (id),
  name           text NOT NULL,
  enabled        boolean NOT NULL DEFAULT true,
  trigger        jsonb NOT NULL,
  conditions     jsonb NOT NULL DEFAULT '[]',
  actions        jsonb NOT NULL,
  created_by_sub text,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  last_run_at    timestamptz,
  last_status    text,
  UNIQUE (project_id, name)
);
CREATE INDEX automations_trigger_idx ON automations (project_id, (trigger ->> 'type'), (trigger ->> 'event'))
  WHERE enabled;

CREATE TABLE automation_runs (
  id            uuid PRIMARY KEY DEFAULT console_uuidv7(),
  automation_id uuid NOT NULL REFERENCES automations (id) ON DELETE CASCADE,
  project_id    uuid NOT NULL REFERENCES projects (id),
  at            timestamptz NOT NULL DEFAULT now(),
  -- webhook event id, or 'schedule:<minute>' so one schedule tick runs once (dedupe key)
  trigger       text NOT NULL,
  status        text NOT NULL CHECK (status IN ('success', 'skipped', 'error')),
  detail        jsonb NOT NULL DEFAULT '{}',
  UNIQUE (automation_id, trigger)
);
CREATE INDEX automation_runs_recent_idx ON automation_runs (automation_id, at DESC);
CREATE INDEX automation_runs_at_idx ON automation_runs (at);

-- ───────────── In-console alerts (doc/12 §5) ─────────────
CREATE TABLE alert_rules (
  id             uuid PRIMARY KEY DEFAULT console_uuidv7(),
  project_id     uuid NOT NULL REFERENCES projects (id),
  name           text NOT NULL,
  kind           text NOT NULL,
  enabled        boolean NOT NULL DEFAULT true,
  threshold      double precision NOT NULL,
  window_minutes int NOT NULL,
  channel_ids    uuid[] NOT NULL DEFAULT '{}',
  state          text NOT NULL DEFAULT 'ok' CHECK (state IN ('ok', 'firing')),
  last_value     double precision,
  last_eval_at   timestamptz,
  last_change_at timestamptz,
  created_by_sub text,
  created_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (project_id, name)
);

CREATE TABLE alert_events (
  id         uuid PRIMARY KEY DEFAULT console_uuidv7(),
  rule_id    uuid NOT NULL REFERENCES alert_rules (id) ON DELETE CASCADE,
  project_id uuid NOT NULL REFERENCES projects (id),
  at         timestamptz NOT NULL DEFAULT now(),
  state      text NOT NULL CHECK (state IN ('ok', 'firing')),
  value      double precision NOT NULL,
  message    text NOT NULL,
  notified   jsonb NOT NULL DEFAULT '[]'
);
CREATE INDEX alert_events_project_idx ON alert_events (project_id, at DESC);

-- ───────────── Saved views on every list page (P3-09) ─────────────
ALTER TABLE saved_views ADD COLUMN scope text NOT NULL DEFAULT 'events';
ALTER TABLE saved_views DROP CONSTRAINT saved_views_project_id_name_key;
ALTER TABLE saved_views ADD CONSTRAINT saved_views_project_scope_name_key UNIQUE (project_id, scope, name);

-- ───────────── Keycloak event listener (P3-07): replay protection ─────────────
CREATE TABLE keycloak_events (
  id          text PRIMARY KEY,
  sub         text NOT NULL,
  type        text NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX keycloak_events_received_idx ON keycloak_events (received_at);

-- ───────────── RLS ─────────────
ALTER TABLE notification_channels ENABLE ROW LEVEL SECURITY;
ALTER TABLE automations           ENABLE ROW LEVEL SECURITY;
ALTER TABLE automation_runs       ENABLE ROW LEVEL SECURITY;
ALTER TABLE alert_rules           ENABLE ROW LEVEL SECURITY;
ALTER TABLE alert_events          ENABLE ROW LEVEL SECURITY;
CREATE POLICY scoped ON notification_channels USING (console_project_visible(project_id));
CREATE POLICY scoped ON automations           USING (console_project_visible(project_id));
CREATE POLICY scoped ON automation_runs       USING (console_project_visible(project_id));
CREATE POLICY scoped ON alert_rules           USING (console_project_visible(project_id));
CREATE POLICY scoped ON alert_events          USING (console_project_visible(project_id));

-- ───────────── Grants ─────────────
-- platform_settings: read by the MCP route (system pool) and written by the platform service after
-- a platform:admin check; no project data, so no RLS.
GRANT SELECT, INSERT, UPDATE ON platform_settings TO console_app, console_jobs;
GRANT SELECT, INSERT, UPDATE, DELETE ON notification_channels, automations, alert_rules TO console_app;
GRANT SELECT ON automation_runs, alert_events TO console_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON notification_channels, automations, automation_runs,
  alert_rules, alert_events, keycloak_events TO console_jobs;
