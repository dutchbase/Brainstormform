import { test } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fsp from 'node:fs/promises';
import { normalizeSpec, SpecError, recommendationCoverage } from '../src/schema.mjs';
import { compactAnswers, summaryMarkdown, progressRecord } from '../src/render.mjs';
import { startServer } from '../src/server.mjs';

const one = (q) => normalizeSpec({ questions: [q] }).categories[0].questions[0];

test('recommended must be a valid option value or in range', () => {
  assert.throws(() => one({ id: 'a', type: 'single', label: 'A', options: ['x'], recommended: 'y' }), SpecError);
  assert.throws(() => one({ id: 's', type: 'scale', label: 'S', min: 1, max: 5, recommended: 9 }), SpecError);
  assert.throws(() => one({ id: 't', type: 'text', label: 'T', recommendedWhy: 'x' }), SpecError);
  assert.throws(() => one({ id: 'f', type: 'file', label: 'F', recommended: 'x' }), SpecError);
  assert.throws(() => one({ id: 'b', type: 'boolean', label: 'B', recommended: 'yes' }), SpecError);
  assert.throws(() => one({ id: 'w', type: 'single', label: 'W', options: ['x'], recommended: 'x', recommendedWhy: 'y'.repeat(501) }), SpecError);
  assert.deepEqual(one({ id: 'm', type: 'multi', label: 'M', options: ['x', 'y'], recommended: 'x' }).recommended, ['x']);
  const q = one({ id: 'd', type: 'single', label: 'D', options: ['pg', 'my'], recommended: 'pg', recommendedWhy: 'Most hosts offer it.' });
  assert.equal(q.recommended, 'pg');
  assert.equal(q.recommendedWhy, 'Most hosts offer it.');
  assert.equal(one({ id: 'b2', type: 'boolean', label: 'B', recommended: false }).recommended, false);
  assert.equal(one({ id: 't2', type: 'text', label: 'T', recommended: 'Acme' }).recommended, 'Acme');
});

test('allowDelegate defaults to true', () => {
  assert.equal(normalizeSpec({ questions: [{ id: 'a', type: 'text', label: 'A' }] }).settings.allowDelegate, true);
  assert.equal(normalizeSpec({ settings: { allowDelegate: false }, questions: [{ id: 'a', type: 'text', label: 'A' }] }).settings.allowDelegate, false);
});

test('recommendationCoverage counts eligible questions', () => {
  const spec = normalizeSpec({
    questions: [
      { id: 'a', type: 'single', label: 'A', options: ['x'], recommended: 'x' },
      { id: 'b', type: 'multi', label: 'B', options: ['x'] },
      { id: 'c', type: 'boolean', label: 'C' },
      { id: 'd', type: 'scale', label: 'D' },
      { id: 'e', type: 'text', label: 'E' },
    ],
  });
  assert.deepEqual(recommendationCoverage(spec), { eligible: 4, withRecommendation: 1 });
});

test('compactAnswers, markdown and progress report delegated questions', () => {
  const spec = normalizeSpec({ questions: [{ id: 'db', type: 'single', label: 'DB', options: ['pg'] }] });
  assert.deepEqual(compactAnswers({ answers: {}, delegated: ['db'] }).delegated, ['db']);
  assert.equal(compactAnswers({ answers: {} }).delegated, undefined);
  assert.match(summaryMarkdown(spec, { answers: {}, delegated: ['db'] }), /agent chooses/);
  assert.deepEqual(progressRecord({ sessionId: 's', status: 'open', progress: { answers: {}, delegated: ['db'] } }).delegated, ['db']);
  assert.deepEqual(progressRecord({ sessionId: 's', status: 'submitted', progress: {}, final: { answers: {}, delegated: ['db'] } }).delegated, ['db']);
});

test('progress and submit store delegated ids', async () => {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'bf-delegate-'));
  const spec = normalizeSpec({ questions: [{ id: 'a', type: 'single', label: 'A', options: ['x'] }] });
  const token = 'dele'.repeat(8);
  const srv = await startServer({ sessionDir: dir, spec, token });
  const base = `http://127.0.0.1:${srv.port}/s/${token}`;
  const post = (action, body) => fetch(`${base}/api/${action}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  try {
    await post('progress', { answers: {}, other: {}, notes: {}, skipped: [], delegated: ['a'] });
    assert.deepEqual(JSON.parse(await fsp.readFile(path.join(dir, 'progress.json'), 'utf8')).delegated, ['a']);
    assert.equal((await post('submit', { answers: {}, notes: {}, skipped: [], unanswered: [], hidden: [], delegated: ['a'] })).status, 200);
    assert.deepEqual(JSON.parse(await fsp.readFile(path.join(dir, 'answers.json'), 'utf8')).delegated, ['a']);
  } finally {
    await srv.close();
    await fsp.rm(dir, { recursive: true, force: true });
  }
});
