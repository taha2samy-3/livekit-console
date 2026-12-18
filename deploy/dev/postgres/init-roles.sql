-- 3 DB roles (doc/11 §4.6). In production these come from the DBA / CloudNativePG; dev passwords only.
CREATE ROLE console_migrate LOGIN PASSWORD 'console_migrate';
CREATE ROLE console_app     LOGIN PASSWORD 'console_app';               -- subject to RLS
CREATE ROLE console_jobs    LOGIN PASSWORD 'console_jobs' BYPASSRLS;    -- system jobs
GRANT ALL ON DATABASE console TO console_migrate;
GRANT CONNECT ON DATABASE console TO console_app, console_jobs;
ALTER SCHEMA public OWNER TO console_migrate;
-- pg-boss creates and owns its own schema (`pgboss`) on first start.
GRANT CREATE ON DATABASE console TO console_jobs;
