import { fileURLToPath } from 'node:url';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { migrate } from '../db/migrate.js';
import { createDatabases, type Databases } from '../db/client.js';

const INIT_ROLES = fileURLToPath(
  new URL('../../../../deploy/dev/postgres/init-roles.sql', import.meta.url),
);

export type TestPg = {
  container: StartedPostgreSqlContainer;
  url: (role: 'console_migrate' | 'console_app' | 'console_jobs' | 'postgres') => string;
  dbs: Databases;
  stop(): Promise<void>;
};

/** A throwaway Postgres 17 with the same roles as dev/prod, fully migrated. */
export async function startTestPg(): Promise<TestPg> {
  const container = await new PostgreSqlContainer('postgres:17-alpine')
    .withDatabase('console')
    .withUsername('postgres')
    .withPassword('postgres')
    .withCopyFilesToContainer([
      { source: INIT_ROLES, target: '/docker-entrypoint-initdb.d/10-init-roles.sql' },
    ])
    .start();
  const url: TestPg['url'] = (role) => {
    const pw = role === 'postgres' ? 'postgres' : role;
    return `postgres://${role}:${pw}@${container.getHost()}:${container.getPort()}/console`;
  };
  await migrate(url('console_migrate'));
  const dbs = createDatabases(url('console_app'), url('console_jobs'));
  return {
    container,
    url,
    dbs,
    async stop() {
      await dbs.close();
      await container.stop();
    },
  };
}
