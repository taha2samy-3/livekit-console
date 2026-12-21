-- AI Flow Builder & Crash-Recovery Checkpointing (doc/15, ADR-009, ADR-018).
-- 0001–0004 are never edited (R12).

CREATE TABLE flows (
  id             uuid PRIMARY KEY DEFAULT console_uuidv7(),
  project_id     uuid NOT NULL REFERENCES projects (id),
  slug           text NOT NULL,
  name           text NOT NULL,
  created_by_sub text,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (project_id, slug)
);

CREATE TABLE flow_versions (
  flow_id          uuid NOT NULL REFERENCES flows (id) ON DELETE CASCADE,
  project_id       uuid NOT NULL REFERENCES projects (id),
  version          int NOT NULL,
  definition       jsonb NOT NULL,
  schema_version   int NOT NULL DEFAULT 1,
  status           text NOT NULL CHECK (status IN ('draft', 'published')),
  created_by_sub   text,
  published_by_sub text,
  created_at       timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (flow_id, version)
);

CREATE TABLE flow_pointers (
  flow_id     uuid NOT NULL REFERENCES flows (id) ON DELETE CASCADE,
  project_id  uuid NOT NULL REFERENCES projects (id),
  environment text NOT NULL CHECK (environment IN ('staging', 'production')),
  version     int NOT NULL,
  updated_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (flow_id, environment)
);

-- Every execution persists its exact node, collected variables, completed idempotent tool keys,
-- monotonic optimistic-lock seq, and worker lease so any crash/restart resumes safely.
CREATE TABLE flow_runs (
  id                   uuid PRIMARY KEY DEFAULT console_uuidv7(),
  project_id           uuid NOT NULL REFERENCES projects (id),
  flow_id              uuid NOT NULL REFERENCES flows (id) ON DELETE CASCADE,
  flow_version         int NOT NULL,
  room_sid             text,
  room_name            text,
  participant_identity text,
  status               text NOT NULL CHECK (status IN ('running', 'waiting_input', 'resuming', 'completed', 'failed')),
  current_node_id      text,
  seq                  int NOT NULL DEFAULT 0,
  attempt              int NOT NULL DEFAULT 1,
  state_json           jsonb NOT NULL DEFAULT '{}',
  completed_tools      jsonb NOT NULL DEFAULT '{}',
  lease_owner          text,
  lease_expires_at     timestamptz,
  last_error           text,
  started_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now(),
  ended_at             timestamptz
);
CREATE INDEX flow_runs_project_idx ON flow_runs (project_id, updated_at DESC);
CREATE INDEX flow_runs_flow_idx ON flow_runs (flow_id, updated_at DESC);
CREATE INDEX flow_runs_active_lease_idx ON flow_runs (project_id, lease_expires_at)
  WHERE status IN ('running', 'waiting_input', 'resuming');

-- Append-only checkpoint log per run step for replay, debugging, and diagram status overlays.
CREATE TABLE flow_checkpoints (
  id         uuid PRIMARY KEY DEFAULT console_uuidv7(),
  project_id uuid NOT NULL REFERENCES projects (id),
  run_id     uuid NOT NULL REFERENCES flow_runs (id) ON DELETE CASCADE,
  seq        int NOT NULL,
  event      text NOT NULL CHECK (event IN ('node_entered', 'node_completed', 'tool_completed', 'node_failed', 'resumed')),
  node_id    text NOT NULL,
  detail     jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (run_id, seq)
);
CREATE INDEX flow_checkpoints_run_idx ON flow_checkpoints (run_id, seq ASC);

-- ───────────── RLS ─────────────
ALTER TABLE flows            ENABLE ROW LEVEL SECURITY;
ALTER TABLE flow_versions    ENABLE ROW LEVEL SECURITY;
ALTER TABLE flow_pointers    ENABLE ROW LEVEL SECURITY;
ALTER TABLE flow_runs        ENABLE ROW LEVEL SECURITY;
ALTER TABLE flow_checkpoints ENABLE ROW LEVEL SECURITY;
CREATE POLICY scoped ON flows            USING (console_project_visible(project_id));
CREATE POLICY scoped ON flow_versions    USING (console_project_visible(project_id));
CREATE POLICY scoped ON flow_pointers    USING (console_project_visible(project_id));
CREATE POLICY scoped ON flow_runs        USING (console_project_visible(project_id));
CREATE POLICY scoped ON flow_checkpoints USING (console_project_visible(project_id));

-- ───────────── Grants ─────────────
GRANT SELECT, INSERT, UPDATE, DELETE ON flows, flow_versions, flow_pointers, flow_runs, flow_checkpoints
  TO console_app, console_jobs;
