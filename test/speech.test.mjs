import assert from 'node:assert/strict';
import fsp from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { normalizeSpec } from '../src/schema.mjs';
import { startServer } from '../src/server.mjs';

const endpoint = '/api/speech';
const webm = await fsp.readFile(new URL('../src/speech-fixtures/probe.webm', import.meta.url));
const mp4 = await fsp.readFile(new URL('../src/speech-fixtures/probe.mp4', import.meta.url));
const mimeType = 'audio/webm;codecs=opus';

async function setup(t) {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'bf-speech-'));
  const config = path.join(dir, 'config');
  const model = path.join(config, 'brainstormform', 'models', 'ggml-base.bin');
  const markers = path.join(dir, 'markers');
  const env = { PATH: dir, XDG_CONFIG_HOME: config, BF_SPEECH_TEST_MARKERS: markers };
  const old = Object.fromEntries(Object.keys(env).map((key) => [key, process.env[key]]));
  Object.assign(process.env, env);
  t.after(async () => {
    for (const [key, value] of Object.entries(old)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await fsp.rm(dir, { recursive: true, force: true });
  });
  await fsp.mkdir(markers);
  await fsp.mkdir(path.dirname(model), { recursive: true });
  const whisper = path.join(dir, 'whisper-cli');
  const ffmpeg = path.join(dir, 'ffmpeg');
  const script = (code) => `#!${process.execPath}
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const marker = (name) => path.join(process.env.BF_SPEECH_TEST_MARKERS, name);
const input = fs.readFileSync(0);
const args = process.argv.slice(2);
${code}
`;
  await fsp.writeFile(ffmpeg, script(`
assert.equal(args[args.indexOf('-protocol_whitelist') + 1], 'pipe');
assert.equal(args[args.indexOf('-i') + 1], 'pipe:0');
assert.equal(args.at(-1), 'pipe:1');
const decoder = args[args.indexOf('-c:a') + 1];
assert.equal(decoder, input.toString('ascii', 4, 8) === 'ftyp' ? 'aac' : 'opus');
if (fs.existsSync(marker('badMedia'))) process.exit(1);
if (decoder === 'aac' && fs.existsSync(marker('noAAC'))) process.exit(1);
if (fs.existsSync(marker('hang'))) {
  fs.writeFileSync(marker('pid'), String(process.pid));
  setInterval(() => {}, 1000);
} else {
  const samples = fs.existsSync(marker('long')) ? 120 * 16000 + 1 : 16;
  process.stdout.write(Buffer.alloc(samples * 2, fs.existsSync(marker('silence')) ? 0 : 1));
}
`), { mode: 0o755 });
  await fsp.writeFile(whisper, script(`
fs.appendFileSync(marker('calls'), 'run\\n');
assert.equal(args[args.indexOf('-f') + 1], '-');
assert.equal(args[args.indexOf('-l') + 1], 'auto');
assert.ok(Number(args[args.indexOf('-t') + 1]) <= 4);
assert.ok(args.includes('-ng'));
assert.equal(input.toString('ascii', 0, 4), 'RIFF');
assert.equal(input.readUInt32LE(4), input.length - 8);
assert.equal(input.readUInt32LE(24), 16000);
assert.equal(input.readUInt16LE(22), 1);
assert.equal(input.readUInt16LE(34), 16);
assert.equal(input.readUInt32LE(40), input.length - 44);
if (fs.existsSync(marker('badInference'))) {
  console.error('private process output');
  process.exit(1);
}
// Whisper 1.9.5 suppresses its segment callbacks if stdin is also the default output name.
const outputName = args.includes('-of') ? args[args.indexOf('-of') + 1] : '-';
if (outputName !== '-' && !fs.existsSync(marker('empty'))) console.log('  Local text <example>  ');
`), { mode: 0o755 });
  await fsp.writeFile(model, 'model fixture');
  return {
    dir, model, whisper, ffmpeg,
    marker: (name) => path.join(markers, name),
    set: (name) => fsp.writeFile(path.join(markers, name), ''),
    clear: (name) => fsp.rm(path.join(markers, name)),
    calls: async () => (await fsp.readFile(path.join(markers, 'calls'), 'utf8')).trim().split('\n').length,
  };
}

async function start(t, dir) {
  const token = 'speech-test-token';
  const sessionDir = path.join(dir, 'session');
  const form = await startServer({
    sessionDir, token,
    spec: normalizeSpec({ title: 'Speech', questions: [{ id: 'a', type: 'text', label: 'A' }] }),
  });
  t.after(form.close);
  return { ...form, sessionDir };
}

function post(form, body = webm, headers = {}) {
  return fetch(form.url + endpoint + '/transcribe', {
    method: 'POST', headers: { 'content-type': mimeType, ...headers }, body,
  });
}

async function assertError(response, status, error) {
  const res = await response;
  assert.equal(res.status, status);
  assert.equal(res.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await res.json(), { error });
}

async function until(check) {
  for (let i = 0; i < 80; i++) {
    const value = await check();
    if (value) return value;
    await delay(25);
  }
  assert.fail('Timed out waiting for subprocess or request');
}

test('speech probe distinguishes unavailable components and retries a failed inference', async (t) => {
  const env = await setup(t);
  const adapter = await import('../src/speech.mjs').catch(() => ({}));
  assert.equal(typeof adapter.probeSpeech, 'function');
  const { probeSpeech } = adapter;
  await fsp.rename(env.whisper, env.whisper + '.disabled');
  assert.deepEqual(await probeSpeech(), { available: false, reason: 'runtime_missing' });
  await fsp.rename(env.whisper + '.disabled', env.whisper);
  await fsp.rename(env.ffmpeg, env.ffmpeg + '.disabled');
  assert.deepEqual(await probeSpeech(), { available: false, reason: 'converter_missing' });
  await fsp.rename(env.ffmpeg + '.disabled', env.ffmpeg);
  await fsp.rename(env.model, env.model + '.disabled');
  await fsp.mkdir(env.model);
  assert.deepEqual(await probeSpeech(), { available: false, reason: 'model_missing' });
  await fsp.rmdir(env.model);
  await fsp.rename(env.model + '.disabled', env.model);
  await env.set('badInference');
  assert.deepEqual(await probeSpeech(), { available: false, reason: 'probe_failed' });
  await env.clear('badInference');
  await env.set('empty');
  assert.deepEqual(await probeSpeech(), { available: false, reason: 'probe_failed' });
  await env.clear('empty');
  await env.set('noAAC');
  assert.deepEqual(await probeSpeech(), { available: false, reason: 'probe_failed' });
  await env.clear('noAAC');
  assert.deepEqual(await probeSpeech(), { available: true, reason: null });
});

test('speech probe shares work and invalidates a successful result when the model changes', async (t) => {
  const env = await setup(t);
  const { probeSpeech } = await import('../src/speech.mjs');
  const results = await Promise.all([probeSpeech(), probeSpeech(), probeSpeech()]);
  assert.ok(results.every(({ available }) => available));
  assert.equal(await env.calls(), 2);
  assert.equal((await probeSpeech()).available, true);
  assert.equal(await env.calls(), 2);
  await fsp.writeFile(env.model, 'new model fixture');
  assert.equal((await probeSpeech()).available, true);
  assert.equal(await env.calls(), 4);
});

test('speech API keeps a transcript out of all session files', async (t) => {
  const env = await setup(t);
  const form = await start(t, env.dir);
  const status = await fetch(form.url + endpoint);
  assert.equal(status.status, 200);
  assert.equal(status.headers.get('cache-control'), 'no-store');
  assert.equal((await status.json()).speech.available, true);
  const transcript = await post(form, mp4, { 'content-type': 'audio/mp4;codecs=mp4a.40.2' });
  assert.equal(transcript.status, 200);
  assert.equal(transcript.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await transcript.json(), { text: 'Local text <example>' });
  assert.deepEqual(await fsp.readdir(form.sessionDir), ['uploads']);
  assert.deepEqual(await fsp.readdir(form.uploadsDir), []);
});

test('speech API enforces media, size, duration and silence rules', async (t) => {
  const env = await setup(t);
  const form = await start(t, env.dir);
  await assertError(post(form, webm, { 'content-type': 'audio/ogg' }), 415, 'unsupported_media');
  await assertError(post(form, mp4), 422, 'invalid_audio');
  await assertError(post(form, Buffer.alloc(8 * 1024 * 1024 + 1)), 413, 'audio_too_large');
  await env.set('badMedia');
  await assertError(post(form), 422, 'invalid_audio');
  await env.clear('badMedia');
  await env.set('long');
  await assertError(post(form), 422, 'audio_too_long');
  await env.clear('long');
  await env.set('silence');
  await assertError(post(form), 422, 'no_speech');
  await env.clear('silence');
  await env.set('empty');
  await assertError(post(form), 422, 'no_speech');
  await env.clear('empty');
  await env.set('badInference');
  await assertError(post(form), 500, 'transcription_failed');
});

test('speech API guards the session and origin through direct and proxied requests', async (t) => {
  const env = await setup(t);
  const form = await start(t, env.dir);
  const secure = 'https://agentbox.tail5ffb01.ts.net:55555';
  const proxy = { 'x-forwarded-host': new URL(secure).host, 'x-forwarded-proto': 'https' };
  await assertError(post(form, webm, { origin: 'https://cross.example', 'x-forwarded-host': 'cross.example' }), 403, 'forbidden_origin');
  await assertError(post(form, webm, { ...proxy, origin: secure, 'sec-fetch-site': 'same-site' }), 403, 'forbidden_origin');
  await assertError(post(form, webm, { ...proxy, origin: 'https://different.tail5ffb01.ts.net:55555', 'sec-fetch-site': 'same-origin' }), 403, 'forbidden_origin');
  await assertError(fetch(form.url + endpoint, { headers: { 'sec-fetch-site': 'cross-site' } }), 403, 'forbidden_origin');
  assert.equal((await post(form, webm, { ...proxy, origin: secure, 'sec-fetch-site': 'same-origin' })).status, 200);
  assert.equal((await post(form, webm, { origin: new URL(form.url).origin })).status, 200);
  const wrongToken = form.url.replace('speech-test-token', 'other');
  assert.equal((await fetch(wrongToken + endpoint)).status, 404);
  await fetch(form.url + '/api/submit', { method: 'POST', body: '{}' });
  await assertError(post(form), 409, 'session_closed');
});

test('a concurrent request is rejected while a partial upload holds the slot and disconnect releases it', async (t) => {
  const env = await setup(t);
  const form = await start(t, env.dir);
  const partial = http.request(form.url + endpoint + '/transcribe', {
    method: 'POST', headers: { 'content-type': mimeType },
  });
  partial.on('error', () => {});
  partial.write(webm.subarray(0, 20));
  t.after(() => partial.destroy());
  await assertError(post(form), 409, 'busy');
  partial.destroy();
  await until(async () => {
    const res = await post(form);
    await res.arrayBuffer();
    return res.status === 200;
  });
});

test('disconnect and session submit kill an active child and release the request slot', async (t) => {
  const env = await setup(t);
  const form = await start(t, env.dir);
  const pidFile = env.marker('pid');
  const waitForChild = () => until(async () => Number(await fsp.readFile(pidFile, 'utf8').catch(() => '')));
  await env.set('hang');
  const controller = new AbortController();
  const active = fetch(form.url + endpoint + '/transcribe', {
    method: 'POST', body: webm, headers: { 'content-type': mimeType }, signal: controller.signal,
  });
  const pid = await waitForChild();
  controller.abort();
  await assert.rejects(active, { name: 'AbortError' });
  await env.clear('hang');
  await until(async () => {
    const res = await post(form);
    await res.arrayBuffer();
    return res.status === 200;
  });
  assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
  await env.clear('pid');
  await env.set('hang');
  const second = post(form);
  const secondPid = await waitForChild();
  await fetch(form.url + '/api/submit', { method: 'POST', body: '{}' });
  await assertError(second, 409, 'session_closed');
  assert.throws(() => process.kill(secondPid, 0), { code: 'ESRCH' });
});
