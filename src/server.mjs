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
import { evaluateShowIf, renderMarkdown } from './render.mjs';
import { parseArgs } from './args.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const UI_PATH = path.join(__dirname, 'ui.html');
const UI_JS_PATH = path.join(__dirname, 'ui.js');
const RENDER_PATH = path.join(__dirname, 'render.mjs');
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

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let tooBig = false;
    const onData = (chunk) => {
      if (tooBig) return;
      size += chunk.length;
      if (size > limit) {
        tooBig = true;
        req.removeListener('data', onData);
        req.resume();
        reject(new Error('payload-too-large'));
        return;
      }
      chunks.push(chunk);
    };
    req.on('data', onData);
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', (err) => {
      if (!tooBig) reject(err);
    });
  });
}

const IMAGE_EXT = new Set(Object.keys(MIME));
const PREVIEW_EXT = new Set(['.html', '.htm', '.svg', '.md', '.markdown', '.css', '.js', '.mjs', '.ts', '.tsx', '.jsx', '.vue', '.svelte', '.txt', '.json']);
const PREVIEW_CSP =
  "sandbox allow-scripts; default-src 'none'; img-src https: data:; media-src https: data:; " +
  "style-src 'unsafe-inline' https:; font-src https: data:; script-src 'unsafe-inline' https:; " +
  "connect-src https:; base-uri 'none'; form-action 'none'";
const PREVIEW_HELPERS =
  '<style>*{box-sizing:border-box}body{margin:0;padding:16px;font-family:ui-sans-serif,system-ui,-apple-system,"Segoe UI",Roboto,Inter,Helvetica,Arial,sans-serif;color:#111;background:#fff}svg{max-width:100%;height:auto}</style>' +
  '<script src="https://cdn.tailwindcss.com"></script>';

function previewDoc(language, code) {
  if (language === 'svg') {
    return '<!doctype html><html><head><meta charset="utf-8">' + PREVIEW_HELPERS +
      '</head><body style="display:grid;place-items:center;min-height:100vh">' + code + '</body></html>';
  }
  if (language === 'markdown') {
    return '<!doctype html><html><head><meta charset="utf-8">' + PREVIEW_HELPERS +
      '</head><body>' + renderMarkdown(code) + '</body></html>';
  }
  if (/<html[\s>]|<!doctype/i.test(code)) {
    return /<head[\s>]/i.test(code) ? code.replace(/<head([^>]*)>/i, (m) => m + PREVIEW_HELPERS) : PREVIEW_HELPERS + code;
  }
  return '<!doctype html><html><head><meta charset="utf-8">' + PREVIEW_HELPERS + '</head><body>' + code + '</body></html>';
}

function withTheme(html, dark) {
  if (!dark) return html;
  const style = '<style>:root{color-scheme:dark}html,body{background:#0c0e14;color:#edf0f7}</style>';
  return /<\/body>/i.test(html) ? html.replace(/<\/body>/i, style + '</body>') : html + style;
}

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
      previews.push({ html: previewDoc(preview.language, out.code) });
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
  const renderSrc = await fsp.readFile(RENDER_PATH, 'utf8');

  let revision = 1;
  // A resumed server for an already submitted session must not take a second submit.
  let status = (await readJson(answersPath, null)) ? 'submitted' : 'open';
  let deliveredAt = ((await readJson(metaFile, null)) || {}).deliveredAt || null;
  let uploads = 0;
  let progressRevision = (await readJson(progressPath, null) || {}).revision || 0;
  let spec = initialSpec;
  let built = buildAssets(spec, token);
  const sse = new Set();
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
      res.writeHead(403, { 'content-type': 'text/plain' });
      res.end('forbidden host');
      return;
    }

    const parsed = new URL(req.url, `http://${host}`);
    const segments = parsed.pathname.split('/').filter(Boolean);
    if (segments[0] !== 's' || segments[1] !== token) {
      res.writeHead(404, { 'content-type': 'text/plain' });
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

    if (rest[0] === 'app' && rest[1] === 'ui.js' && req.method === 'GET') {
      res.writeHead(200, {
        'content-type': 'text/javascript; charset=utf-8',
        'cache-control': 'no-store',
      });
      res.end(uiJs);
      return;
    }

    if (rest[0] !== 'api') {
      res.writeHead(404, { 'content-type': 'text/plain' });
      res.end('not found');
      return;
    }

    const action = rest[1];

    if (action === 'questions' && req.method === 'GET') {
      sendJson(res, 200, { spec: clientSpec(), revision, status, sessionId, delivered: !!deliveredAt });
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
      res.end(withTheme(entry.html, dark));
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
      progressRevision += 1;
      await writeJsonAtomic(progressPath, {
        answers: nextAnswers,
        other: payload.other || {},
        notes: payload.notes && typeof payload.notes === 'object' ? payload.notes : {},
        skipped: Array.isArray(payload.skipped) ? payload.skipped : [],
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
      await syncMeta({ deliveredAt });
      broadcast('delivered', { deliveredAt });
      sendJson(res, 200, { ok: true });
      if (onDelivered) onDelivered();
      return;
    }

    if (action === 'shutdown' && req.method === 'POST') {
      sendJson(res, 200, { ok: true });
      setTimeout(() => server.close(), 50);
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
    for (const res of sse) {
      try {
        res.end();
      } catch {
        /* ignore */
      }
    }
    sse.clear();
    try {
      server.closeAllConnections?.();
    } catch {
      /* older node */
    }
    await new Promise((resolve) => server.close(resolve));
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
