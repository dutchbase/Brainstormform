import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderMarkdown, renderInlineMarkdown, evaluateShowIf, escapeHtml, allQuestions, compactAnswers, summaryMarkdown, formatAnswers, progressRecord, highlightCode, isRenderableLanguage, estimateSeconds, SECONDS_PER_TYPE } from '../src/render.mjs';

test('escapeHtml neutralises tags', () => {
  assert.equal(escapeHtml('<b>x</b>'), '&lt;b&gt;x&lt;/b&gt;');
});

test('renderInlineMarkdown supports bold, code and safe links', () => {
  const html = renderInlineMarkdown('**bold** `code` [site](https://example.com)');
  assert.match(html, /<strong>bold<\/strong>/);
  assert.match(html, /<code>code<\/code>/);
  assert.match(html, /<a href="https:\/\/example\.com" target="_blank" rel="noopener noreferrer">site<\/a>/);
});

test('renderMarkdown refuses javascript: urls and raw html', () => {
  const html = renderMarkdown('[x](javascript:alert(1)) <img src=x onerror=alert(1)>');
  assert.doesNotMatch(html, /javascript:/i);
  assert.doesNotMatch(html, /<img/i);
  assert.match(html, /&lt;img/);
});

test('renderMarkdown renders headings and lists', () => {
  const html = renderMarkdown('# Title\n\n- one\n- two');
  assert.match(html, /<h2>Title<\/h2>/);
  assert.match(html, /<ul><li>one<\/li><li>two<\/li><\/ul>/);
});

test('renderInlineMarkdown renders images as links that open in a new tab', () => {
  const html = renderInlineMarkdown('![diagram](https://example.com/d.png)');
  assert.match(html, /<a class="md-img" href="https:\/\/example\.com\/d\.png" target="_blank" rel="noopener noreferrer">/);
  assert.match(html, /<img src="https:\/\/example\.com\/d\.png" alt="diagram" loading="lazy"/);
});

test('renderInlineMarkdown allows rooted asset images and data images', () => {
  assert.match(renderInlineMarkdown('![](/s/t/api/asset/0)'), /<img src="\/s\/t\/api\/asset\/0"/);
  assert.match(renderInlineMarkdown('![x](data:image/png;base64,AAAA)'), /<img src="data:image\/png;base64,AAAA"/);
});

test('renderInlineMarkdown refuses unsafe image sources, keeping the alt text', () => {
  assert.doesNotMatch(renderInlineMarkdown('![x](javascript:alert(1))'), /<img/);
  assert.doesNotMatch(renderInlineMarkdown('![x](//evil.example/x.png)'), /<img/);
  assert.doesNotMatch(renderInlineMarkdown('![x](relative.png)'), /<img/);
  assert.match(renderInlineMarkdown('![a broken ref](javascript:alert(1))'), /a broken ref/);
});

test('an image is not double-parsed as a link', () => {
  const html = renderInlineMarkdown('![x](https://example.com/x.png)');
  assert.equal((html.match(/<a /g) || []).length, 1);
});

test('renderMarkdown keeps an image inline in its paragraph', () => {
  const html = renderMarkdown('Before\n\n![x](https://example.com/x.png)\n\nAfter');
  assert.match(html, /<p><a class="md-img"[^>]*><img/);
});

test('isRenderableLanguage allows only html, svg and markdown', () => {
  assert.equal(isRenderableLanguage('html'), true);
  assert.equal(isRenderableLanguage('SVG'), true);
  assert.equal(isRenderableLanguage('markdown'), true);
  assert.equal(isRenderableLanguage('tsx'), false);
  assert.equal(isRenderableLanguage(undefined), false);
});

test('highlightCode escapes markup and marks tokens', () => {
  const html = highlightCode('<script>alert(1)</script>', 'html');
  assert.doesNotMatch(html, /<script>/);
  assert.match(html, /&lt;script/);
  assert.match(html, /class="hl-tag"/);

  const js = highlightCode('const x = "hi"; // note\nreturn 1;', 'js');
  assert.match(js, /class="hl-key">const/);
  assert.match(js, /class="hl-str">&quot;hi&quot;/);
  assert.match(js, /class="hl-com">\/\/ note/);
  assert.match(js, /class="hl-num">1/);
});

test('highlightCode leaves markdown and text escaped and unhighlighted', () => {
  assert.equal(highlightCode('# hi <b>', 'markdown'), '# hi &lt;b&gt;');
});

test('evaluateShowIf covers the operators', () => {
  const answers = { a: 'web', b: ['ios', 'web'], c: true, d: '' };
  assert.equal(evaluateShowIf({ question: 'a', op: 'equals', value: 'web' }, answers), true);
  assert.equal(evaluateShowIf({ question: 'a', op: 'not_equals', value: 'web' }, answers), false);
  assert.equal(evaluateShowIf({ question: 'b', op: 'contains', value: 'ios' }, answers), true);
  assert.equal(evaluateShowIf({ question: 'b', op: 'in', value: ['android'] }, answers), false);
  assert.equal(evaluateShowIf({ question: 'd', op: 'answered', value: false }, answers), true);
  assert.equal(evaluateShowIf(undefined, answers), true);
});

const SPEC = {
  title: 'T',
  categories: [
    {
      title: 'Scope',
      questions: [
        { id: 'a', type: 'text', label: 'Goal' },
        { id: 'b', type: 'multi', label: 'Platforms' },
      ],
    },
  ],
};

test('allQuestions flattens categories', () => {
  assert.deepEqual(allQuestions(SPEC).map((q) => q.id), ['a', 'b']);
});

test('compactAnswers drops type wrappers, empties and always-empty arrays', () => {
  const out = compactAnswers({
    answers: { a: { type: 'text', value: 'ship v1' }, b: { type: 'multi', value: [] }, c: { type: 'text', value: '' } },
    other: { b: 'desktop' },
    notes: { a: 'soon' },
  });
  assert.deepEqual(out, { answers: { a: 'ship v1', b: 'desktop' }, notes: { a: 'soon' } });
});

test('compactAnswers passes through raw progress values', () => {
  assert.deepEqual(compactAnswers({ answers: { a: 'draft', b: ['x'] }, other: {}, notes: {} }), {
    answers: { a: 'draft', b: ['x'] },
  });
});

test('summaryMarkdown renders categories, values and notes', () => {
  const md = summaryMarkdown(SPEC, {
    answers: { a: { type: 'text', value: 'ship v1' }, b: { type: 'multi', value: ['web', 'ios'] } },
    notes: { a: 'but small' },
  });
  assert.match(md, /## Scope/);
  assert.match(md, /\*\*Goal\*\*\nship v1/);
  assert.match(md, /_Note: but small_/);
  assert.match(md, /- web/);
});

test('formatAnswers selects the shape', () => {
  const rec = { answers: { a: 1 }, other: {}, notes: {} };
  assert.equal(formatAnswers(SPEC, rec, 'full'), rec);
  assert.deepEqual(formatAnswers(SPEC, rec, 'json'), { answers: { a: 1 } });
  assert.match(formatAnswers(SPEC, rec, 'md'), /# T/);
});

test('progressRecord always returns the full answers, since only narrows changed', () => {
  const progress = { revision: 3, changed: ['b'], answers: { a: 'one', b: 'two' }, other: {}, notes: {}, skipped: [] };
  const base = { sessionId: 'bf-x', status: 'open', revision: 1, url: 'http://x', progress, final: null };

  const upToDate = progressRecord({ ...base, since: 3 });
  assert.deepEqual(upToDate.answers, { a: 'one', b: 'two' });
  assert.deepEqual(upToDate.changed, []);

  const behind = progressRecord({ ...base, since: 2 });
  assert.deepEqual(behind.answers, { a: 'one', b: 'two' });
  assert.deepEqual(behind.changed, ['b']);

  const full = progressRecord({ ...base, since: null });
  assert.deepEqual(full.answers, { a: 'one', b: 'two' });
  assert.deepEqual(full.changed, ['b']);
});

test('highlightCode colours a multi-line block comment as one comment', () => {
  const html = highlightCode('/* a\n b */ const x = 1', 'js');
  assert.match(html, /<span class="hl-com">\/\* a\n b \*\/<\/span>/);
});

test('highlightCode keeps a template literal with ${} as one string', () => {
  assert.match(highlightCode('const s = `a ${b} c`', 'js'), /<span class="hl-str">`a \$\{b\} c`<\/span>/);
});

test('highlightCode colours JSX tags in tsx and keeps a < b as text', () => {
  const html = highlightCode('return <Button kind="x" />', 'tsx');
  assert.match(html, /<span class="hl-tag">&lt;Button<\/span>/);
  assert.match(html, /<span class="hl-tag">\/&gt;<\/span>/);
  assert.doesNotMatch(highlightCode('if (a < b) {}', 'tsx'), /hl-tag/);
});

test('estimateSeconds sums per type and counts matrix rows', () => {
  assert.equal(estimateSeconds([{ type: 'single' }, { type: 'textarea' }, { type: 'matrix', rows: ['a', 'b'] }]), 8 + 60 + 20);
  assert.equal(estimateSeconds([{ type: 'text', preview: { code: 'x' } }]), 35);
  assert.equal(estimateSeconds([]), 0);
  assert.equal(SECONDS_PER_TYPE.boolean, 5);
});

test('renderMarkdown renders the design review table with inline formatting', () => {
  const html = renderMarkdown([
    'Section | Design text (Dutch) | Proposal | Reason',
    '--- | :--- | :---: | ---:',
    'Hero | Welkom | **Rewrite** | Clearer [example](https://example.com)',
    '| Footer | Contact |',
    'CTA | Meer | Keep | Clear | Ignore',
    'One cell',
    '# Next | section',
  ].join('\n'));
  assert.match(html, /<thead><tr><th scope="col">Section<\/th>/);
  assert.match(html, /<th scope="col" class="md-center">Proposal<\/th>/);
  assert.match(html, /<td class="md-center"><strong>Rewrite<\/strong><\/td>/);
  assert.match(html, /<td class="md-right">Clearer <a href="https:\/\/example.com"/);
  assert.match(html, /<td>Footer<\/td><td class="md-left">Contact<\/td><td class="md-center"><\/td>/);
  assert.match(html, /<td>One cell<\/td><td class="md-left"><\/td>/);
  assert.doesNotMatch(html, /Ignore/);
  assert.match(html, /<\/table><\/div><h2>Next \| section<\/h2>/);
});

test('renderMarkdown handles escaped pipes and raw HTML in cells', () => {
  const html = renderMarkdown([
    '| A\\|B | C |',
    '| --- | --- |',
    '| `x\\|y` | <script>alert(1)</script> |',
  ].join('\n'));
  assert.match(html, /<th scope="col">A\|B<\/th>/);
  assert.match(html, /<td><code>x\|y<\/code><\/td><td>&lt;script&gt;alert\(1\)&lt;\/script&gt;<\/td>/);
});

test('renderMarkdown leaves malformed separators and fenced tables literal', () => {
  for (const separator of ['---', '--- | nope', '--- | --- | ---']) {
    assert.doesNotMatch(renderMarkdown('A | B\n' + separator), /<table>/);
  }
  const html = renderMarkdown('```markdown\nA | B\n--- | ---\n**bold** | <b>HTML</b>\n```\n\nAfter');
  assert.equal(html, '<pre><code>A | B\n--- | ---\n**bold** | &lt;b&gt;HTML&lt;/b&gt;</code></pre><p>After</p>');
});
