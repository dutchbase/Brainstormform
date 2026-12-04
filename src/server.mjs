import http from 'node:http';
import fsp from 'node:fs/promises';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { fileURLToPath } from 'node:url';
import { readJson, writeJsonAtomic, sessionDir, openBrowser, readProfile, writeProfile, clearProfile, profilePath } from './session.mjs';
import { appendFragment, allQuestions, SpecError, normalizeProfile, profileFromAnswers } from './schema.mjs';
import { evaluateShowIf } from './render.mjs';
import { previewDoc, PREVIEW_CSP } from './preview.mjs';
import { resolveLocale } from './i18n.mjs';
import { parseArgs } from './args.mjs';
import { MAX_AUDIO_BYTES, speechMimeType, transcribeAudio } from './speech.mjs';
import { speechSettings } from './speech-settings.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const UI_PATH = path.join(__dirname, 'ui.html');
const UI_JS_PATH = path.join(__dirname, 'ui.js');
const SPEECH_UI_PATH = path.join(__dirname, 'speech-ui.js');
const RENDER_PATH = path.join(__dirname, 'render.mjs');
const I18N_PATH = path.join(__dirname, 'i18n.mjs');
const HOST_RE = /^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/;
const MAX_UPLOADS = 200; // ponytail: per-session cap; raise it if bulk uploads matter
const MIME = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.avif': 'image/avif',
};

function sanitizeName(name) {
  const base = path.basename(String(name || 'file'));
  const clean = base.replace(/[^\w.\-() ]+/g, '_').replace(/^\.+/, '').slice(0, 120);
  return clean || 'file';
}

function sendJson(res, code, body) {
  const data = JSON.stringify(body);
  res.writeHead(code, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(data),
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
  });
  res.end(data);
}

function readBody(req, limit, signal) {
  signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    const cleanup = () => {
      req.removeListener('data', onData);
      req.removeListener('end', onEnd);
      signal?.removeEventListener('abort', onAbort);
    };
    const fail = (error) => {
      cleanup();
      req.resume();
      reject(error);
    };
    const onAbort = () => fail(signal.reason);
    const onData = (chunk) => {
      size += chunk.length;
      if (size > limit) {
        fail(new Error('payload-too-large'));
        return;
      }
      chunks.push(chunk);
    };
    const onEnd = () => {
      cleanup();
      resolve(Buffer.concat(chunks));
    };
    req.on('data', onData);
    req.once('end', onEnd);
    req.once('error', fail);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function speechOriginAllowed(req, origin) {
  const site = req.headers['sec-fetch-site'];
  if (site && site !== 'same-origin' && site !== 'none') return false;
  const supplied = req.headers.origin;
  if (!supplied || supplied === origin) return true;
  // The tailnet proxy checks the exact public origin before rewriting Host.
  const forwarded = req.headers['x-forwarded-host'];
  return site === 'same-origin' && req.headers['x-forwarded-proto'] === 'https'
    && /^[a-z0-9.-]+\.ts\.net(?::\d+)?$/i.test(forwarded || '')
    && supplied === `https://${forwarded}`;
}

const SPEECH_STATUS = {
  session_closed: 409,
  audio_too_large: 413,
  unsupported_media: 415,
  invalid_audio: 422,
  audio_too_long: 422,
  no_speech: 422,
  unavailable: 503,
  timeout: 504,
  transcription_failed: 500,
};

const IMAGE_EXT = new Set(Object.keys(MIME));
const PREVIEW_EXT = new Set(['.html', '.htm', '.svg', '.md', '.markdown', '.css', '.js', '.mjs', '.ts', '.tsx', '.jsx', '.vue', '.svelte', '.txt', '.json']);
function buildAssets(spec, token) {
  const root = process.cwd();
  const clientSpec = JSON.parse(JSON.stringify(spec));
  const assets = [];
  const previews = [];
  const assetUrl = (file) => {
    assets.push(file);
    return `/s/${token}/api/asset/${assets.length - 1}`;
  };
  const insideRoot = (resolved) => {
    const rel = path.relative(root, resolved);
    return rel && !rel.startsWith('..') && !path.isAbsolute(rel);
  };
  const localImage = (src) => {
    if (/^(https?:|data:image\/|\/)/i.test(src)) return null;
    const resolved = path.resolve(root, src);
    if (!insideRoot(resolved)) return null;
    if (!IMAGE_EXT.has(path.extname(resolved).toLowerCase())) return null;
    return resolved;
  };
  const localPreview = (src) => {
    if (/^(https?:|data:|\/)/i.test(src)) return null;
    const resolved = path.resolve(root, src);
    if (!insideRoot(resolved)) return null;
    if (!PREVIEW_EXT.has(path.extname(resolved).toLowerCase())) return null;
    return resolved;
  };
  const rewriteImages = (text) => {
    if (typeof text !== 'string' || !text.includes('![')) return text;
    return text.replace(/!\[([^\]]*)\]\(([^)\s]+)\)/g, (match, alt, src) => {
      const file = localImage(src);
      return file ? `![${alt}](${assetUrl(file)})` : match;
    });
  };
  const normalizePreviewField = (preview) => {
    if (!preview || typeof preview !== 'object') return null;
    let code = preview.code;
    if (code == null && preview.src) {
      const file = localPreview(preview.src);
      if (!file) return null;
      try {
        code = fs.readFileSync(file, 'utf8');
      } catch {
        return null;
      }
    }
    if (code == null) return null;
    const out = { language: preview.language, render: preview.render === true, code: String(code) };
    if (preview.title) out.title = preview.title;
    if (preview.alwaysOpen) out.alwaysOpen = true;
    if (preview.theme) out.theme = true;
    if (out.render) {
      previews.push({ language: preview.language, code: out.code });
      out.url = `/s/${token}/api/preview/${previews.length - 1}`;
    }
    return out;
  };
  for (const cat of clientSpec.categories) {
    if (cat.intro) cat.intro = rewriteImages(cat.intro);
    if (cat.preview) cat.preview = normalizePreviewField(cat.preview);
    for (const q of cat.questions) {
      if (q.intro) q.intro = rewriteImages(q.intro);
      if (q.explanation) q.explanation = rewriteImages(q.explanation);
      if (q.preview) q.preview = normalizePreviewField(q.preview);
      if (Array.isArray(q.options)) {
        for (const option of q.options) {
          if (q.type === 'visual' && option.image) {
            const file = localImage(option.image);
            if (file) option.image = assetUrl(file);
          }
          if (option.preview) option.preview = normalizePreviewField(option.preview);
        }
      }
    }
  }
  return { assets, previews, clientSpec };
}

export async function startServer({
  sessionDir: dir,
  spec: initialSpec,
  token,
  maxUpload = 25 * 1024 * 1024,
  onSubmitted,
  onDelivered,
  onActivity,
  onSubmitCommand,
  saveProfile = false,
}) {
  const uploadsDir = path.join(dir, 'uploads');
  const answersPath = path.join(dir, 'answers.json');
  const progressPath = path.join(dir, 'progress.json');
  const questionsPath = path.join(dir, 'questions.json');
  const metaFile = path.join(dir, 'meta.json');
  await fsp.mkdir(uploadsDir, { recursive: true });
  const uiHtml = await fsp.readFile(UI_PATH, 'utf8');
  const uiJs = await fsp.readFile(UI_JS_PATH, 'utf8');
  const speechUi = await fsp.readFile(SPEECH_UI_PATH, 'utf8').catch((error) => {
    if (error.code !== 'ENOENT') throw error;
    return null;
  });
  const renderSrc = await fsp.readFile(RENDER_PATH, 'utf8');
  const i18nSrc = await fsp.readFile(I18N_PATH, 'utf8');

  let revision = 1;
  // A resumed server for an already submitted session must not take a second submit.
  let status = (await readJson(answersPath, null)) ? 'submitted' : 'open';
  let deliveredAt = ((await readJson(metaFile, null)) || {}).deliveredAt || null;
  let uploads = 0;
  let progressRevision = (await readJson(progressPath, null) || {}).revision || 0;
  let spec = initialSpec;
  let built = buildAssets(spec, token);
  const sse = new Set();
  const speechRequests = new Map();
  let transcriptionActive = false;
  let closing = false;
  const sessionId = path.basename(dir);
  let url = '';

  function clientSpec() {
    return built.clientSpec;
  }

  function broadcast(event, data) {
    const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const res of sse) {
      try {
        res.write(payload);
      } catch {
        /* dropped */
      }
    }
  }

  function abortSpeech() {
    for (const controller of speechRequests.keys()) controller.abort(new Error('session_closed'));
  }

  async function handleSpeech(req, res, operation) {
    if (closing || (operation !== 'status' && (status !== 'open' || deliveredAt))) {
      sendJson(res, 409, { error: 'session_closed' });
      return;
    }

    const transcribing = operation === 'transcribe';
    const mimeType = speechMimeType(req.headers['content-type']);
    if (transcribing && !mimeType) {
      sendJson(res, 415, { error: 'unsupported_media' });
      return;
    }
    if (transcribing && Number(req.headers['content-length']) > MAX_AUDIO_BYTES) {
      sendJson(res, 413, { error: 'audio_too_large' });
      return;
    }
    if (transcribing && transcriptionActive) {
      sendJson(res, 409, { error: 'busy' });
      return;
    }
    if (transcribing) transcriptionActive = true;
    const controller = new AbortController();
    const { signal } = controller;
    let done;
    speechRequests.set(controller, new Promise((resolve) => { done = resolve; }));
    const disconnect = () => controller.abort(new Error('disconnected'));
    res.once('close', disconnect);
    const timer = transcribing && setTimeout(() => controller.abort(new Error('timeout')), 90_000);
    try {
      if (transcribing) {
        const bytes = await readBody(req, MAX_AUDIO_BYTES, signal);
        const text = await transcribeAudio(bytes, { mimeType, signal });
        signal.throwIfAborted();
        if (!res.destroyed) sendJson(res, 200, { text });
      } else {
        const speech = await speechSettings(operation, undefined, { signal });
        signal.throwIfAborted();
        if (!res.destroyed) sendJson(res, 200, { speech });
      }
    } catch (error) {
      if (!res.destroyed) {
        let code = error.message;
        if (error.name === 'TimeoutError') code = 'timeout';
        if (['converter_missing', 'model_missing', 'runtime_missing'].includes(code)) code = 'unavailable';
        if (code === 'payload-too-large') code = 'audio_too_large';
        if (!Object.hasOwn(SPEECH_STATUS, code)) code = 'transcription_failed';
        sendJson(res, SPEECH_STATUS[code], { error: code });
      }
    } finally {
      clearTimeout(timer);
      res.removeListener('close', disconnect);
      if (transcribing) transcriptionActive = false;
      speechRequests.delete(controller);
      done();
    }
  }

  async function syncMeta(extra = {}) {
    const meta = (await readJson(metaFile, null)) || {};
    await writeJsonAtomic(metaFile, {
      ...meta,
      status,
      revision,
      questionCount: allQuestions(spec).length,
      ...extra,
    });
  }

  function rawAnswers(answers) {
    const out = {};
    for (const [key, value] of Object.entries(answers || {})) {
      out[key] = value && typeof value === 'object' && !Array.isArray(value) && 'type' in value ? value.value : value;
    }
    return out;
  }

  async function runThenRules(answers) {
    const rules = allQuestions(spec).filter((q) => q.then);
    for (const q of rules) {
      if (q.then.fired) continue;
      if (!evaluateShowIf({ question: q.then.question, op: q.then.op, value: q.then.value }, answers)) continue;
      q.then.fired = true;
      try {
        spec = appendFragment(spec, q.then.add);
        revision += 1;
        built = buildAssets(spec, token);
        await writeJsonAtomic(questionsPath, spec);
        await syncMeta();
        broadcast('appended', { revision, status, spec: clientSpec() });
      } catch {
        /* invalid follow-up: ignore, do not crash the session */
      }
    }
  }

  async function runHook() {
    if (!onSubmitCommand) return;
    try {
      const child = spawn(onSubmitCommand, {
        shell: true,
        detached: true,
        stdio: 'ignore',
        env: {
          ...process.env,
          BRAINSTORMFORM_ANSWERS: answersPath,
          BRAINSTORMFORM_SESSION: sessionId,
          BRAINSTORMFORM_URL: url,
        },
      });
      child.unref();
    } catch {
      /* non-fatal */
    }
  }

  async function handle(req, res) {
    if (onActivity) onActivity();
    const host = req.headers.host || '';
    if (!HOST_RE.test(host)) {
      res.writeHead(403, { 'content-type': 'text/plain', 'cache-control': 'no-store' });
      res.end('forbidden host');
      return;
    }

    const parsed = new URL(req.url, `http://${host}`);
    const segments = parsed.pathname.split('/').filter(Boolean);
    if (segments[0] !== 's' || segments[1] !== token) {
      res.writeHead(404, { 'content-type': 'text/plain', 'cache-control': 'no-store' });
      res.end('not found');
      return;
    }
    const rest = segments.slice(2);

    if (rest.length === 0 && req.method === 'GET') {
      res.writeHead(200, {
        'content-type': 'text/html; charset=utf-8',
        'cache-control': 'no-store',
        'x-content-type-options': 'nosniff',
        'content-security-policy':
          "default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; img-src 'self' blob: data: https:; frame-src 'self'; connect-src 'self'; form-action 'none'; base-uri 'none'",
      });
      res.end(uiHtml.replaceAll('__BF_BASE_URL__', `/s/${token}`));
      return;
    }

    if (rest[0] === 'app' && rest[1] === 'render.mjs' && req.method === 'GET') {
      res.writeHead(200, {
        'content-type': 'text/javascript; charset=utf-8',
        'cache-control': 'no-store',
      });
      res.end(renderSrc);
      return;
    }

    if (rest[0] === 'app' && rest[1] === 'i18n.mjs' && req.method === 'GET') {
      res.writeHead(200, {
        'content-type': 'text/javascript; charset=utf-8',
        'cache-control': 'no-store',
      });
      res.end(i18nSrc);
      return;
    }

    if (rest[0] === 'app' && rest[1] === 'ui.js' && req.method === 'GET') {
      res.writeHead(200, {
        'content-type': 'text/javascript; charset=utf-8',
        'cache-control': 'no-store',
      });
      res.end(uiJs);
      return;
    }

    if (rest[0] === 'app' && rest[1] === 'speech-ui.js' && req.method === 'GET' && speechUi) {
      res.writeHead(200, {
        'content-type': 'text/javascript; charset=utf-8',
        'cache-control': 'no-store',
      });
      res.end(speechUi);
      return;
    }

    if (rest[0] !== 'api') {
      res.writeHead(404, { 'content-type': 'text/plain' });
      res.end('not found');
      return;
    }

    const action = rest[1];

    if (action === 'speech') {
      if (!speechOriginAllowed(req, new URL(`http://${host}`).origin)) {
        sendJson(res, 403, { error: 'forbidden_origin' });
      } else if (req.method === 'GET' && rest.length === 2) {
        await handleSpeech(req, res, 'status');
      } else if (req.method === 'POST' && rest.length === 3 && ['transcribe', 'reset'].includes(rest[2])) {
        await handleSpeech(req, res, rest[2]);
      } else {
        sendJson(res, 404, { error: 'not_found' });
      }
      return;
    }

    if (action === 'questions' && req.method === 'GET') {
      const profile = await readProfile().catch(() => null);
      const locale = resolveLocale(spec.settings && spec.settings.locale, profile && profile.language);
      sendJson(res, 200, { spec: clientSpec(), revision, status, sessionId, delivered: !!deliveredAt, locale });
      return;
    }

    if (action === 'progress' && req.method === 'GET') {
      sendJson(res, 200, (await readJson(progressPath, null)) || { answers: {}, other: {}, notes: {}, skipped: [] });
      return;
    }

    if (action === 'status' && req.method === 'GET') {
      const answers = await readJson(answersPath, null);
      sendJson(res, 200, { submitted: !!answers, status, revision });
      return;
    }

    if (action === 'profile' && req.method === 'GET') {
      sendJson(res, 200, { profile: await readProfile(), path: profilePath() });
      return;
    }

    if (action === 'profile' && req.method === 'POST') {
      let body;
      try {
        body = await readBody(req, 1024 * 1024);
      } catch {
        sendJson(res, 413, { error: 'profile too large' });
        return;
      }
      let payload;
      try {
        payload = JSON.parse(body.toString('utf8'));
      } catch {
        sendJson(res, 400, { error: 'invalid JSON' });
        return;
      }
      if (payload && payload.clear) {
        await clearProfile();
        sendJson(res, 200, { ok: true, profile: null });
        return;
      }
      let profile;
      try {
        profile = normalizeProfile(payload && payload.profile ? payload.profile : payload);
      } catch (err) {
        if (err instanceof SpecError) {
          sendJson(res, 400, { error: err.message });
          return;
        }
        throw err;
      }
      await writeProfile(profile);
      sendJson(res, 200, { ok: true, profile });
      return;
    }

    if (action === 'events' && req.method === 'GET') {
      res.writeHead(200, {
        'content-type': 'text/event-stream',
        'cache-control': 'no-store',
        connection: 'keep-alive',
      });
      res.write(`event: hello\ndata: ${JSON.stringify({ revision, status })}\n\n`);
      sse.add(res);
      const heartbeat = setInterval(() => {
        try {
          res.write(': ping\n\n');
        } catch {
          /* dropped */
        }
      }, 20000);
      req.on('close', () => {
        clearInterval(heartbeat);
        sse.delete(res);
      });
      return;
    }

    if (action === 'asset' && req.method === 'GET') {
      const index = Number(rest[2]);
      const file = built.assets[index];
      if (!file) {
        sendJson(res, 404, { error: 'unknown asset' });
        return;
      }
      try {
        await fsp.access(file);
      } catch {
        sendJson(res, 404, { error: 'asset not found' });
        return;
      }
      res.writeHead(200, {
        'content-type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream',
        'cache-control': 'no-store',
      });
      fs.createReadStream(file).pipe(res);
      return;
    }

    if (action === 'preview' && req.method === 'GET') {
      const entry = built.previews[Number(rest[2])];
      if (!entry) {
        sendJson(res, 404, { error: 'unknown preview' });
        return;
      }
      const dark = parsed.searchParams.get('theme') === 'dark';
      res.writeHead(200, {
        'content-type': 'text/html; charset=utf-8',
        'cache-control': 'no-store',
        'x-content-type-options': 'nosniff',
        'content-security-policy': PREVIEW_CSP,
      });
      res.end(previewDoc(entry.language, entry.code, { dark }));
      return;
    }

    if (action === 'progress' && req.method === 'POST') {
      let body;
      try {
        body = await readBody(req, 2 * 1024 * 1024);
      } catch {
        sendJson(res, 413, { error: 'progress too large' });
        return;
      }
      let payload;
      try {
        payload = JSON.parse(body.toString('utf8'));
      } catch {
        sendJson(res, 400, { error: 'invalid JSON' });
        return;
      }
      const prev = (await readJson(progressPath, null)) || {};
      const nextAnswers = payload.answers || {};
      const changed = new Set();
      const track = (before, after) => {
        const keys = new Set([...Object.keys(before || {}), ...Object.keys(after || {})]);
        for (const key of keys) if (JSON.stringify((before || {})[key]) !== JSON.stringify((after || {})[key])) changed.add(key);
      };
      track(prev.answers, nextAnswers);
      track(prev.other, payload.other);
      track(prev.notes, payload.notes);
      const delegated = Array.isArray(payload.delegated) ? payload.delegated.map(String) : [];
      const before = new Set(Array.isArray(prev.delegated) ? prev.delegated : []);
      for (const id of delegated) if (!before.has(id)) changed.add(id);
      for (const id of before) if (!delegated.includes(id)) changed.add(id);
      progressRevision += 1;
      await writeJsonAtomic(progressPath, {
        answers: nextAnswers,
        other: payload.other || {},
        notes: payload.notes && typeof payload.notes === 'object' ? payload.notes : {},
        skipped: Array.isArray(payload.skipped) ? payload.skipped : [],
        delegated,
        revision: progressRevision,
        changed: [...changed],
        updatedAt: new Date().toISOString(),
      });
      await runThenRules(nextAnswers);
      sendJson(res, 200, { ok: true, revision, progressRevision, status });
      return;
    }

    if (action === 'append' && req.method === 'POST') {
      if (status !== 'open') {
        sendJson(res, 409, { error: 'session already submitted; start a new session' });
        return;
      }
      let body;
      try {
        body = await readBody(req, 2 * 1024 * 1024);
      } catch {
        sendJson(res, 413, { error: 'fragment too large' });
        return;
      }
      let fragment;
      try {
        fragment = JSON.parse(body.toString('utf8'));
      } catch {
        sendJson(res, 400, { error: 'invalid JSON' });
        return;
      }
      let next;
      try {
        next = appendFragment(spec, fragment);
      } catch (err) {
        if (err instanceof SpecError) {
          sendJson(res, 400, { error: err.message });
          return;
        }
        throw err;
      }
      spec = next;
      revision += 1;
      built = buildAssets(spec, token);
      await writeJsonAtomic(questionsPath, spec);
      await syncMeta();
      broadcast('appended', { revision, status, spec: clientSpec() });
      sendJson(res, 200, { revision, questionCount: allQuestions(spec).length });
      return;
    }

    if (action === 'upload' && req.method === 'POST') {
      if (uploads >= MAX_UPLOADS) {
        sendJson(res, 413, { error: 'too many uploads for this session' });
        return;
      }
      const original = sanitizeName(parsed.searchParams.get('name') || 'file');
      let body;
      try {
        body = await readBody(req, maxUpload);
      } catch (err) {
        if (err.message === 'payload-too-large') {
          sendJson(res, 413, { error: 'file exceeds the upload limit' });
          return;
        }
        throw err;
      }
      const stored = `${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}-${original}`;
      const full = path.join(uploadsDir, stored);
      await fsp.writeFile(full, body);
      uploads += 1;
      sendJson(res, 200, {
        name: original,
        path: full,
        size: body.length,
        mime: req.headers['content-type'] || 'application/octet-stream',
      });
      return;
    }

    if (action === 'submit' && req.method === 'POST') {
      if (status === 'submitted') {
        // A retry after a lost response must not look like a failure. The first
        // submission stays; this one is ignored.
        sendJson(res, 200, { ok: true, alreadySubmitted: true });
        return;
      }
      let body;
      try {
        body = await readBody(req, 5 * 1024 * 1024);
      } catch {
        sendJson(res, 413, { error: 'submission too large' });
        return;
      }
      let payload;
      try {
        payload = JSON.parse(body.toString('utf8'));
      } catch {
        sendJson(res, 400, { error: 'invalid JSON' });
        return;
      }
      const record = {
        sessionId,
        submittedAt: new Date().toISOString(),
        durationMs: payload && payload.durationMs,
        answers: (payload && payload.answers) || {},
        notes: payload && payload.notes && typeof payload.notes === 'object' ? payload.notes : {},
        skipped: Array.isArray(payload && payload.skipped) ? payload.skipped : [],
        unanswered: Array.isArray(payload && payload.unanswered) ? payload.unanswered : [],
        hidden: Array.isArray(payload && payload.hidden) ? payload.hidden : [],
        delegated: Array.isArray(payload && payload.delegated) ? payload.delegated.map(String) : [],
      };
      if (saveProfile) {
        try {
          await writeProfile(profileFromAnswers(record));
        } catch {
          /* a malformed profile form must not fail the submission */
        }
      }
      await writeJsonAtomic(answersPath, record);
      status = 'submitted';
      abortSpeech();
      sendJson(res, 200, { ok: true });
      try {
        await runThenRules(rawAnswers(record.answers));
        await syncMeta({ submittedAt: record.submittedAt });
        broadcast('state', { revision, status });
        if (onSubmitted) onSubmitted(record);
        runHook();
      } catch {
        /* post-response work must not affect the already-sent submission */
      }
      return;
    }

    if (action === 'delivered' && req.method === 'POST') {
      deliveredAt = new Date().toISOString();
      abortSpeech();
      await syncMeta({ deliveredAt });
      broadcast('delivered', { deliveredAt });
      sendJson(res, 200, { ok: true });
      if (onDelivered) onDelivered();
      return;
    }

    if (action === 'shutdown' && req.method === 'POST') {
      sendJson(res, 200, { ok: true });
      closing = true;
      abortSpeech();
      setTimeout(close, 50);
      return;
    }

    res.writeHead(404, { 'content-type': 'text/plain' });
    res.end('not found');
  }

  const server = http.createServer((req, res) => {
    handle(req, res).catch((err) => {
      try {
        sendJson(res, 500, { error: String((err && err.message) || err) });
      } catch {
        /* response already sent */
      }
    });
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });

  const port = server.address().port;
  url = `http://127.0.0.1:${port}/s/${token}`;

  async function close() {
    closing = true;
    abortSpeech();
    broadcast('closed', { status });
    for (const res of sse) {
      try {
        res.end();
      } catch {
        /* ignore */
      }
    }
    sse.clear();
    const closed = new Promise((resolve) => server.close(resolve));
    try {
      server.closeAllConnections?.();
    } catch {
      /* older node */
    }
    await Promise.all([closed, ...speechRequests.values()]);
  }

  return {
    server,
    port,
    url,
    close,
    answersPath,
    uploadsDir,
    getRevision: () => revision,
    getStatus: () => status,
  };
}

async function runDaemon() {
  const args = parseArgs(process.argv.slice(2));
  const id = args.session;
  if (!id) throw new Error('--session is required');
  const dir = sessionDir(id);
  const spec = JSON.parse(await fsp.readFile(path.join(dir, 'questions.json'), 'utf8'));
  const meta = (await readJson(path.join(dir, 'meta.json'), null)) || {};
  if (!meta.token) throw new Error('session meta is missing a token');

  const maxUpload = args['max-upload'] ? Number(args['max-upload']) * 1024 * 1024 : 25 * 1024 * 1024;
  const idleMs = args['idle-timeout'] ? Number(args['idle-timeout']) * 1000 : 60 * 60 * 1000;

  const { port, url, close } = await startServer({
    sessionDir: dir,
    spec,
    token: meta.token,
    maxUpload,
    onActivity: () => touch(),
    // Let the open form show "your agent has the answers" before we stop.
    onDelivered: () => setTimeout(shutdown, 1500),
    onSubmitCommand: meta.onSubmit,
    saveProfile: meta.saveProfile === true,
  });

  await writeJsonAtomic(path.join(dir, 'meta.json'), { ...meta, pid: process.pid, port, url });

  let timer;
  let closing = false;
  function touch() {
    clearTimeout(timer);
    if (idleMs > 0) timer = setTimeout(shutdown, idleMs);
  }
  function shutdown() {
    if (closing) return;
    closing = true;
    clearTimeout(timer);
    // Give an in-flight submit response a moment to flush before closeAllConnections
    // tears the socket down. The session files stay: answers must remain readable
    // after the server is gone; pruneSessions removes them after 24 h.
    setTimeout(() => {
      close().finally(() => process.exit(0));
    }, 200);
  }

  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);

  touch();
  if (args.open) openBrowser(url);
  process.stderr.write(`brainstormform: ${url}\n`);
}

const isMain =
  process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;

if (isMain) {
  runDaemon().catch((err) => {
    process.stderr.write('brainstormform server: ' + (err && err.message ? err.message : String(err)) + '\n');
    process.exit(1);
  });
}
