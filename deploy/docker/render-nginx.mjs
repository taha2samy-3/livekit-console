// Computes the CSP hash of the inline theme script in index.html and renders the nginx config,
// so the Content-Security-Policy can stay free of 'unsafe-inline' for scripts (doc/13).
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';

const [indexHtml, template, out] = process.argv.slice(2);
const html = readFileSync(indexHtml, 'utf8');
const inline = [...html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/g)].map(
  (m) => m[1],
);
if (inline.length === 0) throw new Error('no inline script found in index.html');
const hashes = inline.map((s) => `'sha256-${createHash('sha256').update(s).digest('base64')}'`);
writeFileSync(
  out,
  readFileSync(template, 'utf8').replaceAll('__SCRIPT_HASHES__', hashes.join(' ')),
);
console.log(`rendered ${out} with ${hashes.length} script hash(es)`);
