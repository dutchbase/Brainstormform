import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import readline from 'node:readline';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

// Own session root: these tests start real form servers.
const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'bf-mcp-'));
process.env.XDG_RUNTIME_DIR = ROOT;
process.env.XDG_CONFIG_HOME = ROOT;

const { handle: mcpHandle, waitCap } = await import('../src/mcp.mjs');
const { stopSession, sessionDir, createSession } = await import('../src/session.mjs');
const { normalizeSpec } = await import('../src/schema.mjs');

const BIN = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'brainstormform');
const children = [];
const sessions = [];

after(async () => {
  for (const child of children) child.kill();
  for (const id of sessions) await stopSession(id).catch(() => {});
  fs.rmSync(ROOT, { recursive: true, force: true });
});

// A tiny MCP client over stdio that records every message from the server.
function client(extraArgs = [], env = {}) {
  const child = spawn(process.execPath, [BIN, 'mcp', ...extraArgs], {
    env: { ...process.env, XDG_RUNTIME_DIR: ROOT, ...env },
    stdio: ['pipe', 'pipe', 'ignore'],
  });
  children.push(child);
  const messages = [];
  const waiters = new Set();
  readline.createInterface({ input: child.stdout }).on('line', (line) => {
    const msg = JSON.parse(line);
    messages.push({ msg, at: Date.now() });
    for (const w of waiters) w();
  });
  const send = (msg) => child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...msg }) + '\n');
  const waitFor = (pred, ms = 5000) =>
    new Promise((resolve, reject) => {
      const check = () => {
        const hit = messages.find((m) => pred(m.msg));
        if (hit) {
          waiters.delete(check);
          clearTimeout(timer);
          resolve(hit);
        }
      };
      const timer = setTimeout(() => {
        waiters.delete(check);
        reject(new Error('timed out waiting for a message'));
      }, ms);
      waiters.add(check);
      check();
    });
  const call = async (id, name, args, extra = {}) => {
    send({ id, method: 'tools/call', params: { name, arguments: args, ...extra } });
  };
  return { child, messages, send, waitFor, call };
}

async function openSession(c) {
  c.send({ id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', clientInfo: { name: 'test-client' } } });
  await c.waitFor((m) => m.id === 1);
  await c.call(2, 'ask_questions', { title: 'T', open: false, questions: [{ id: 'a', type: 'text', label: 'A' }] });
  const { msg } = await c.waitFor((m) => m.id === 2, 10000);
  const info = JSON.parse(msg.result.content[0].text);
  sessions.push(info.sessionId);
  return info;
}

test('mcp: initialize, tools/list, resources, ping and errors', async () => {
  const init = await mcpHandle({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26' } });
  assert.equal(init.result.protocolVersion, '2025-03-26');
  assert.equal(init.result.serverInfo.name, 'brainstormform');
  assert.ok(init.result.capabilities.resources);

  const list = await mcpHandle({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
  assert.deepEqual(
    list.result.tools.map((t) => t.name),
    ['ask_questions', 'read_answers', 'add_questions', 'wait_for_answers', 'speech_settings', 'get_profile'],
  );

  assert.deepEqual(
    (await mcpHandle({ jsonrpc: '2.0', id: 3, method: 'resources/list' })).result.resources.map((r) => r.uri),
    ['brainstormform://guide', 'brainstormform://profile'],
  );
  const guide = await mcpHandle({ jsonrpc: '2.0', id: 6, method: 'resources/read', params: { uri: 'brainstormform://guide' } });
  assert.match(guide.result.contents[0].text, /question format/i);
  const profRes = await mcpHandle({ jsonrpc: '2.0', id: 7, method: 'resources/read', params: { uri: 'brainstormform://profile' } });
  assert.equal(typeof profRes.result.contents[0].text, 'string');
  const profTool = await mcpHandle({ jsonrpc: '2.0', id: 8, method: 'tools/call', params: { name: 'get_profile', arguments: {} } });
  assert.match(profTool.result.content[0].text, /configured/);
  assert.deepEqual((await mcpHandle({ jsonrpc: '2.0', id: 4, method: 'ping' })).result, {});
  assert.equal((await mcpHandle({ jsonrpc: '2.0', id: 5, method: 'nope' })).error.code, -32601);
  assert.equal(await mcpHandle({ jsonrpc: '2.0', method: 'notifications/initialized' }), null);
});

test('waitCap caps Codex at 50 s unless --max-wait is set', () => {
  assert.equal(waitCap('codex-mcp-client', undefined), 50);
  assert.equal(waitCap('codex-mcp-client', 1700), 1700);
  assert.equal(waitCap('claude-code', undefined), Infinity);
  assert.equal(waitCap(undefined, undefined), Infinity);
});

test('read_answers resolves while a wait blocks', async () => {
  const c = client();
  const { sessionId } = await openSession(c);
  await c.call(10, 'wait_for_answers', { sessionId, timeoutSeconds: 30 });
  await c.call(11, 'read_answers', { sessionId });
  const read = await c.waitFor((m) => m.id === 11, 2000);
  assert.equal(c.messages.some((m) => m.msg.id === 10), false, 'the wait is still open');
  assert.equal(JSON.parse(read.msg.result.content[0].text).status, 'open');
});

test('notifications/cancelled aborts a wait and sends no response', async () => {
  const c = client();
  const { sessionId } = await openSession(c);
  await c.call(20, 'wait_for_answers', { sessionId, timeoutSeconds: 30 });
  await new Promise((r) => setTimeout(r, 200));
  c.send({ method: 'notifications/cancelled', params: { requestId: 20, reason: 'timeout' } });
  await assert.rejects(c.waitFor((m) => m.id === 20, 1500));
  assert.ok(fs.existsSync(sessionDir(sessionId)), 'the session stays');
  c.send({ id: 21, method: 'ping' });
  await c.waitFor((m) => m.id === 21, 1000);
});

test('wait sends progress when a progressToken is given', async () => {
  const c = client([], { BRAINSTORMFORM_PROGRESS_MS: '200' });
  const { sessionId } = await openSession(c);
  await c.call(30, 'wait_for_answers', { sessionId, timeoutSeconds: 2 }, { _meta: { progressToken: 'p1' } });
  await c.waitFor((m) => m.id === 30, 5000);
  const progress = c.messages
    .map((m) => m.msg)
    .filter((m) => m.method === 'notifications/progress' && m.params.progressToken === 'p1');
  assert.ok(progress.length >= 2, 'at least two progress notifications');
  assert.ok(progress[1].params.progress > progress[0].params.progress, 'progress increases');
  assert.match(progress[0].params.message, /Waiting for the user/);
});

test('mcp --max-wait caps a long wait', async () => {
  const c = client(['--max-wait', '1']);
  const { sessionId } = await openSession(c);
  const start = Date.now();
  await c.call(40, 'wait_for_answers', { sessionId, timeoutSeconds: 30 });
  const { msg } = await c.waitFor((m) => m.id === 40, 5000);
  assert.ok(Date.now() - start < 4000);
  assert.equal(JSON.parse(msg.result.content[0].text).status, 'open');
});

test('open wait result tells the agent to call again', async () => {
  const spec = normalizeSpec({ questions: [{ id: 'a', type: 'text', label: 'A' }] });
  const { id } = await createSession(spec, {});
  sessions.push(id);
  const res = await mcpHandle({ jsonrpc: '2.0', id: 50, method: 'tools/call', params: { name: 'wait_for_answers', arguments: { sessionId: id, timeoutSeconds: 0 } } });
  const body = JSON.parse(res.result.content[0].text);
  assert.equal(body.status, 'open');
  assert.equal(body.total, 1);
  assert.equal(body.answered, 0);
  assert.match(body.next, /Call wait_for_answers again/);
});

test('ask_questions tells the agent to wait next', async () => {
  const c = client();
  const info = await openSession(c);
  assert.match(info.next, /wait_for_answers/);
  assert.equal(typeof info.speech.available, 'boolean');
  assert.equal(typeof info.speech.canOfferInstall, 'boolean');
});

test('ask_questions hints when few questions carry a recommendation', async () => {
  const c = client();
  c.send({ id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } });
  await c.waitFor((m) => m.id === 1);
  const questions = ['a', 'b', 'c'].map((id) => ({ id, type: 'single', label: id, options: ['x', 'y'] }));
  await c.call(2, 'ask_questions', { title: 'T', open: false, questions });
  const bare = JSON.parse((await c.waitFor((m) => m.id === 2, 10000)).msg.result.content[0].text);
  sessions.push(bare.sessionId);
  assert.match(bare.hint, /recommended/);
  await c.call(3, 'ask_questions', { title: 'T', open: false, questions: questions.map((q) => ({ ...q, recommended: 'x' })) });
  const advised = JSON.parse((await c.waitFor((m) => m.id === 3, 10000)).msg.result.content[0].text);
  sessions.push(advised.sessionId);
  assert.equal(advised.hint, undefined);
});
