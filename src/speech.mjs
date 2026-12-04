import { spawn } from 'node:child_process';
import { constants } from 'node:fs';
import { access, open, readFile, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { configRoot } from './session.mjs';

export const MAX_AUDIO_BYTES = 8 * 1024 * 1024;
const SAMPLE_RATE = 16000;
const BYTES_PER_SECOND = SAMPLE_RATE * 2;
const MAX_PCM_BYTES = 120 * BYTES_PER_SECOND;
const LIMIT_MS = 90_000;
const WEBM_HEADER = Buffer.from([0x1a, 0x45, 0xdf, 0xa3]);

export function speechMimeType(contentType = '') {
  const type = contentType.split(';', 1)[0].trim().toLowerCase();
  return type === 'audio/webm' || type === 'audio/mp4' ? type : null;
}

function readVInt(bytes, offset, keepMarker = false) {
  const first = bytes[offset];
  if (!first) return null;
  const length = Math.clz32(first) - 23;
  if (length > 4 || offset + length > bytes.length) return null;
  const raw = bytes.readUIntBE(offset, length);
  return { length, value: keepMarker ? raw : raw - 2 ** (7 * length) };
}

function isWebm(bytes) {
  if (!bytes.subarray(0, 4).equals(WEBM_HEADER)) return false;
  const header = readVInt(bytes, 4);
  if (!header) return false;
  let offset = 4 + header.length;
  const end = offset + header.value;
  if (end > bytes.length) return false;
  while (offset < end) {
    const id = readVInt(bytes, offset, true);
    if (!id) return false;
    const size = readVInt(bytes, offset + id.length);
    if (!size) return false;
    offset += id.length + size.length;
    const next = offset + size.value;
    if (next > end) return false;
    if (id.value === 0x4282) return bytes.toString('ascii', offset, next) === 'webm';
    offset = next;
  }
  return false;
}

function isMp4(bytes) {
  return bytes.length >= 16
    && bytes.readUInt32BE(0) >= 16
    && bytes.readUInt32BE(0) <= bytes.length
    && bytes.toString('ascii', 4, 8) === 'ftyp'
    && bytes.toString('ascii', 8, 12) !== 'qt  ';
}

async function fileIdentity(file) {
  const resolved = await realpath(file);
  const info = await stat(resolved, { bigint: true });
  if (!info.isFile()) throw new Error('not a file');
  return {
    path: resolved,
    key: [resolved, info.dev, info.ino, info.size, info.mtimeNs, info.ctimeNs].join('\0'),
  };
}

async function findProgram(name) {
  for (const dir of (process.env.PATH || '').split(path.delimiter).filter(Boolean)) {
    const file = path.resolve(dir, name);
    try {
      await access(file, constants.X_OK);
      return await fileIdentity(file);
    } catch {
      continue;
    }
  }
  return null;
}

async function findModel() {
  const file = path.join(configRoot(), 'models', 'ggml-base.bin');
  try {
    const model = await fileIdentity(file);
    const handle = await open(model.path, constants.O_RDONLY | constants.O_NONBLOCK);
    try {
      if (!(await handle.stat()).isFile()) return null;
      const { bytesRead } = await handle.read(Buffer.alloc(1), 0, 1, 0);
      return bytesRead ? model : null;
    } finally {
      await handle.close();
    }
  } catch {
    return null;
  }
}

async function findChain() {
  const [whisper, ffmpeg, model] = await Promise.all([
    findProgram('whisper-cli'), findProgram('ffmpeg'), findModel(),
  ]);
  if (!whisper) throw new Error('runtime_missing');
  if (!ffmpeg) throw new Error('converter_missing');
  if (!model) throw new Error('model_missing');
  return {
    whisper: whisper.path, ffmpeg: ffmpeg.path, model: model.path,
    key: [whisper.key, ffmpeg.key, model.key].join('\n'),
  };
}

function run(binary, args, input, { limit, signal, errorCode }) {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const child = spawn(binary, args, { stdio: ['pipe', 'pipe', 'pipe'] });
    const chunks = [];
    let outputSize = 0;
    let failed = false;
    let diagnostics = '';
    const stop = () => child.kill('SIGKILL');
    signal.addEventListener('abort', stop, { once: true });
    child.on('error', () => { failed = true; });
    child.stdin.on('error', () => { /* An early child exit closes its input. */ });
    child.stdout.on('data', (chunk) => {
      outputSize += chunk.length;
      if (outputSize > limit) {
        failed = true;
        stop();
      } else {
        chunks.push(chunk);
      }
    });
    child.stderr.on('data', (chunk) => {
      // Some whisper.cpp releases report invalid arguments on stderr with exit code zero.
      if (diagnostics.length < 8192) diagnostics += chunk.toString('utf8');
    });
    child.on('close', (code) => {
      signal.removeEventListener('abort', stop);
      if (signal.aborted) reject(signal.reason);
      else if (failed || code !== 0 || /(?:^|\n)(?:error: |whisper_full[^\n]*failed)/i.test(diagnostics)) {
        reject(new Error(errorCode));
      } else {
        resolve(Buffer.concat(chunks));
      }
    });
    child.stdin.end(input);
  });
}

async function decode(ffmpeg, input, mimeType, signal) {
  const webm = mimeType === 'audio/webm';
  if (!(webm ? isWebm(input) : isMp4(input))) throw new Error('invalid_audio');
  const pcm = await run(ffmpeg, [
    '-hide_banner', '-loglevel', 'error', '-nostdin', '-xerror',
    '-protocol_whitelist', 'pipe', '-threads', '1',
    '-f', webm ? 'webm' : 'mov', '-c:a', webm ? 'opus' : 'aac',
    '-i', 'pipe:0', '-map', '0:a:0', '-t', '120.125',
    '-ac', '1', '-ar', String(SAMPLE_RATE), '-f', 's16le', 'pipe:1',
  ], input, { signal, limit: MAX_PCM_BYTES + BYTES_PER_SECOND, errorCode: 'invalid_audio' });
  if (!pcm.length || pcm.length % 2 !== 0) throw new Error('invalid_audio');
  if (pcm.length > MAX_PCM_BYTES) throw new Error('audio_too_long');
  return pcm;
}

function wav(pcm) {
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(pcm.length + 36, 4);
  header.write('WAVEfmt ', 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(SAMPLE_RATE, 24);
  header.writeUInt32LE(BYTES_PER_SECOND, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, pcm]);
}

async function infer(chain, pcm, signal) {
  // With stdin input, Whisper 1.9.5 needs a distinct output name to print segments.
  const result = await run(chain.whisper, [
    '-m', chain.model, '-f', '-', '-of', 'brainstormform', '-t', '4', '-ng', '-l', 'auto', '-np', '-nt',
  ], wav(pcm), { signal, limit: 128 * 1024, errorCode: 'transcription_failed' });
  return result.toString('utf8').trim();
}

function timedSignal(signal) {
  const timeout = AbortSignal.timeout(LIMIT_MS);
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}

export async function transcribeAudio(bytes, { mimeType, signal } = {}) {
  const inputType = speechMimeType(mimeType);
  if (!inputType) throw new Error('unsupported_media');
  if (bytes.length > MAX_AUDIO_BYTES) throw new Error('audio_too_large');
  const deadline = timedSignal(signal);
  deadline.throwIfAborted();
  const chain = await findChain();
  const pcm = await decode(chain.ffmpeg, bytes, inputType, deadline);
  if (!pcm.some((byte) => byte !== 0)) throw new Error('no_speech');
  const text = await infer(chain, pcm, deadline);
  if (!text) throw new Error('no_speech');
  return text;
}

const availability = { available: true, reason: null };
let successfulKey;
let runningProbe;

async function checkChain(chain, signal) {
  // The fixtures contain a synthetic voice saying “This is a test of speech recognition.”
  for (const [mime, ext] of [['audio/webm', 'webm'], ['audio/mp4', 'mp4']]) {
    const bytes = await readFile(new URL(`./speech-fixtures/probe.${ext}`, import.meta.url));
    const text = await infer(chain, await decode(chain.ffmpeg, bytes, mime, signal), signal);
    if (!text) throw new Error('probe_failed');
  }
  successfulKey = chain.key;
  return availability;
}

export async function probeSpeech({ signal } = {}) {
  signal?.throwIfAborted();
  let chain;
  try {
    chain = await findChain();
  } catch (error) {
    return { available: false, reason: error.message };
  }
  signal?.throwIfAborted();
  if (successfulKey === chain.key) return availability;

  let entry = runningProbe;
  if (!entry || entry.key !== chain.key || entry.controller.signal.aborted) {
    const controller = new AbortController();
    entry = { key: chain.key, controller, clients: 0 };
    runningProbe = entry;
    entry.promise = checkChain(chain, timedSignal(controller.signal))
      .catch(() => ({ available: false, reason: 'probe_failed' }))
      .finally(() => { if (runningProbe === entry) runningProbe = null; });
  }
  entry.clients += 1;
  let onAbort;
  try {
    if (!signal) return await entry.promise;
    const aborted = new Promise((_, reject) => {
      onAbort = () => reject(signal.reason);
      signal.addEventListener('abort', onAbort, { once: true });
    });
    return await Promise.race([entry.promise, aborted]);
  } finally {
    signal?.removeEventListener('abort', onAbort);
    entry.clients -= 1;
    if (!entry.clients && runningProbe === entry) {
      entry.controller.abort();
      await entry.promise;
    }
  }
}
