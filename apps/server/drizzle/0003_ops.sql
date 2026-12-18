-- Phase 2 M3–M6 (doc/20): agent health, ingress status, saved views, job cursors, per-project
-- OTel export state, and the Idempotency-Key store. 0001 and 0002 are never edited (R12).

-- ───────────── Agents: health from the jobs worker (doc/06 §2.10) ─────────────
ALTER TABLE agent_definitions
  ADD COLUMN health_ok         boolean,
  ADD COLUMN health_checked_at timestamptz,
  ADD COLUMN health_error      text;

-- ───────────── Ingress: live status from webhooks (ingress_started / ingress_ended) ─────────────
ALTER TABLE ingress_items
  ADD COLUMN status     text,
  ADD COLUMN status_at  timestamptz;

-- ───────────── Explorer saved views (doc/06 §2.5b) ─────────────
CREATE TABLE saved_views (
  id             uuid PRIMARY KEY DEFAULT console_uuidv7(),
  project_id     uuid NOT NULL REFERENCES projects (id),
  name           text NOT NULL,
  query          jsonb NOT NULL,
  created_by_sub text,
  created_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (project_id, name)
);

-- ───────────── Cursors for incremental jobs (wide-events builder) ─────────────
CREATE TABLE job_cursors (
  name       text PRIMARY KEY,
  cursor_ts  timestamptz NOT NULL,
  cursor_id  text NOT NULL DEFAULT '',
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- ───────────── OTel export state per project and stream (doc/12 §3.5) ─────────────
-- otel_export_state (0002) has one row per stream; the export is opt-in per project, and a
-- re-export moves one project's cursor back, so the cursor lives per (project, stream).
CREATE TABLE otel_export_cursors (
  project_id      uuid NOT NULL REFERENCES projects (id),
  stream          text NOT NULL CHECK (stream IN ('room_spans', 'wide_events', 'webhook_events', 'audit')),
  cursor_ts       timestamptz NOT NULL,
  cursor_id       text NOT NULL DEFAULT '',
  last_success_at timestamptz,
  last_error      text,
  failures        int NOT NULL DEFAULT 0,
  PRIMARY KEY (project_id, stream)
);

-- ───────────── Idempotency-Key for sensitive POSTs (doc/09 §1) ─────────────
CREATE TABLE idempotency_keys (
  project_id uuid NOT NULL REFERENCES projects (id),
  key        text NOT NULL,
  actor_sub  text NOT NULL,
  route      text NOT NULL,
  response   jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (project_id, actor_sub, key)
);
CREATE INDEX idempotency_keys_created_idx ON idempotency_keys (created_at);

-- Explorer: the common "this type in this window" scan, newest first, with the kind for group-by.
CREATE INDEX wide_events_type_kind_idx ON wide_events (project_id, type, ts_end DESC) INCLUDE (kind, status, duration_ms);

-- ───────────── RLS ─────────────
ALTER TABLE saved_views         ENABLE ROW LEVEL SECURITY;
ALTER TABLE otel_export_cursors ENABLE ROW LEVEL SECURITY;
ALTER TABLE idempotency_keys    ENABLE ROW LEVEL SECURITY;
CREATE POLICY scoped ON saved_views         USING (console_project_visible(project_id));
CREATE POLICY scoped ON otel_export_cursors USING (console_project_visible(project_id));
CREATE POLICY scoped ON idempotency_keys    USING (console_project_visible(project_id));

-- ───────────── Grants ─────────────
GRANT SELECT, INSERT, UPDATE, DELETE ON saved_views, job_cursors, otel_export_cursors, idempotency_keys
  TO console_jobs;
GRANT SELECT, INSERT, UPDATE, DELETE ON saved_views TO console_app;
GRANT SELECT, INSERT ON idempotency_keys TO console_app;
-- Re-export moves a project's cursor back; status is shown in settings.
GRANT SELECT, INSERT, UPDATE ON otel_export_cursors TO console_app;

-- telemetry_settings (0002) had no grants. Both roles go through services that check permissions
-- first (platform admin or telemetry:settings); the export job reads it.
GRANT SELECT, INSERT, UPDATE ON telemetry_settings TO console_jobs, console_app;
