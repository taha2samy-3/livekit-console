#!/usr/bin/env node
// WCAG contrast check for every theme in src/styles/tokens.css (doc/07 §2.3, §4). Fails CI on any miss.
import { readFileSync } from 'node:fs';

const css = readFileSync(new URL('../src/styles/tokens.css', import.meta.url), 'utf8');

/** { light: {--bg: '#…'}, … } */
const themes = {};
for (const block of css.replace(/\/\*[\s\S]*?\*\//g, '').split('}')) {
  const [selector = '', body = ''] = block.split('{');
  const names = [...selector.matchAll(/data-theme='(\w+)'/g)].map((x) => x[1]);
  const vars = Object.fromEntries(
    [...body.matchAll(/(--[\w-]+):\s*(#[0-9a-fA-F]{6})/g)].map((x) => [x[1], x[2]]),
  );
  for (const n of names) themes[n] = { ...(themes[n] ?? {}), ...vars };
}

const lum = (hex) => {
  const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
  const l = c.map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * l[0] + 0.7152 * l[1] + 0.0722 * l[2];
};
export const ratio = (a, b) => {
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
};

const SURFACES = ['--bg', '--surface-1', '--surface-2', '--surface-3'];
const STATUSES = ['live', 'ok', 'warn', 'error', 'info'];

function rules(theme) {
  const text = theme === 'contrast' ? 7 : 4.5;
  const out = [];
  for (const s of SURFACES) {
    out.push(['--text', s, text], ['--text-muted', s, text], ['--accent', s, 4.5]);
    out.push(['--border-strong', s, 3], ['--focus-ring', s, 3]);
    for (const st of STATUSES) out.push([`--status-${st}`, s, 4.5]);
  }
  for (const st of STATUSES) out.push([`--status-${st}`, `--status-${st}-subtle`, 4.5]);
  out.push(['--text-on-accent', '--accent', 4.5], ['--text-on-accent', '--accent-hover', 4.5]);
  out.push(['--text-on-danger', '--danger', 4.5], ['--text-on-danger', '--danger-hover', 4.5]);
  out.push(['--accent', '--accent-subtle', 4.5], ['--text', '--accent-subtle', text]);
  return out;
}

let failures = 0;
for (const name of ['light', 'dark', 'contrast']) {
  const t = themes[name];
  if (!t) {
    console.error(`theme ${name} missing`);
    process.exit(1);
  }
  for (const [fg, bg, min] of rules(name)) {
    if (!t[fg] || !t[bg]) {
      console.error(`${name}: ${fg} or ${bg} undefined`);
      failures++;
      continue;
    }
    const r = ratio(t[fg], t[bg]);
    if (r < min) {
      console.error(`${name}: ${fg} ${t[fg]} on ${bg} ${t[bg]} = ${r.toFixed(2)} < ${min}`);
      failures++;
    }
  }
}
if (failures) {
  console.error(`\n${failures} contrast failure(s)`);
  process.exit(1);
}
console.log('contrast: all token pairs pass (light, dark, contrast)');
