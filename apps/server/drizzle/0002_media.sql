-- Phase 2 tables (doc/08 §2.4–2.7, doc/12 §4.5): media, telephony, agents, usage, wide events, OTel export.
-- Same rules as 0001: every project-owned table carries project_id and the `scoped` RLS policy.

-- ───────────── Media (egress, recordings, ingress) ─────────────

-- Credentials never live here: credentials_ref names a Secret / env entry (R5, IMP-026).
CREATE TABLE storage_targets (
  id               uuid PRIMARY KEY DEFAULT console_uuidv7(),
  project_id       uuid NOT NULL REFERENCES projects (id),
  name             text NOT NULL,
  kind             text NOT NULL DEFAULT 's3' CHECK (kind = 's3'),
  bucket           text NOT NULL,
  region           text NOT NULL DEFAULT '',
  endpoint         text,                        -- NULL = AWS; set for SeaweedFS / any S3-compatible store
  force_path_style boolean NOT NULL DEFAULT false,
  path_prefix      text NOT NULL DEFAULT '',
  credentials_ref  text NOT NULL,
  created_by_sub   text,
  created_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (project_id, name)
);

CREATE TABLE egress_presets (
  id             uuid PRIMARY KEY DEFAULT console_uuidv7(),
  project_id     uuid NOT NULL REFERENCES projects (id),
  name           text NOT NULL,
  type           text NOT NULL CHECK (type IN ('room_composite', 'web', 'participant', 'track_composite', 'track')),
  options        jsonb NOT NULL DEFAULT '{}',
  created_by_sub text,
  created_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (project_id, name)
);

CREATE TABLE egress_jobs (
  egress_id      text PRIMARY KEY,
  project_id     uuid NOT NULL REFERENCES projects (id),
  room_name      text,                          -- without the project prefix (R6)
  type           text NOT NULL,
  status         text NOT NULL,
  request        jsonb NOT NULL DEFAULT '{}',   -- the original request, without secrets
  started_by_sub text,                          -- NULL = started outside the Console
  started_at     timestamptz,
  ended_at       timestamptz,
  error          text,
  updated_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX egress_jobs_project_idx ON egress_jobs (project_id, started_at DESC);
CREATE INDEX egress_jobs_active_idx ON egress_jobs (project_id) WHERE ended_at IS NULL;

CREATE TABLE recordings (
  id                uuid PRIMARY KEY DEFAULT console_uuidv7(),
  project_id        uuid NOT NULL REFERENCES projects (id),
  egress_id         text REFERENCES egress_jobs (egress_id),
  storage_target_id uuid NOT NULL REFERENCES storage_targets (id),
  object_key        text NOT NULL,
  content_type      text,
  duration_ms       bigint,
  size_bytes        bigint,
  created_at        timestamptz NOT NULL DEFAULT now(),
  expires_at        timestamptz,
  legal_hold        boolean NOT NULL DEFAULT false,
  deleted_at        timestamptz,
  UNIQUE (storage_target_id, object_key)
);
CREATE INDEX recordings_project_idx ON recordings (project_id, created_at DESC);
-- The retention job only looks at what may be deleted.
CREATE INDEX recordings_expiring_idx ON recordings (expires_at)
  WHERE deleted_at IS NULL AND legal_hold = false;

CREATE TABLE ingress_items (
  ingress_id     text PRIMARY KEY,
  project_id     uuid NOT NULL REFERENCES projects (id),
  name           text NOT NULL,
  type           text NOT NULL CHECK (type IN ('rtmp', 'whip', 'url')),
  room_name      text NOT NULL,                 -- without the project prefix (R6)
  created_by_sub text,
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ingress_items_project_idx ON ingress_items (project_id, created_at DESC);

-- ───────────── Telephony ─────────────

-- LiveKit has no notion of projects: this table is the only link from a SIP resource to its project.
CREATE TABLE sip_ownership (
  resource_id    text PRIMARY KEY,
  resource_type  text NOT NULL CHECK (resource_type IN ('inbound_trunk', 'outbound_trunk', 'dispatch_rule')),
  project_id     uuid NOT NULL REFERENCES projects (id),
  created_by_sub text,
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX sip_ownership_project_idx ON sip_ownership (project_id, resource_type);

CREATE TABLE sip_calls (
  id                   uuid PRIMARY KEY DEFAULT console_uuidv7(),
  project_id           uuid NOT NULL REFERENCES projects (id),
  sip_call_id          text NOT NULL UNIQUE,
  direction            text NOT NULL CHECK (direction IN ('inbound', 'outbound')),
  trunk_id             text,
  from_number          text,
  to_number            text,
  room_name            text,
  participant_identity text,
  status               text NOT NULL,
  started_at           timestamptz NOT NULL DEFAULT now(),
  ended_at             timestamptz,
  end_reason           text
);
CREATE INDEX sip_calls_project_idx ON sip_calls (project_id, started_at DESC);

-- ───────────── Agents and usage ─────────────

CREATE TABLE agent_definitions (
  id          uuid PRIMARY KEY DEFAULT console_uuidv7(),
  project_id  uuid NOT NULL REFERENCES projects (id),
  agent_name  text NOT NULL,
  description text NOT NULL DEFAULT '',
  health_url  text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (project_id, agent_name)
);

CREATE TABLE usage_snapshots (
  project_id          uuid NOT NULL REFERENCES projects (id),
  bucket_start        timestamptz NOT NULL,
  participant_minutes bigint NOT NULL DEFAULT 0,
  rooms               int NOT NULL DEFAULT 0,
  peak_participants   int NOT NULL DEFAULT 0,
  egress_minutes      bigint NOT NULL DEFAULT 0,
  sip_minutes         bigint NOT NULL DEFAULT 0,
  PRIMARY KEY (project_id, bucket_start)
);

-- ───────────── Wide events and OTel export (doc/12 §3, §4.5) ─────────────

CREATE TABLE wide_events (
  id          uuid NOT NULL DEFAULT console_uuidv7(),
  project_id  uuid,                             -- NULL = platform-level
  type        text NOT NULL,                    -- participant.session, room.session, console.request …
  ts_start    timestamptz NOT NULL,
  ts_end      timestamptz NOT NULL,
  duration_ms bigint,
  room_name   text,
  identity    text,
  kind        text,
  status      text,
  trace_id    text,
  attrs       jsonb NOT NULL DEFAULT '{}',
  PRIMARY KEY (id, ts_end)
) PARTITION BY RANGE (ts_end);
CREATE INDEX wide_events_type_idx ON wide_events (project_id, type, ts_end DESC);
CREATE INDEX wide_events_room_idx ON wide_events (project_id, room_name);
CREATE INDEX wide_events_identity_idx ON wide_events (project_id, identity);
CREATE INDEX wide_events_attrs_idx ON wide_events USING gin (attrs jsonb_path_ops);

CREATE TABLE otel_export_state (
  stream          text PRIMARY KEY CHECK (stream IN ('webhook_events', 'wide_events', 'room_spans', 'audit')),
  cursor_ts       timestamptz,
  cursor_id       uuid,
  last_success_at timestamptz,
  last_error      text,
  failures        int NOT NULL DEFAULT 0
);

-- scope = 'platform' or a project id (as text). Read and written by services that check permissions first.
CREATE TABLE telemetry_settings (
  scope    text PRIMARY KEY,
  settings jsonb NOT NULL
);

-- ───────────── Monthly partitions now include wide_events ─────────────
-- 0001 is never edited (R12): the two functions are replaced here with the longer table list.

CREATE OR REPLACE FUNCTION console_ensure_partitions(months_ahead int DEFAULT 3) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  t text;
  m date;
  part text;
BEGIN
  FOREACH t IN ARRAY ARRAY['webhook_events', 'participant_sessions', 'track_events', 'audit_log', 'wide_events'] LOOP
    FOR i IN -1..months_ahead LOOP
      m := (date_trunc('month', now()) + make_interval(months => i))::date;
      part := format('%s_%s', t, to_char(m, 'YYYYMM'));
      IF to_regclass(part) IS NULL THEN
        EXECUTE format('CREATE TABLE %I PARTITION OF %I FOR VALUES FROM (%L) TO (%L)',
                       part, t, m, (m + interval '1 month')::date);
      END IF;
    END LOOP;
  END LOOP;
END $$;

CREATE OR REPLACE FUNCTION console_drop_partitions_before(tbl text, cutoff timestamptz) RETURNS int
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  r record;
  dropped int := 0;
BEGIN
  IF tbl NOT IN ('webhook_events', 'participant_sessions', 'track_events', 'audit_log', 'wide_events') THEN
    RAISE EXCEPTION 'table % is not partitioned by month', tbl;
  END IF;
  FOR r IN
    SELECT c.relname AS name
    FROM pg_inherits i JOIN pg_class c ON c.oid = i.inhrelid JOIN pg_class p ON p.oid = i.inhparent
    WHERE p.relname = tbl AND c.relname ~ ('^' || tbl || '_[0-9]{6}$')
  LOOP
    IF (to_date(right(r.name, 6), 'YYYYMM') + interval '1 month') <= cutoff THEN
      EXECUTE format('DROP TABLE %I', r.name);
      dropped := dropped + 1;
    END IF;
  END LOOP;
  RETURN dropped;
END $$;

SELECT console_ensure_partitions(3);

-- ───────────── Row-Level Security ─────────────

ALTER TABLE storage_targets   ENABLE ROW LEVEL SECURITY;
ALTER TABLE egress_presets    ENABLE ROW LEVEL SECURITY;
ALTER TABLE egress_jobs       ENABLE ROW LEVEL SECURITY;
ALTER TABLE recordings        ENABLE ROW LEVEL SECURITY;
ALTER TABLE ingress_items     ENABLE ROW LEVEL SECURITY;
ALTER TABLE sip_ownership     ENABLE ROW LEVEL SECURITY;
ALTER TABLE sip_calls         ENABLE ROW LEVEL SECURITY;
ALTER TABLE agent_definitions ENABLE ROW LEVEL SECURITY;
ALTER TABLE usage_snapshots   ENABLE ROW LEVEL SECURITY;
ALTER TABLE wide_events       ENABLE ROW LEVEL SECURITY;

CREATE POLICY scoped ON storage_targets   USING (console_project_visible(project_id));
CREATE POLICY scoped ON egress_presets    USING (console_project_visible(project_id));
CREATE POLICY scoped ON egress_jobs       USING (console_project_visible(project_id));
CREATE POLICY scoped ON recordings        USING (console_project_visible(project_id));
CREATE POLICY scoped ON ingress_items     USING (console_project_visible(project_id));
CREATE POLICY scoped ON sip_ownership     USING (console_project_visible(project_id));
CREATE POLICY scoped ON sip_calls         USING (console_project_visible(project_id));
CREATE POLICY scoped ON agent_definitions USING (console_project_visible(project_id));
CREATE POLICY scoped ON usage_snapshots   USING (console_project_visible(project_id));
CREATE POLICY scoped ON wide_events       USING (console_project_visible(project_id));

-- ───────────── Grants ─────────────

-- The jobs role (BYPASSRLS) writes from webhooks, reconcilers, retention and exporters.
GRANT SELECT, INSERT, UPDATE, DELETE ON storage_targets, egress_presets, egress_jobs, recordings, ingress_items,
  sip_ownership, sip_calls, agent_definitions, usage_snapshots, wide_events, otel_export_state,
  telemetry_settings TO console_jobs;

-- The app role: CRUD on what users manage, read-only on what the system derives.
GRANT SELECT, INSERT, UPDATE, DELETE ON storage_targets, egress_presets, ingress_items, sip_ownership,
  agent_definitions, telemetry_settings TO console_app;
GRANT SELECT, INSERT, UPDATE ON egress_jobs, recordings TO console_app;
GRANT SELECT ON sip_calls, usage_snapshots, wide_events, otel_export_state TO console_app;
-- console.request wide events are written by the API itself (doc/12 §4.4).
GRANT INSERT ON wide_events TO console_app;
