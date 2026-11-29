import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import fsp from 'node:fs/promises';

// Every test in this file uses its own session root, so pruning can never touch
// a real session of the person running the tests.
process.env.XDG_RUNTIME_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'bf-sessions-'));

const { normalizeSpec } = await import('../src/schema.mjs');
const { startServer } = await import('../src/server.mjs');
const {
  createSession,
  startDetachedServer,
  closeSession,
  pruneSessions,
  waitForAnswers,
  sessionDir,
  readJson,
  isAlive,
  sleep,
} = await import('../src/session.mjs');

// Stop every form server these tests started, also when a test failed half way.
after(async () => {
  const root = path.join(process.env.XDG_RUNTIME_DIR, 'brainstormform');
  for (const id of await fsp.readdir(root).catch(() => [])) {
    const meta = await readJson(path.join(root, id, 'meta.json'), null);
    if (meta && meta.pid && isAlive(meta.pid)) process.kill(meta.pid, 'SIGTERM');
  }
  await fsp.rm(process.env.XDG_RUNTIME_DIR, { recursive: true, force: true });
});

const spec = () => normalizeSpec({ questions: [{ id: 'a', type: 'text', label: 'A' }] });

async function submit(url, value) {
  return fetch(url + '/api/submit', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ answers: { a: { type: 'text', value } }, notes: {}, skipped: [], unanswered: [], hidden: [] }),
  });
}

async function untilDead(pid, ms = 5000) {
  const end = Date.now() + ms;
  while (Date.now() < end && isAlive(pid)) await sleep(50);
  return !isAlive(pid);
}

test('closeSession stops the server but keeps answers.json', async () => {
  const { id } = await createSession(spec(), {});
  const meta = await startDetachedServer(id, { open: false });
  assert.equal((await submit(meta.url, 'x')).status, 200);
  await closeSession(id);
  assert.ok(await untilDead(meta.pid), 'server should stop');
  const answers = await readJson(path.join(sessionDir(id), 'answers.json'), null);
  assert.equal(answers.answers.a.value, 'x');
  assert.ok((await readJson(path.join(sessionDir(id), 'meta.json'), {})).deliveredAt);
});

test('get after idle shutdown still returns answers', async () => {
  const { id } = await createSession(spec(), {});
  const meta = await startDetachedServer(id, { open: false, idleTimeout: 1 });
  assert.equal((await submit(meta.url, 'x')).status, 200);
  assert.ok(await untilDead(meta.pid), 'idle server should stop');
  const { answers } = await waitForAnswers(id, { timeoutMs: 0 });
  assert.equal(answers.answers.a.value, 'x');
});

test('pruneSessions removes only old dead sessions', async () => {
  const old = await createSession(spec(), {});
  const fresh = await createSession(spec(), {});
  const past = new Date(Date.now() - 25 * 3600 * 1000);
  await fsp.utimes(path.join(sessionDir(old.id), 'meta.json'), past, past);
  const removed = await pruneSessions({ maxAgeMs: 24 * 3600 * 1000 });
  assert.deepEqual(removed, [old.id]);
  assert.ok(fs.existsSync(sessionDir(fresh.id)));
  assert.ok(!fs.existsSync(sessionDir(old.id)));
});

test('delivered route broadcasts and calls onDelivered', async () => {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'bf-delivered-'));
  const token = 'dlvr'.repeat(8);
  let delivered = 0;
  const srv = await startServer({ sessionDir: dir, spec: spec(), token, onDelivered: () => delivered++ });
  const base = `http://127.0.0.1:${srv.port}/s/${token}`;
  try {
    const events = new Promise((resolve, reject) => {
      const req = http.get(`${base}/api/events`, (res) => {
        let text = '';
        res.on('data', (chunk) => {
          text += chunk;
          if (text.includes('event: delivered')) {
            req.destroy();
            resolve(text);
          }
        });
      });
      req.on('error', (err) => (err.code === 'ECONNRESET' ? null : reject(err)));
    });
    await sleep(100);
    const res = await fetch(`${base}/api/delivered`, { method: 'POST' });
    assert.equal(res.status, 200);
    assert.match(await events, /event: delivered/);
    assert.equal(delivered, 1);
    assert.ok((await readJson(path.join(dir, 'meta.json'), {})).deliveredAt);
  } finally {
    await srv.close();
    await fsp.rm(dir, { recursive: true, force: true });
  }
});
