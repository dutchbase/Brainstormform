import { test } from 'node:test';
import assert from 'node:assert/strict';
import { STRINGS, resolveLocale, t } from '../src/i18n.mjs';

test('en and nl have the same keys', () => {
  assert.deepEqual(Object.keys(STRINGS.nl).sort(), Object.keys(STRINGS.en).sort());
});

test('resolveLocale maps free-text profile languages', () => {
  assert.equal(resolveLocale(undefined, 'Nederlands'), 'nl');
  assert.equal(resolveLocale('nl-BE'), 'nl');
  assert.equal(resolveLocale('Dutch (plain)'), 'nl');
  assert.equal(resolveLocale('English'), 'en');
  assert.equal(resolveLocale('en-GB'), 'en');
  assert.equal(resolveLocale('Klingon'), null);
  assert.equal(resolveLocale('Klingon', 'nl'), 'nl');
  assert.equal(resolveLocale(), null);
});

test('t falls back to English and fills vars', () => {
  assert.equal(t('nl', 'progress.count', { n: 3, total: 9 }), 'Vraag 3 van 9');
  assert.equal(t('xx', 'nav.next'), STRINGS.en['nav.next']);
  assert.equal(t('en', 'no.such.key'), 'no.such.key');
});

test('every string keeps the same placeholders in both languages', () => {
  for (const key of Object.keys(STRINGS.en)) {
    const vars = (s) => (s.match(/\{\w+\}/g) || []).sort().join(',');
    assert.equal(vars(STRINGS.nl[key]), vars(STRINGS.en[key]), key);
  }
});

test('settings.locale is kept and button labels default to the form language', async () => {
  const { normalizeSpec, SpecError } = await import('../src/schema.mjs');
  const spec = normalizeSpec({ settings: { locale: 'nl' }, questions: [{ id: 'a', type: 'text', label: 'A' }] });
  assert.equal(spec.settings.locale, 'nl');
  assert.equal(spec.settings.submitLabel, undefined);
  assert.equal(spec.settings.finishLabel, undefined);
  assert.equal(normalizeSpec({ settings: { submitLabel: 'Next' }, questions: [{ id: 'a', type: 'text', label: 'A' }] }).settings.submitLabel, 'Next');
  assert.throws(() => normalizeSpec({ settings: { locale: 42 }, questions: [{ id: 'a', type: 'text', label: 'A' }] }), SpecError);
});

test('the server tells the form its locale from the spec or the profile', async () => {
  const os = await import('node:os');
  const path = await import('node:path');
  const fsp = await import('node:fs/promises');
  const { normalizeSpec } = await import('../src/schema.mjs');
  const { startServer } = await import('../src/server.mjs');
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'bf-locale-'));
  const token = 'locl'.repeat(8);
  const spec = normalizeSpec({ settings: { locale: 'Nederlands' }, questions: [{ id: 'a', type: 'text', label: 'A' }] });
  const srv = await startServer({ sessionDir: dir, spec, token });
  try {
    const base = `http://127.0.0.1:${srv.port}/s/${token}`;
    assert.equal((await (await fetch(`${base}/api/questions`)).json()).locale, 'nl');
    const mod = await fetch(`${base}/app/i18n.mjs`);
    assert.equal(mod.status, 200);
    assert.match(await mod.text(), /export function resolveLocale/);
  } finally {
    await srv.close();
    await fsp.rm(dir, { recursive: true, force: true });
  }
});

test('meta strings describe count and time in both languages', () => {
  assert.equal(t('en', 'meta.count.other', { n: 12 }), '12 questions');
  assert.equal(t('nl', 'meta.count.one', { n: 1 }), '1 vraag');
  assert.equal(t('en', 'meta.time', { m: 4 }), 'about 4 min');
  assert.equal(t('nl', 'meta.timeShort'), 'minder dan 1 min');
});
