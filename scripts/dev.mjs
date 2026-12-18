#!/usr/bin/env node
// `pnpm dev`: start the dev stack, apply migrations, then run server (+ web when it exists) in watch mode.
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, copyFileSync } from 'node:fs';

const run = (cmd, args, opts = {}) => {
  const r = spawnSync(cmd, args, { stdio: 'inherit', ...opts });
  if (r.status !== 0) process.exit(r.status ?? 1);
};

if (!existsSync('apps/server/.env')) copyFileSync('apps/server/.env.example', 'apps/server/.env');
run('docker', ['compose', '-f', 'deploy/dev/compose.yaml', 'up', '-d', '--wait']);
run('pnpm', ['--filter', '@lkc/server', 'db:migrate']);

const filters = ['--filter', '@lkc/server'];
if (existsSync('apps/web/package.json')) filters.push('--filter', '@lkc/web');
const child = spawn('pnpm', ['--parallel', ...filters, 'dev'], { stdio: 'inherit' });
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => child.kill(sig));
child.on('exit', (code) => process.exit(code ?? 0));
