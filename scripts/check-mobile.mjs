// Run with Node 22+ against Chromium's local DevTools endpoint.
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { normalizeSpec } from '../src/schema.mjs';
import { startServer } from '../src/server.mjs';

const devtools = process.argv[2];
if (!devtools) throw new Error('Pass the Chromium DevTools endpoint.');
const spec = normalizeSpec({
  title: 'Mobiel formulier',
  settings: { autoAdvance: true, pageSize: 2, locale: 'nl' },
  categories: [
    { title: 'Invoer', questions: [
      { id: 'choice', type: 'boolean', label: 'Extra toelichting nodig?', required: true },
      { id: 'required', type: 'text', label: 'Verplichte toelichting', required: true, showIf: { question: 'choice', equals: true } },
      { id: 'note', type: 'textarea', label: 'Een lange Nederlandse vraag over het gebruik van dit formulier', intro: 'Korte inleiding.', explanation: 'Aanvullende uitleg. '.repeat(60) },
    ] },
    { title: 'Bijlagen', questions: [
      { id: 'upload', type: 'file', label: 'Een bestand' },
      { id: 'preview', type: 'text', label: 'Voorbeeld', preview: { code: '<p>Een lang voorbeeld</p>'.repeat(100), language: 'html', alwaysOpen: true } },
      { id: 'matrix', type: 'matrix', label: 'Matrix', rows: [{ value: 'r', label: 'Rij' }], columns: [{ value: 'c', label: 'Kolom' }, { value: 'd', label: 'Tweede kolom' }] },
    ] },
  ],
});
const dir = await mkdtemp(join(tmpdir(), 'bf-mobile-check-'));
let server;
let socket;
try {
  server = await startServer({ sessionDir: dir, spec, locale: 'nl', token: 'mobile-regression-test-token' });
  const targets = await (await fetch(devtools + '/json/list')).json();
  socket = new WebSocket(targets.find((target) => target.type === 'page').webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve, { once: true });
    socket.addEventListener('error', reject, { once: true });
  });

  let nextId = 0;
  const pending = new Map();
  socket.addEventListener('message', ({ data }) => {
    const { id, result, error } = JSON.parse(data);
    if (!pending.has(id)) return;
    const { resolve, reject } = pending.get(id);
    pending.delete(id);
    if (error) reject(new Error(error.message));
    else resolve(result);
  });

  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++nextId;
    pending.set(id, { resolve, reject });
    socket.send(JSON.stringify({ id, method, params }));
  });
  const evaluate = async (expression) => {
    const { result, exceptionDetails } = await send('Runtime.evaluate', { expression, returnByValue: true });
    if (exceptionDetails) throw new Error(result.description || exceptionDetails.text);
    return result.value;
  };
  const wait = async (expression) => {
    for (let i = 0; i < 80; i++) {
      if (await evaluate(expression)) return;
      await delay(50);
    }
    assert.fail('Timed out waiting for ' + expression);
  };
  const step = (id) => wait(`document.querySelectorAll('.q').length === 1 && document.querySelector('.q').dataset.qid === ${JSON.stringify(id)}`);
  const click = (selector) => evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
  const viewport = (width) => send('Emulation.setDeviceMetricsOverride', { width, height: 750, deviceScaleFactor: 1, mobile: width <= 640 });

  await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  await viewport(390);
  await send('Page.navigate', { url: server.url });
  await step('choice');
  await click('#next');
  assert.equal(await evaluate("document.activeElement.dataset.qid"), 'choice');
  assert.equal(await evaluate("document.querySelector('.err').hidden"), false);
  await click('[data-seg][data-value=true]');
  await delay(500);
  await step('choice');
  await click('#next');
  await step('required');
  await click('#next');
  assert.equal(await evaluate("document.activeElement.dataset.field"), 'required');
  await click('#prev');
  await click('[data-seg][data-value=false]');
  await click('#next');
  await step('note');
  assert.equal(await evaluate("document.activeElement.className"), 'qlabel');
  assert.equal(await evaluate("document.querySelector('details').open"), false);
  await click('summary');
  await click('[data-note]');
  assert.equal(await evaluate("document.activeElement.dataset.noteField"), 'note');
  await evaluate("document.activeElement.value = 'Mijn notitie'; document.activeElement.dispatchEvent(new Event('input', { bubbles: true }))");
  await click('#next');
  await step('upload');
  await viewport(1100);
  await wait("document.querySelectorAll('.q').length === 2");
  await viewport(320);
  await step('upload');
  assert.equal(await evaluate("document.documentElement.scrollWidth <= 320"), true);
  assert.equal(await evaluate("document.querySelector('#next').getBoundingClientRect().height >= 44"), true);
  const timeOrigin = await evaluate('performance.timeOrigin');
  await send('Page.reload');
  await wait('performance.timeOrigin !== ' + timeOrigin);
  await step('upload');
  const reloadOrigin = await evaluate('performance.timeOrigin');
  const { identifier } = await send('Page.addScriptToEvaluateOnNewDocument', { source: `(() => {
    const key = 'brainstormform:' + location.pathname.split('/').pop();
    const saved = JSON.parse(localStorage.getItem(key));
    delete saved.anchor;
    localStorage.setItem(key, JSON.stringify(saved));
  })()` });
  await send('Page.reload');
  await wait('performance.timeOrigin !== ' + reloadOrigin);
  await step('upload');
  await send('Page.removeScriptToEvaluateOnNewDocument', { identifier });

  await evaluate(`(() => {
    const input = document.querySelector('[data-file]');
    const files = new DataTransfer();
    files.items.add(new File(['Een kleine bijlage.'], 'example.txt', { type: 'text/plain' }));
    input.files = files.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  await wait("document.querySelector('.fname')?.textContent === 'example.txt'");
  await click('#next');
  await step('preview');
  assert.equal(await evaluate("document.querySelectorAll('.pv-inline').length"), 0);
  await click('[data-preview]');
  await wait("!document.querySelector('#previewPanel').hidden");
  await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await wait("document.querySelector('#previewPanel').hidden");
  const added = await fetch(server.url + '/api/append', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify([{ id: 'added', type: 'text', label: 'Live vraag' }]),
  });
  assert.equal(added.status, 200);
  await wait("document.querySelector('#pager').textContent.includes('6')");
  await step('preview');
  await click('#next');
  await step('matrix');
  await click('[data-matrix]');
  await click('#next');
  await step('added');
  await click('#next');
  await wait("document.querySelector('.review') !== null");
  assert.equal(await evaluate("document.querySelector('[data-edit-question=required]') === null"), true);
  assert.equal(await evaluate("document.querySelector('.review').textContent.includes('Mijn notitie')"), true);
  await click('[data-edit-question=preview]');
  await step('preview');
  console.log('Mobile navigation passed at 390px, 320px and desktop.');
} finally {
  socket?.close();
  await server?.close();
  await rm(dir, { recursive: true, force: true });
}
