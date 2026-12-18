#!/usr/bin/env node
// doc/07 §5: ar.json and en.json must have exactly the same keys, and every value must parse as ICU.
import { readFileSync } from 'node:fs';
import { IntlMessageFormat } from 'intl-messageformat';

const load = (l) =>
  JSON.parse(readFileSync(new URL(`../src/i18n/${l}.json`, import.meta.url), 'utf8'));
const flat = (o, p = '') =>
  Object.entries(o).flatMap(([k, v]) =>
    v && typeof v === 'object' ? flat(v, `${p}${k}.`) : [[`${p}${k}`, v]],
  );

const langs = { ar: new Map(flat(load('ar'))), en: new Map(flat(load('en'))) };
let errors = 0;
for (const [a, b] of [
  ['ar', 'en'],
  ['en', 'ar'],
]) {
  for (const k of langs[a].keys()) {
    if (!langs[b].has(k)) {
      console.error(`missing in ${b}.json: ${k}`);
      errors++;
    }
  }
}
for (const [lang, map] of Object.entries(langs)) {
  for (const [k, v] of map) {
    try {
      new IntlMessageFormat(String(v), lang);
    } catch (e) {
      console.error(`${lang}.json ${k}: invalid ICU message: ${e.message}`);
      errors++;
    }
  }
}
if (errors) process.exit(1);
console.log(`i18n: ${langs.en.size} keys, ar/en in sync, all ICU messages valid`);
