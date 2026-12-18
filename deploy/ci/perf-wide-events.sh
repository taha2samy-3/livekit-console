#!/usr/bin/env bash
# doc/20 M4 criterion: with 5M wide events, "disconnects today by kind" answers in < 2 s.
# Runs against the dev Postgres (migrated). Seeds one project, then times the Explorer's SQL.
set -euo pipefail
PSQL=(docker compose -f deploy/dev/compose.yaml exec -T postgres psql -U postgres -d console -v ON_ERROR_STOP=1 -qAt)
ROWS="${ROWS:-5000000}"
LIMIT_MS="${LIMIT_MS:-2000}"

PROJECT=$("${PSQL[@]}" -c "SELECT id FROM projects ORDER BY created_at LIMIT 1")
echo "seeding $ROWS wide events into project $PROJECT"
"${PSQL[@]}" <<SQL
SET synchronous_commit = off;
INSERT INTO wide_events (project_id, type, ts_start, ts_end, duration_ms, room_name, identity, kind, status, attrs)
SELECT '$PROJECT'::uuid,
       (ARRAY['participant.session','participant.session','participant.session','room.session','agent.session','sip.call'])[1 + (g % 6)],
       t - interval '5 minutes', t, 300000 + (g % 600000),
       'room-' || (g % 20000), 'user-' || (g % 200000),
       (ARRAY['standard','standard','agent','sip','egress'])[1 + (g % 5)],
       (ARRAY['left','left','left','aborted','removed'])[1 + (g % 5)],
       jsonb_build_object('rejoin_index', g % 3, 'has_audio', g % 2 = 0)
FROM generate_series(1, $ROWS) g,
     LATERAL (SELECT date_trunc('month', now()) + random() * (now() - date_trunc('month', now())) AS t) x;
ANALYZE wide_events;
SQL

# The exact statement the Explorer builds for: type=participant.session, today, status=aborted, group by kind.
PLAN=$("${PSQL[@]}" <<SQL
BEGIN;
SET LOCAL ROLE console_app;
SELECT set_config('app.project_ids', '{$PROJECT}', true), set_config('app.is_platform_admin', 'false', true);
EXPLAIN (ANALYZE, FORMAT TEXT)
SELECT kind AS g0, count(*) AS value, count(*) AS n FROM wide_events
WHERE project_id = '$PROJECT' AND type = 'participant.session'
  AND ts_end >= date_trunc('day', now()) AND ts_end < now() + interval '1 minute'
  AND status = 'aborted'
GROUP BY g0 ORDER BY n DESC LIMIT 100;
COMMIT;
SQL
)
echo "$PLAN"
MS=$(echo "$PLAN" | sed -n 's/^Execution Time: \([0-9.]*\) ms$/\1/p')
echo "execution: ${MS} ms (limit ${LIMIT_MS} ms)"
awk -v ms="$MS" -v lim="$LIMIT_MS" 'BEGIN { exit (ms != "" && ms < lim) ? 0 : 1 }'
