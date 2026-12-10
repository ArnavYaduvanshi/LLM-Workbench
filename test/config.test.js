// Release checks on committed configuration.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

test('.env.example holds no secret values, so a copied example cannot run with a public secret', () => {
  const example = fs.readFileSync(new URL('../.env.example', import.meta.url), 'utf8');
  for (const name of ['GEMINI_API_KEY', 'INGEST_SECRET']) {
    const line = example.split(/\r?\n/).find((l) => l.startsWith(`${name}=`));
    assert.ok(line, `${name} is listed`);
    assert.equal(line.slice(name.length + 1).trim(), '', `${name} must be empty in .env.example`);
  }
});
