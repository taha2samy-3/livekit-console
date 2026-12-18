-- P1-03: foundation schema (doc/08-data-model.md).
-- Never edit this file after merge (R12): add a new migration instead. The runner checks a sha256.
-- Runs as console_migrate (owner). console_app is subject to RLS; console_jobs has BYPASSRLS.

-- uuid v7 (time-ordered). Postgres 17 has no built-in; PG18's uuidv7() can replace this later.
CREATE FUNCTION console_uuidv7() RETURNS uuid LANGUAGE sql VOLATILE AS $$
  SELECT encode(
    set_bit(set_bit(
      overlay(uuid_send(gen_random_uuid())
              placing substring(int8send((extract(epoch FROM clock_timestamp()) * 1000)::bigint) FROM 3)
              FROM 1 FOR 6),
      52, 1), 53, 1), 'hex')::uuid
$$;

-- RLS predicate (doc/08 §4). Each request transaction sets app.project_ids / app.is_platform_admin with SET LOCAL.
CREATE FUNCTION console_project_visible(pid uuid) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT coalesce(nullif(current_setting('app.is_platform_admin', true), ''), 'false')::boolean
      OR (pid IS NOT NULL AND pid = ANY (coalesce(nullif(current_setting('app.project_ids', true), ''), '{}')::uuid[]))
$$;

-- ───────────── Platform ─────────────
CREATE TABLE connections (
  id              uuid PRIMARY KEY DEFAULT console_uuidv7(),
  name            text NOT NULL UNIQUE,
  url             text NOT NULL,
  api_key         text NOT NULL,
  api_secret_ref  text NOT NULL,            -- env var / secret file name, never the value (R5)
  mode            text NOT NULL CHECK (mode IN ('shared', 'dedicated')),
  prometheus_url  text,
  status          text NOT NULL DEFAULT 'unknown',
  last_webhook_at timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE projects (
  id             uuid PRIMARY KEY DEFAULT console_uuidv7(),
  slug           text NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9][a-z0-9-]{1,30}[a-z0-9]$' AND position('--' IN slug) = 0),
  name           text NOT NULL,
  connection_id  uuid NOT NULL REFERENCES connections (id),
  room_prefix    text NOT NULL,
  keycloak_group text NOT NULL,
  archived_at    timestamptz,
  created_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (connection_id, room_prefix)
);
-- The unique (connection_id, room_prefix) already guarantees at most one '' prefix per connection.

CREATE TABLE project_settings (
  project_id uuid PRIMARY KEY REFERENCES projects (id),
  settings   jsonb NOT NULL DEFAULT '{}'
);

CREATE TABLE system_state (
  key        text PRIMARY KEY,               -- e.g. 'deprovision.admin_events_cursor'
  value      jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- ───────────── Identity & sessions ─────────────
CREATE TABLE users_seen (
  sub          text PRIMARY KEY,
  display_name text,
  email        text,
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  disabled_at  timestamptz
);

CREATE TABLE auth_sessions (
  id           text PRIMARY KEY,              -- 32 random bytes, base64url (only this is in the cookie)
  sub          text NOT NULL,
  kc_sid       text,
  tokens_enc   bytea NOT NULL,                -- AES-256-GCM
  csrf_token   text NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  last_used_at timestamptz NOT NULL DEFAULT now(),
  expires_at   timestamptz NOT NULL,          -- absolute timeout
  ip           inet,
  user_agent   text
);
CREATE INDEX auth_sessions_sub_idx ON auth_sessions (sub);
CREATE INDEX auth_sessions_kc_sid_idx ON auth_sessions (kc_sid);

-- ───────────── History (from webhooks) ─────────────
CREATE TABLE webhook_events (
  id            uuid NOT NULL DEFAULT console_uuidv7(),
  connection_id uuid NOT NULL,
  event_id      text NOT NULL,
  event         text NOT NULL,
  room_name     text,
  project_id    uuid,                         -- NULL = unassigned (platform-admin only)
  payload       jsonb NOT NULL,
  received_at   timestamptz NOT NULL DEFAULT now(),
  processed_at  timestamptz,
  error         text,
  PRIMARY KEY (id, received_at)
) PARTITION BY RANGE (received_at);
CREATE INDEX webhook_events_project_idx ON webhook_events (project_id, received_at DESC);
CREATE INDEX webhook_events_room_idx ON webhook_events (connection_id, room_name, received_at DESC);
-- Dedupe across partitions: LiveKit event ids are global, so keep a small non-partitioned key table.
CREATE TABLE webhook_event_keys (
  connection_id uuid NOT NULL,
  event_id      text NOT NULL,
  received_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (connection_id, event_id)
);

CREATE TABLE room_sessions (
  id                uuid PRIMARY KEY DEFAULT console_uuidv7(),
  project_id        uuid NOT NULL REFERENCES projects (id),
  connection_id     uuid NOT NULL REFERENCES connections (id),
  room_sid          text NOT NULL UNIQUE,
  room_name         text NOT NULL,             -- full LiveKit name, with prefix
  started_at        timestamptz NOT NULL,
  ended_at          timestamptz,
  ended_reason      text,                      -- finished | reconciled
  peak_participants int NOT NULL DEFAULT 0,
  has_recording     boolean NOT NULL DEFAULT false,
  has_sip           boolean NOT NULL DEFAULT false,
  has_agent         boolean NOT NULL DEFAULT false,
  metadata          jsonb
);
CREATE INDEX room_sessions_project_idx ON room_sessions (project_id, started_at DESC);
CREATE INDEX room_sessions_open_idx ON room_sessions (connection_id) WHERE ended_at IS NULL;

CREATE TABLE participant_sessions (
  id              uuid NOT NULL DEFAULT console_uuidv7(),
  project_id      uuid NOT NULL,
  room_session_id uuid NOT NULL,
  participant_sid text NOT NULL,
  identity        text NOT NULL,
  name            text,
  kind            text NOT NULL,               -- standard | ingress | egress | sip | agent
  kc_sub          text,
  joined_at       timestamptz NOT NULL,
  left_at         timestamptz,
  left_reason     text,                        -- left | aborted | removed | reconciled
  attributes      jsonb,
  sip_from        text,
  sip_to          text,
  PRIMARY KEY (id, joined_at)
) PARTITION BY RANGE (joined_at);
CREATE INDEX participant_sessions_identity_idx ON participant_sessions (project_id, identity);
CREATE INDEX participant_sessions_kc_sub_idx ON participant_sessions (project_id, kc_sub);
CREATE INDEX participant_sessions_room_idx ON participant_sessions (room_session_id);
CREATE INDEX participant_sessions_sid_idx ON participant_sessions (participant_sid);

CREATE TABLE track_events (
  id                     uuid NOT NULL DEFAULT console_uuidv7(),
  project_id             uuid NOT NULL,
  participant_session_id uuid,
  room_session_id        uuid,
  track_sid              text NOT NULL,
  kind                   text,
  source                 text,
  event                  text NOT NULL,        -- published | unpublished
  at                     timestamptz NOT NULL,
  PRIMARY KEY (id, at)
) PARTITION BY RANGE (at);
CREATE INDEX track_events_room_idx ON track_events (room_session_id, at);

-- ───────────── Admin ─────────────
CREATE TABLE audit_log (
  id          uuid NOT NULL DEFAULT console_uuidv7(),
  at          timestamptz NOT NULL DEFAULT now(),
  project_id  uuid,                            -- NULL = platform-level
  actor_sub   text NOT NULL,
  actor_name  text,
  via         text NOT NULL CHECK (via IN ('web', 'mcp', 'service', 'system')),
  client_id   text,
  ip          inet,
  request_id  text,
  action      text NOT NULL,
  target_type text,
  target_id   text,
  result      text NOT NULL CHECK (result IN ('success', 'denied', 'error')),
  details     jsonb,
  PRIMARY KEY (id, at)
) PARTITION BY RANGE (at);
CREATE INDEX audit_log_project_idx ON audit_log (project_id, at DESC);
CREATE INDEX audit_log_actor_idx ON audit_log (actor_sub, at DESC);

-- ───────────── Monthly partitions ─────────────
-- SECURITY DEFINER so the jobs role can create/drop partitions without owning the tables.
CREATE FUNCTION console_ensure_partitions(months_ahead int DEFAULT 3) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  t text;
  m date;
  part text;
BEGIN
  FOREACH t IN ARRAY ARRAY['webhook_events', 'participant_sessions', 'track_events', 'audit_log'] LOOP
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

-- Drops whole monthly partitions that end before `cutoff` (retention, doc/08 §5).
CREATE FUNCTION console_drop_partitions_before(tbl text, cutoff timestamptz) RETURNS int
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  r record;
  dropped int := 0;
BEGIN
  IF tbl NOT IN ('webhook_events', 'participant_sessions', 'track_events', 'audit_log') THEN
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

-- ───────────── Row-Level Security (second layer, doc/08 §4) ─────────────
ALTER TABLE project_settings     ENABLE ROW LEVEL SECURITY;
ALTER TABLE webhook_events       ENABLE ROW LEVEL SECURITY;
ALTER TABLE room_sessions        ENABLE ROW LEVEL SECURITY;
ALTER TABLE participant_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE track_events         ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit_log            ENABLE ROW LEVEL SECURITY;

CREATE POLICY scoped ON project_settings     USING (console_project_visible(project_id));
CREATE POLICY scoped ON webhook_events       USING (console_project_visible(project_id));
CREATE POLICY scoped ON room_sessions        USING (console_project_visible(project_id));
CREATE POLICY scoped ON participant_sessions USING (console_project_visible(project_id));
CREATE POLICY scoped ON track_events         USING (console_project_visible(project_id));
-- Audit: anyone may append (denied attempts on other projects too), reads are scoped.
CREATE POLICY audit_read   ON audit_log FOR SELECT USING (console_project_visible(project_id));
CREATE POLICY audit_append ON audit_log FOR INSERT WITH CHECK (true);

-- ───────────── Grants ─────────────
GRANT USAGE ON SCHEMA public TO console_app, console_jobs;
GRANT EXECUTE ON FUNCTION console_uuidv7(), console_project_visible(uuid) TO console_app, console_jobs;
GRANT EXECUTE ON FUNCTION console_ensure_partitions(int), console_drop_partitions_before(text, timestamptz) TO console_jobs;
REVOKE EXECUTE ON FUNCTION console_ensure_partitions(int), console_drop_partitions_before(text, timestamptz) FROM PUBLIC;

GRANT SELECT ON connections, projects TO console_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON connections, projects, project_settings, system_state, users_seen,
  auth_sessions, webhook_events, webhook_event_keys, room_sessions, participant_sessions, track_events TO console_jobs;
GRANT SELECT, INSERT, UPDATE, DELETE ON project_settings, users_seen, auth_sessions TO console_app;
GRANT SELECT ON webhook_events, room_sessions, participant_sessions, track_events TO console_app;
-- audit_log is append-only for both runtime roles (no UPDATE / DELETE).
GRANT SELECT, INSERT ON audit_log TO console_app, console_jobs;
-- /readyz reads the migration ledger (created by the runner before this file runs).
GRANT SELECT ON schema_migrations TO console_app, console_jobs;
