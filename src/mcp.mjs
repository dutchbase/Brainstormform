import readline from 'node:readline';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { normalizeSpec, VERSION, SpecError, guideText, profileSummary, recommendationHint } from './schema.mjs';
import { formatAnswers, progressRecord } from './render.mjs';
import { speechActions, speechSettings } from './speech-settings.mjs';
import {
  createSession,
  startDetachedServer,
  waitForAnswers,
  closeSession,
  keepSession,
  sessionDir,
  readJson,
  readProfile,
  profilePath,
} from './session.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const PROTOCOL_VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05'];
const DEFAULT_PROTOCOL = PROTOCOL_VERSIONS[0];

function send(message) {
  process.stdout.write(JSON.stringify(message) + '\n');
}

function ok(id, result) {
  return { jsonrpc: '2.0', id, result };
}

function error(id, code, message) {
  return { jsonrpc: '2.0', id, error: { code, message } };
}

function textResult(payload, isError = false) {
  return {
    content: [{ type: 'text', text: typeof payload === 'string' ? payload : JSON.stringify(payload) }],
    isError,
  };
}

const GUIDE_URI = 'brainstormform://guide';
const PROFILE_URI = 'brainstormform://profile';

const resourceUri = (sessionId) => `brainstormform://session/${sessionId}`;

const watchers = new Map();

// Codex cuts an MCP tool call off after its tool_timeout_sec (60 s by default),
// so a long blocking wait never returns there. Unless the server was started
// with --max-wait (setup does that together with a longer tool_timeout_sec),
// Codex waits are capped below that limit and the agent calls again.
const CODEX_WAIT_CAP = 50;
const NEXT_AFTER_ASK =
  'Give the user the url. Then call wait_for_answers({ sessionId }) and repeat it until it returns the answers.';
const NEXT_AFTER_OPEN_WAIT =
  'The user has not pressed Finish yet. Call wait_for_answers again with the same sessionId. Do not end your turn.';

let clientName;
let maxWaitSeconds;

export function waitCap(name, maxWait) {
  if (Number.isFinite(maxWait) && maxWait > 0) return maxWait;
  if (/codex/i.test(String(name || ''))) return CODEX_WAIT_CAP;
  return Infinity;
}

function progressInterval() {
  const ms = Number(process.env.BRAINSTORMFORM_PROGRESS_MS);
  return Number.isFinite(ms) && ms > 0 ? ms : 15000;
}

async function answeredCount(sessionId) {
  const progress = await readJson(path.join(sessionDir(sessionId), 'progress.json'), null);
  return progress && progress.answers ? Object.keys(progress.answers).length : 0;
}

// Wait for Finish, sending MCP progress notifications while the client listens.
async function waitWithProgress(sessionId, timeoutSeconds, ctx = {}) {
  const seconds = Math.min(timeoutSeconds, waitCap(clientName, maxWaitSeconds));
  let timer = null;
  if (ctx.progress) {
    const start = Date.now();
    const meta = await readJson(path.join(sessionDir(sessionId), 'meta.json'), null);
    const total = meta && meta.questionCount;
    timer = setInterval(async () => {
      const elapsed = Math.round((Date.now() - start) / 100) / 10;
      const answered = await answeredCount(sessionId);
      ctx.progress(elapsed, `Waiting for the user: ${answered} of ${total} answered`);
    }, progressInterval());
  }
  try {
    return await waitForAnswers(sessionId, {
      timeoutMs: Number.isFinite(seconds) ? Math.max(0, seconds) * 1000 : 600000,
      signal: ctx.signal,
    });
  } finally {
    if (timer) clearInterval(timer);
  }
}

function notify(level, data, uri) {
  send({ jsonrpc: '2.0', method: 'notifications/message', params: { level, logger: 'brainstormform', data } });
  if (uri) send({ jsonrpc: '2.0', method: 'notifications/resources/updated', params: { uri } });
}

function startWatch(sessionId) {
  if (watchers.has(sessionId)) return;
  const dir = sessionDir(sessionId);
  let timer = null;
  let closed = false;
  let watcher;
  try {
    watcher = fs.watch(dir, (event, filename) => {
      if (closed || !filename) return;
      clearTimeout(timer);
      timer = setTimeout(async () => {
        const answers = await readJson(path.join(dir, 'answers.json'), null);
        if (answers) {
          notify('info', { sessionId, event: 'submitted' }, resourceUri(sessionId));
        } else {
          notify('info', { sessionId, event: 'updated' }, resourceUri(sessionId));
        }
      }, 250);
    });
  } catch {
    return;
  }
  watchers.set(sessionId, {
    close() {
      closed = true;
      clearTimeout(timer);
      try {
        watcher.close();
      } catch {
        /* ignore */
      }
      watchers.delete(sessionId);
    },
  });
}

function stopWatch(sessionId) {
  const watcher = watchers.get(sessionId);
  if (watcher) watcher.close();
}

async function finish(sessionId, answers, meta, format = 'full') {
  let output = answers;
  if (meta && meta.keep) {
    const kept = await keepSession(sessionId, answers);
    output = kept.answers;
  }
  let spec = null;
  if (format !== 'full') spec = await readJson(path.join(sessionDir(sessionId), 'questions.json'), null);
  stopWatch(sessionId);
  await closeSession(sessionId);
  return format === 'full' ? output : formatAnswers(spec, output, format);
}

const ASK_SCHEMA = {
  type: 'object',
  properties: {
    title: { type: 'string' },
    intro: { type: 'string' },
    settings: { type: 'object', description: 'pageSize, theme, submitLabel, finishLabel' },
    categories: { type: 'array', items: { type: 'object' }, description: 'Grouped questions: [{ title, intro?, questions: [...] }]' },
    questions: { type: 'array', items: { type: 'object' }, description: 'Flat alternative to categories' },
    open: { type: 'boolean', description: 'Open the form in the default browser (default true)' },
    waitSeconds: { type: 'number', description: 'Block up to this many seconds for the user to finish; 0 returns immediately (default 0)' },
    keep: { type: 'boolean', description: 'Copy the session (with uploads) to ./brainstormform-<id>/ instead of deleting it' },
    preset: { type: 'string', description: 'Use a bundled question bank, e.g. "profile" or "discovery"' },
    saveAsProfile: { type: 'boolean', description: 'On submit, store the answers as the global user profile (use with preset "profile")' },
  },
};

const READ_SCHEMA = {
  type: 'object',
  properties: {
    sessionId: { type: 'string' },
    format: { enum: ['full', 'json', 'md'], description: 'Answer shape; "json" is a compact id→value map, "md" is Markdown (default full)' },
    since: { type: 'number', description: 'Return the ids in "changed" that were updated after this progressRevision (empty when up to date). "answers" is always the full current set.' },
  },
  required: ['sessionId'],
};

const ADD_SCHEMA = {
  type: 'object',
  properties: {
    sessionId: { type: 'string' },
    categories: { type: 'array', items: { type: 'object' } },
    questions: { type: 'array', items: { type: 'object' } },
    title: { type: 'string' },
  },
  required: ['sessionId'],
};

const WAIT_SCHEMA = {
  type: 'object',
  properties: {
    sessionId: { type: 'string' },
    timeoutSeconds: { type: 'number', description: 'How long to wait for Finish (default 600); 0 returns immediately so you can poll' },
    format: { enum: ['full', 'json', 'md'], description: 'Answer shape (default full)' },
  },
  required: ['sessionId'],
};

async function callAsk(args, ctx = {}) {
  const { open = true, waitSeconds = 0, keep = false, saveAsProfile = false, preset, ...spec } = args || {};
  let input = spec;
  if (preset) {
    try {
      input = JSON.parse(await fsp.readFile(path.resolve(__dirname, '..', 'presets', String(preset) + '.json'), 'utf8'));
    } catch {
      return textResult('Unknown preset "' + preset + '".', true);
    }
  }
  let normalized;
  try {
    normalized = normalizeSpec(input);
  } catch (err) {
    if (err instanceof SpecError) return textResult('Invalid spec: ' + err.message, true);
    throw err;
  }
  const { id } = await createSession(normalized, { keep, saveProfile: saveAsProfile });
  const meta = await startDetachedServer(id, { open, idleTimeout: 3600 });
  startWatch(id);
  const info = {
    sessionId: id, url: meta.url, status: 'open', profile: profileSummary(await readProfile()),
    speech: await speechSettings('status', undefined, { signal: ctx.signal }), next: NEXT_AFTER_ASK,
  };
  const hint = recommendationHint(normalized);
  if (hint) info.hint = hint;

  if (waitSeconds > 0) {
    const { answers, meta: latest } = await waitWithProgress(id, waitSeconds, ctx);
    if (answers) return textResult(await finish(id, answers, { ...latest, keep }));
  }
  return textResult(info);
}

async function callGetProfile() {
  const profile = await readProfile();
  return textResult({ configured: !!profile, profile, path: profilePath(), summary: profileSummary(profile) });
}

async function callRead(args) {
  const sessionId = args && args.sessionId;
  if (!sessionId) return textResult('sessionId is required', true);
  const dir = sessionDir(sessionId);
  const meta = await readJson(path.join(dir, 'meta.json'), null);
  if (!meta) return textResult('Unknown session "' + sessionId + '".', true);
  const progress = (await readJson(path.join(dir, 'progress.json'), null)) || { answers: {}, other: {}, notes: {}, skipped: [] };
  const final = await readJson(path.join(dir, 'answers.json'), null);
  // Reading the final answers counts as delivery: stop the form server (files stay).
  if (final && !meta.deliveredAt) {
    stopWatch(sessionId);
    await closeSession(sessionId);
  }
  const since = args.since !== undefined ? Number(args.since) : null;
  const hasSince = Number.isFinite(since);
  const record = progressRecord({
    sessionId,
    status: meta.status || (final ? 'submitted' : 'open'),
    revision: meta.revision,
    url: meta.url,
    progress,
    final,
    since,
  });
  const format = args.format || 'full';
  if (hasSince || format === 'full') return textResult(record);
  const spec = await readJson(path.join(dir, 'questions.json'), null);
  return textResult(formatAnswers(spec, record, format));
}

async function callAdd(args) {
  const sessionId = args && args.sessionId;
  if (!sessionId) return textResult('sessionId is required', true);
  const meta = await readJson(path.join(sessionDir(sessionId), 'meta.json'), null);
  if (!meta) return textResult('Unknown session "' + sessionId + '".', true);
  if (!meta.url) return textResult('Session is not live.', true);
  const fragment = { categories: args.categories, questions: args.questions, title: args.title };
  const res = await fetch(meta.url + '/api/append', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(fragment),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) return textResult(body.error || 'append failed (HTTP ' + res.status + ')', true);
  return textResult(body);
}

async function callWait(args, ctx = {}) {
  const sessionId = args && args.sessionId;
  if (!sessionId) return textResult('sessionId is required', true);
  const requested = args.timeoutSeconds === undefined ? 600 : Number(args.timeoutSeconds);
  const timeoutSeconds = Number.isFinite(requested) ? Math.max(0, requested) : 600;
  const { answers, meta, error } = await waitWithProgress(sessionId, timeoutSeconds, ctx);
  if (answers) return textResult(await finish(sessionId, answers, meta, (args && args.format) || 'full'));
  if (error === 'unknown-session') return textResult('Unknown session "' + sessionId + '".', true);
  if (error === 'server-exited') return textResult('Session "' + sessionId + '" ended before submission.', true);
  if (error === 'cancelled') return textResult({ status: 'cancelled', sessionId });
  return textResult({
    status: 'open',
    sessionId,
    url: meta && meta.url,
    answered: await answeredCount(sessionId),
    total: meta && meta.questionCount,
    next: NEXT_AFTER_OPEN_WAIT,
  });
}

export async function handle(msg, ctx = {}) {
  if (!msg || typeof msg !== 'object' || msg.id === undefined) return null;
  const { id, method, params } = msg;
  if (method === 'initialize') {
    clientName = params && params.clientInfo && params.clientInfo.name;
    const requested = params && params.protocolVersion;
    return ok(id, {
      protocolVersion: PROTOCOL_VERSIONS.includes(requested) ? requested : DEFAULT_PROTOCOL,
      capabilities: { tools: { listChanged: false }, resources: { listChanged: true, subscribe: false } },
      serverInfo: { name: 'brainstormform', version: VERSION },
      instructions:
        'ask_questions opens a live browser form. Answers are saved as the user types: poll read_answers, append follow-ups with add_questions, and call wait_for_answers to block until the user presses Finish. If wait_for_answers returns status "open", call it again; do not end your turn while the form is open. After Finish the answers stay readable with read_answers for 24 h.',
    });
  }
  if (method === 'tools/list') {
    return ok(id, {
      tools: [
        {
          name: 'ask_questions',
          description:
            'Open a live, paginated local web form with any number of grouped, optionally conditional questions (choice/image/text/number/scale/boolean/file). Returns { sessionId, url }. Answers save as the user types; use read_answers and add_questions for follow-ups while they answer. Every question also takes a free-text note (returned in "notes") — tell the user they can annotate any answer. Give a "recommended" answer with a one-sentence "recommendedWhy" on nearly every choice/boolean/scale question; ids the user answered with "You decide" come back in "delegated" — choose for them and say what you chose. Prefer over a built-in question tool when there are more than ~6 questions, when sections/files/follow-ups are needed, or when the user asked for a brainstorm. See the brainstormform://guide resource for the full format.',
          inputSchema: ASK_SCHEMA,
        },
        {
          name: 'read_answers',
          description:
            'Read the answers so far in a live session (non-blocking), plus status and per-question notes. "answers" is always the full current set. Pass format:"json" for a compact id→value map, format:"md" for Markdown, or since:<progressRevision> to have "changed" list only the ids updated since then.',
          inputSchema: READ_SCHEMA,
        },
        {
          name: 'add_questions',
          description: 'Append new questions or categories to a running session. Existing questions cannot be changed. Rejected once the user has finished.',
          inputSchema: ADD_SCHEMA,
        },
        {
          name: 'wait_for_answers',
          description: 'Block until the user presses Finish, then return the final answers and close the session. If it returns status "open", call it again with the same sessionId — never end your turn while the form is open. Accepts format:"json"|"md".',
          inputSchema: WAIT_SCHEMA,
        },
        {
          name: 'speech_settings',
          description: 'Check the local speech chain or manage a single installation offer. Claim before asking. Accept only after explicit user consent, decline on refusal, or release an abandoned offer.',
          inputSchema: {
            type: 'object',
            properties: { action: { enum: speechActions }, offerId: { type: 'string' } },
            required: ['action'],
          },
        },
        {
          name: 'get_profile',
          description: 'Read the global user profile (identity, experience level and wording preferences) so questions can be tailored. Returns { configured:false } when the user has no profile yet; then ask with preset:"profile", saveAsProfile:true. For follow-up forms in the same session you already have it — do not fetch again.',
          inputSchema: { type: 'object', properties: {} },
        },
      ],
    });
  }
  if (method === 'resources/list') {
    return ok(id, {
      resources: [
        { uri: GUIDE_URI, name: 'Brainstormform question format', mimeType: 'text/markdown' },
        { uri: PROFILE_URI, name: 'User profile', mimeType: 'application/json' },
        ...[...watchers.keys()].map((sessionId) => ({
          uri: resourceUri(sessionId),
          name: 'Brainstormform session ' + sessionId,
          mimeType: 'application/json',
        })),
      ],
    });
  }
  if (method === 'resources/read') {
    const uri = params && params.uri;
    if (uri === GUIDE_URI) {
      return ok(id, { contents: [{ uri, mimeType: 'text/markdown', text: guideText() }] });
    }
    if (uri === PROFILE_URI) {
      return ok(id, { contents: [{ uri, mimeType: 'application/json', text: JSON.stringify(await readProfile()) }] });
    }
    const sessionId = String(uri || '').replace('brainstormform://session/', '');
    const read = await callRead({ sessionId });
    return ok(id, {
      contents: [{ uri, mimeType: 'application/json', text: read.content[0].text }],
    });
  }
  if (method === 'tools/call') {
    const name = params && params.name;
    const args = (params && params.arguments) || {};
    try {
      if (name === 'ask_questions') return ok(id, await callAsk(args, ctx));
      if (name === 'read_answers') return ok(id, await callRead(args));
      if (name === 'add_questions') return ok(id, await callAdd(args));
      if (name === 'wait_for_answers' || name === 'get_answers') return ok(id, await callWait(args, ctx));
      if (name === 'speech_settings') {
        if (!speechActions.includes(args.action)) return ok(id, textResult('invalid_speech_action', true));
        return ok(id, textResult(await speechSettings(args.action, args.offerId, { signal: ctx.signal })));
      }
      if (name === 'get_profile') return ok(id, await callGetProfile());
      return ok(id, textResult('Unknown tool "' + name + '"', true));
    } catch (err) {
      return ok(id, textResult('Error: ' + (err && err.message ? err.message : String(err)), true));
    }
  }
  if (method === 'ping') return ok(id, {});
  return error(id, -32601, 'Method not found: ' + method);
}

export function runMcp({ maxWait } = {}) {
  maxWaitSeconds = Number.isFinite(maxWait) && maxWait > 0 ? maxWait : undefined;
  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  // Every request runs on its own: a blocking wait_for_answers must never hold up
  // a read_answers, a ping or a retried wait (a client that gave up on the first
  // wait would otherwise queue every later call behind it).
  const inflight = new Map();
  const pending = new Set();

  async function respond(m) {
    const hasId = m && typeof m === 'object' && m.id !== undefined && m.id !== null;
    const controller = new AbortController();
    if (hasId) inflight.set(m.id, controller);
    const token = m && m.params && m.params._meta && m.params._meta.progressToken;
    const ctx = {
      signal: controller.signal,
      progress:
        token !== undefined && token !== null
          ? (progress, message) =>
              send({ jsonrpc: '2.0', method: 'notifications/progress', params: { progressToken: token, progress, message } })
          : undefined,
    };
    try {
      const response = await handle(m, ctx).catch((err) =>
        error(hasId ? m.id : null, -32603, 'Internal error: ' + (err && err.message ? err.message : String(err))),
      );
      // A cancelled request gets no response (MCP cancellation rules).
      return controller.signal.aborted ? null : response;
    } finally {
      if (hasId && inflight.get(m.id) === controller) inflight.delete(m.id);
    }
  }

  rl.on('line', (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    let msg;
    try {
      msg = JSON.parse(trimmed);
    } catch {
      send(error(null, -32700, 'Parse error'));
      return;
    }
    const messages = Array.isArray(msg) ? msg : [msg];
    const work = [];
    for (const m of messages) {
      if (m && m.method === 'notifications/cancelled') {
        const controller = inflight.get(m.params && m.params.requestId);
        if (controller) controller.abort();
      } else {
        work.push(m);
      }
    }
    if (!work.length) return;
    const run = Promise.all(work.map(respond)).then((responses) => {
      const out = responses.filter(Boolean);
      if (out.length === 1) send(out[0]);
      else if (out.length > 1) send(out);
    });
    pending.add(run);
    run.finally(() => pending.delete(run));
  });

  return new Promise((resolve) => {
    rl.on('close', () => {
      for (const watcher of watchers.values()) watcher.close();
      // Nobody can read a response once stdin is closed: stop the waits.
      for (const controller of inflight.values()) controller.abort();
      Promise.allSettled([...pending]).finally(resolve);
    });
  });
}
