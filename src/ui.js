const base = document.documentElement.dataset.bfBase;
const { renderMarkdown, renderInlineMarkdown, isVisible, escapeHtml, allQuestions, highlightCode, estimateSeconds, seedAnswers, hasRecommendedOption, scaleButtons, mobileQuestion } = await import(base + '/app/render.mjs');
const { t: translate, resolveLocale } = await import(base + '/app/i18n.mjs');
// Form text in the user's language; the server resolves it from the spec or profile.
let locale = resolveLocale(navigator.language) || 'en';
const tr = (key, vars) => translate(locale, key, vars);
const trh = (key, vars) => escapeHtml(tr(key, vars));
const noStream = new URLSearchParams(location.search).has('nostream');
const token = base.split('/').pop();
const STORE = 'brainstormform:' + token;
const THEME_KEY = 'brainstormform:theme';
const $ = (sel, root = document) => root.querySelector(sel);
const mainEl = $('#main');
const { setupSpeech } = await import(base + '/app/speech-ui.js');
const speech = setupSpeech({ base, root: mainEl, tr });
const mobile = matchMedia('(max-width: 640px)');
const motion = () => matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth';

const state = {
  spec: null, revision: 0, status: 'open', pages: [], page: 0, anchor: null, dir: 'fwd',
  byId: {}, previews: {}, answers: {}, other: {}, skipped: {}, delegated: {}, notes: {},
  submitted: false, review: false, startedAt: Date.now(), advanceTimer: null,
};

const PREVIEW_TAB_KEY = 'brainstormform:pvtab';
const ICON_MOON = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z"/></svg>';
const ICON_SUN = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg>';
let currentPreview = null;

const cssEscape = (v) => (window.CSS && CSS.escape ? CSS.escape(v) : String(v).replace(/["\\]/g, '\\$&'));
const qEl = (id) => mainEl.querySelector('[data-qid="' + cssEscape(id) + '"]');
const isEmpty = (v) => v === undefined || v === null || v === '' || (Array.isArray(v) && v.length === 0);
const isVisibleQ = (q) => isVisible(q, state.answers);

function fmtSize(n) {
  if (n < 1024) return n + ' B';
  if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
  return (n / 1024 / 1024).toFixed(1) + ' MB';
}

function buildPages(spec) {
  const size = Math.max(1, (spec.settings && spec.settings.pageSize) || 5);
  const pages = [];
  for (const cat of spec.categories) {
    for (let i = 0; i < cat.questions.length; i += size) {
      pages.push({ cat, questions: cat.questions.slice(i, i + size), first: i === 0 });
    }
  }
  return pages;
}

function visibleOnPage(i) {
  return state.pages[i]?.questions.filter(isVisibleQ) || [];
}

function visibleKey() {
  return shownQuestions().map((q) => q.id).join('|');
}

const visibleQuestions = () => allQuestions(state.spec).filter(isVisibleQ);
const shownQuestions = () => mobile.matches ? visibleQuestions() : visibleOnPage(state.page);

function syncMobileQuestion() {
  const q = mobileQuestion(allQuestions(state.spec), visibleQuestions(), state.anchor, visibleOnPage(state.page)[0]);
  if (q) {
    state.anchor = q.id;
    state.page = state.pages.findIndex((page) => page.questions.includes(q));
  }
  localSave();
  return q;
}

function focusMobileHeading() {
  const heading = $('.qlabel, .review h2', mainEl);
  if (!heading) return;
  heading.focus({ preventScroll: true });
  heading.scrollIntoView({ block: 'start', behavior: motion() });
}

function clampPage() {
  if (!state.pages.length) return;
  if (visibleOnPage(state.page).length) return;
  for (let i = state.page; i < state.pages.length; i++) if (visibleOnPage(i).length) { state.page = i; return; }
  for (let i = state.page; i >= 0; i--) if (visibleOnPage(i).length) { state.page = i; return; }
}

function pageExists(i) {
  return i >= 0 && i < state.pages.length && visibleOnPage(i).length > 0;
}
function nextPage() {
  for (let i = state.page + 1; i < state.pages.length; i++) if (visibleOnPage(i).length) return i;
  return -1;
}
function prevPage() {
  for (let i = state.page - 1; i >= 0; i--) if (visibleOnPage(i).length) return i;
  return -1;
}

function previewSrc(preview) {
  if (!preview.url) return '';
  const dark = preview.theme && document.documentElement.dataset.theme === 'dark';
  return preview.url + (dark ? (preview.url.includes('?') ? '&' : '?') + 'theme=dark' : '');
}
function previewButton(preview, key, cls) {
  if (!preview) return '';
  return '<button type="button" class="pv-open' + (cls ? ' ' + cls : '') + '" data-preview="' + escapeHtml(key) + '">' + trh('pv.view') + '</button>';
}
function previewInline(preview, key) {
  if (!preview) return '';
  if (mobile.matches) return previewButton(preview, key);
  if (preview.render && preview.url) {
    return '<div class="pv-inline" data-pv-holder><iframe class="pv-scaled" data-device="auto" sandbox="allow-scripts" src="' + escapeHtml(previewSrc(preview)) +
      '" title="' + escapeHtml(preview.title || tr('pv.example')) + '" loading="lazy"></iframe></div>' + previewButton(preview, key, 'pv-under');
  }
  if (preview.code) {
    const long = preview.code.split('\n').length > INLINE_CODE_LINES;
    return '<div class="pv-inline-code' + (long ? ' long' : '') + '"><pre class="pv-code wrap"><code>' +
      highlightCode(preview.code, preview.language) + '</code></pre>' +
      (long ? '<button type="button" class="pv-more">' + trh('pv.showAll') + '</button>' : '') + '</div>';
  }
  return previewButton(preview, key, '');
}

// Previews render at a real device width and are scaled down to fit, so a
// desktop design shows its desktop layout even in a narrow column.
const DEVICE_WIDTH = { desktop: 1280, tablet: 768, mobile: 390 };
const INLINE_MAX_HEIGHT = 720;
const INLINE_CODE_LINES = 18;
const frames = new WeakMap();

function fitFrame(holder, iframe, deviceWidth, contentHeight, mode) {
  const avail = holder.clientWidth;
  if (!avail) return;
  const scale = Math.min(1, avail / deviceWidth);
  iframe.style.width = deviceWidth + 'px';
  iframe.style.transform = scale < 1 ? 'scale(' + scale + ')' : '';
  iframe.style.left = scale < 1 ? '0px' : Math.max(0, (avail - deviceWidth) / 2) + 'px';
  if (mode === 'fill') {
    iframe.style.height = holder.clientHeight / scale + 'px';
    return;
  }
  if (mode === 'crop') {
    // Thumbnails: the full page height, cropped by the holder (no inner scrollbar).
    iframe.style.height = Math.max(holder.clientHeight / scale, contentHeight || 0) + 'px';
    return;
  }
  const height = Math.min(contentHeight || 600, INLINE_MAX_HEIGHT / scale);
  iframe.style.height = height + 'px';
  holder.style.height = Math.ceil(height * scale) + 'px';
}

function trackFrame(iframe, holder, device, mode) {
  const info = frames.get(iframe) || { height: null };
  Object.assign(info, { holder, device, mode });
  frames.set(iframe, info);
  refit(iframe);
  if (!info.observed && window.ResizeObserver) {
    info.observed = true;
    new ResizeObserver(() => refit(iframe)).observe(holder);
  }
}

// 'auto' (inline previews): the mobile layout in a narrow column, else desktop.
// 'viewport' (design thumbnails): the layout the user's own screen would get.
function deviceWidth(device, holder) {
  if (device === 'auto') return holder.clientWidth < 700 ? DEVICE_WIDTH.mobile : DEVICE_WIDTH.desktop;
  if (device === 'viewport') return window.innerWidth < 900 ? DEVICE_WIDTH.mobile : DEVICE_WIDTH.desktop;
  return DEVICE_WIDTH[device] || DEVICE_WIDTH.desktop;
}

function refit(iframe) {
  const info = frames.get(iframe);
  if (info && info.holder) fitFrame(info.holder, iframe, deviceWidth(info.device, info.holder), info.height, info.mode);
}

function trackInlineFrames(root) {
  for (const f of root.querySelectorAll('iframe.pv-scaled')) trackFrame(f, f.parentElement, f.dataset.device || 'auto', f.dataset.mode || 'auto');
}

// Preview documents post their content height (see src/preview.mjs).
window.addEventListener('message', (e) => {
  const data = e.data;
  if (!data || data.type !== 'bf-preview-size' || !Number.isFinite(data.height)) return;
  for (const f of document.querySelectorAll('iframe.pv-scaled, #pvFrame')) {
    if (f.contentWindow !== e.source) continue;
    const info = frames.get(f) || {};
    info.height = Math.min(4000, Math.max(120, data.height));
    frames.set(f, info);
    refit(f);
  }
});

// The label the user saw for an option value (the review shows labels, not ids).
function optionLabel(q, value) {
  const o = Array.isArray(q.options) ? q.options.find((x) => x.value === value) : null;
  return o ? o.label : String(value);
}
function recBadge(q, value) {
  const recommended = Array.isArray(q.recommended) ? q.recommended.includes(value) : q.recommended === value;
  if (!recommended) return '';
  const why = q.recommendedWhy ? ' title="' + escapeHtml(q.recommendedWhy) + '"' : '';
  return '<span class="rec-badge"' + why + '>' + trh('rec.badge') + '</span>';
}
function suggestionHtml(q, value) {
  if (q.recommended === undefined || hasRecommendedOption(q, state.spec.settings)) return '';
  return '<div class="suggestion"><span class="rec-badge">' + trh('rec.badge') + '</span>' +
    '<span class="suggestion-value">' + escapeHtml(q.recommended) + '</span>' +
    (value === q.recommended ? '' : '<button type="button" class="use-rec" data-use-rec="' + escapeHtml(q.id) + '">' + trh('rec.use') + '</button>') +
    (q.recommendedWhy ? '<span class="suggestion-why">' + renderInlineMarkdown(q.recommendedWhy) + '</span>' : '') + '</div>';
}

// A design option shows its picture, or a live thumbnail of its preview.
function visualMedia(o) {
  if (o.image) return '<img src="' + escapeHtml(o.image) + '" alt="' + escapeHtml(o.label) + '" loading="lazy" onerror="this.style.opacity=.15">';
  if (o.preview && o.preview.render && o.preview.url) {
    return '<span class="vthumb"><iframe class="pv-scaled" data-device="viewport" data-mode="crop" sandbox="allow-scripts" tabindex="-1" aria-hidden="true" loading="lazy" src="' +
      escapeHtml(previewSrc(o.preview)) + '" title="' + escapeHtml(o.label) + '"></iframe></span>';
  }
  return '';
}

function segmentHtml(q, value, answer, label) {
  const selected = answer === value;
  return '<button type="button" class="seg' + (selected ? ' sel' : '') + '" aria-pressed="' + selected +
    '" data-seg="' + escapeHtml(q.id) + '" data-value="' + value + '">' + label + recBadge(q, value) + '</button>';
}

function questionHtml(q) {
  const val = state.answers[q.id];
  let body = '';

  if (q.type === 'single' || q.type === 'multi') {
    const arr = Array.isArray(val) ? val : [];
    const type = q.type === 'single' ? 'radio' : 'checkbox';
    let opts = q.options.map((o) => {
      const checked = q.type === 'single' ? val === o.value : arr.includes(o.value);
      return '<label class="opt' + (checked ? ' sel' : '') + '">' +
        '<input type="' + type + '" name="qf_' + escapeHtml(q.id) + '" value="' + escapeHtml(o.value) + '"' + (checked ? ' checked' : '') + '>' +
        '<span class="opt-main"><span class="opt-label">' + escapeHtml(o.label) + recBadge(q, o.value) + '</span>' +
        (o.description ? '<span class="opt-desc">' + escapeHtml(o.description) + '</span>' : '') +
        previewButton(o.preview, 'o:' + q.id + ':' + o.value, 'opt-pv') +
        '</span></label>';
    }).join('');
    if (q.allowOther) {
      const on = q.type === 'single' ? val === '__other__' : arr.includes('__other__');
      opts += '<label class="opt' + (on ? ' sel' : '') + '"><input type="' + type + '" name="qf_' + escapeHtml(q.id) + '" value="__other__"' + (on ? ' checked' : '') + '>' +
        '<span class="opt-main"><span class="opt-label">' + trh('q.other') + '</span></span></label>';
      body = '<div class="opts">' + opts + '</div>' +
        '<input class="text-input other-input" type="text" data-other="' + escapeHtml(q.id) + '" placeholder="' + trh('q.otherPlaceholder') + '" value="' + escapeHtml(state.other[q.id] || '') + '"' + (on ? '' : ' hidden') + '>';
    } else {
      body = '<div class="opts">' + opts + '</div>';
    }
  } else if (q.type === 'visual') {
    const arr = Array.isArray(val) ? val : [];
    const type = q.multiple ? 'checkbox' : 'radio';
    body = '<div class="vgrid">' + q.options.map((o) => {
      const checked = q.multiple ? arr.includes(o.value) : val === o.value;
      return '<label class="vcard' + (checked ? ' sel' : '') + '">' +
        '<input type="' + type + '" name="qf_' + escapeHtml(q.id) + '" value="' + escapeHtml(o.value) + '"' + (checked ? ' checked' : '') + '>' +
        visualMedia(o) +
        '<span class="vbody"><span class="vlabel">' + escapeHtml(o.label) + recBadge(q, o.value) + '</span>' +
        (o.description ? '<span class="vdesc">' + escapeHtml(o.description) + '</span>' : '') +
        previewButton(o.preview, 'o:' + q.id + ':' + o.value, 'opt-pv') + '</span></label>';
    }).join('') + '</div>';
  } else if (q.type === 'text') {
    body = '<input class="text-input" type="text" data-field="' + escapeHtml(q.id) + '" placeholder="' + escapeHtml(q.placeholder || '') + '" value="' + escapeHtml(val == null ? '' : val) + '">';
  } else if (q.type === 'textarea') {
    const text = val == null ? '' : String(val);
    body = '<div class="ta-wrap"><textarea class="ta" rows="4" data-field="' + escapeHtml(q.id) + '" placeholder="' + escapeHtml(q.placeholder || '') + '">' + escapeHtml(text) + '</textarea><span class="count">' + text.length + '</span></div>';
  } else if (q.type === 'number') {
    body = '<input class="text-input num" type="number" data-field="' + escapeHtml(q.id) + '" min="' + q.min + '" max="' + q.max + '" step="' + q.step + '" value="' + escapeHtml(val == null ? '' : val) + '" placeholder="' + escapeHtml(q.placeholder || '') + '">';
  } else if (q.type === 'scale') {
    const labels = Array.isArray(q.scaleLabels) && q.scaleLabels.length
      ? '<div class="scale-labels"><span>' + escapeHtml(q.scaleLabels[0]) + '</span><span>' + escapeHtml(q.scaleLabels[q.scaleLabels.length - 1]) + '</span></div>' : '';
    if (state.spec.settings.scaleStyle === 'slider') {
      body = '<input type="range" class="range" data-range="' + escapeHtml(q.id) + '" min="' + q.min + '" max="' + q.max + '" step="' + q.step + '" value="' + escapeHtml(val == null ? q.min : val) + '" aria-label="' + escapeHtml(q.label) + '">' + labels;
    } else {
      body = '<div class="segs">';
      for (const value of scaleButtons(q)) body += segmentHtml(q, value, val, value);
      body += '</div>' + labels;
    }
  } else if (q.type === 'boolean') {
    body = '<div class="segs">' + segmentHtml(q, true, val, trh('q.yes')) +
      segmentHtml(q, false, val, trh('q.no')) + '</div>';
  } else if (q.type === 'matrix') {
    const chosen = state.answers[q.id] && typeof state.answers[q.id] === 'object' ? state.answers[q.id] : {};
    body = '<div class="mx"><table><thead><tr><th></th>' +
      q.columns.map((c) => '<th>' + escapeHtml(c.label) + '</th>').join('') + '</tr></thead><tbody>' +
      q.rows.map((r) => '<tr><th scope="row">' + escapeHtml(r.label) + '</th>' +
        q.columns.map((c) => '<td><label class="mx-cell"><input type="radio" name="qf_' + escapeHtml(q.id) + '_' + escapeHtml(r.value) +
          '" data-matrix="' + escapeHtml(q.id) + '" data-row="' + escapeHtml(r.value) + '" value="' + escapeHtml(c.value) + '"' +
          (chosen[r.value] === c.value ? ' checked' : '') + '></label></td>').join('') + '</tr>').join('') +
      '</tbody></table></div>';
  } else if (q.type === 'rank') {
    const order = Array.isArray(val) && val.length ? val : q.options.map((o) => o.value);
    body = '<ol class="rank">' + order.map((v, i) => {
      const o = q.options.find((x) => x.value === v) || { label: v };
      return '<li class="rank-item"><span class="rank-n">' + (i + 1) + '</span><span class="rank-l">' + escapeHtml(o.label) + '</span>' +
        '<button type="button" class="rm" data-rank="' + escapeHtml(q.id) + '" data-move="up" data-i="' + i + '" aria-label="' + trh('q.moveUp') + '">↑</button>' +
        '<button type="button" class="rm" data-rank="' + escapeHtml(q.id) + '" data-move="down" data-i="' + i + '" aria-label="' + trh('q.moveDown') + '">↓</button></li>';
    }).join('') + '</ol>';
  } else if (q.type === 'file') {
    const files = Array.isArray(val) ? val : [];
    const chips = files.map((f, i) => {
      const preview = state.previews[f.path];
      const thumb = preview ? '<img src="' + preview + '" alt="">' : '<span class="ficon">📎</span>';
      return '<div class="file">' + thumb + '<span class="fmeta"><span class="fname">' + escapeHtml(f.name) + '</span><span class="fsize">' + fmtSize(f.size) + '</span></span>' +
        '<button type="button" class="rm" data-remove="' + escapeHtml(q.id) + '" data-index="' + i + '" aria-label="' + trh('q.remove') + '">✕</button></div>';
    }).join('');
    body = '<div class="drop" data-drop="' + escapeHtml(q.id) + '">' + trh(q.multiple ? 'q.dropMany' : 'q.drop') + '</div>' +
      '<input type="file" data-file="' + escapeHtml(q.id) + '" accept="' + escapeHtml(q.accept) + '"' + (q.multiple ? ' multiple' : '') + ' hidden>' +
      (chips ? '<div class="files">' + chips + '</div>' : '');
  }

  const skipped = state.skipped[q.id] && !isEmpty(val);
  const delegated = !!state.delegated[q.id];
  const delegateBtn = state.spec.settings.allowDelegate === false ? '' :
    '<button type="button" class="delegate' + (delegated ? ' on' : '') + '" data-delegate="' + escapeHtml(q.id) + '" aria-pressed="' + delegated + '">' + trh(delegated ? 'q.delegated' : 'q.delegate') + '</button>';
  const skipBtn = q.required ? '' : '<button type="button" class="skip' + (state.skipped[q.id] ? ' on' : '') + '" data-skip="' + escapeHtml(q.id) + '">' + trh(state.skipped[q.id] ? 'q.skipped' : 'q.skip') + '</button>';
  const note = state.notes[q.id] || '';
  // One footer row per card: "Add a note" on the left, Skip on the right; the note field opens below it.
  const noteBlock = '<div class="note-wrap"><div class="q-foot"><button type="button" class="note-toggle' + (note ? ' on' : '') + '" data-note="' + escapeHtml(q.id) + '">' + trh(note ? 'q.note' : 'q.addNote') + '</button>' +
    '<span class="q-foot-r">' + delegateBtn + skipBtn + '</span></div>' +
    '<textarea class="ta note" rows="2" data-note-field="' + escapeHtml(q.id) + '" placeholder="' + trh('q.notePlaceholder') + '"' + (note ? '' : ' hidden') + '>' + escapeHtml(note) + '</textarea></div>';

  return '<div class="q' + (skipped ? ' skipped' : '') + (delegated ? ' delegated' : '') + '" data-qid="' + escapeHtml(q.id) + '" data-type="' + q.type + '" role="group" aria-labelledby="lbl_' + escapeHtml(q.id) + '">' +
    '<div class="qlabel"' + (mobile.matches ? ' role="heading" aria-level="3" tabindex="-1"' : '') + ' id="lbl_' + escapeHtml(q.id) + '">' + renderInlineMarkdown(q.label) + (q.required ? '<span class="req" aria-hidden="true">*</span>' : '') + '</div>' +
    (q.intro ? '<div class="md">' + renderMarkdown(q.intro) + '</div>' : '') +
    (q.explanation ? (mobile.matches
      ? '<details class="q-more"><summary>' + trh('mobile.more') + '</summary><div class="explanation md">' + renderMarkdown(q.explanation) + '</div></details>'
      : '<div class="explanation md">' + renderMarkdown(q.explanation) + '</div>') : '') +
    (q.preview && q.preview.alwaysOpen ? previewInline(q.preview, 'q:' + q.id) : previewButton(q.preview, 'q:' + q.id)) +
    '<div class="q-body"' + (delegated ? ' inert' : '') + '>' + body + suggestionHtml(q, val) + '</div>' +
    noteBlock +
    '<p class="err" hidden></p>' +
    '</div>';
}

function render(scroll) {
  if (state.submitted) return;
  if (state.review) return renderReview();
  const current = mobile.matches ? syncMobileQuestion() : null;
  if (!mobile.matches) clampPage();
  const page = state.pages[state.page];
  const vis = mobile.matches ? (current ? [current] : []) : visibleOnPage(state.page);
  if (!mobile.matches && !page?.questions.some((q) => q.id === state.anchor)) state.anchor = vis[0]?.id || null;
  const categoryDetails = !mobile.matches || page?.cat.questions.find(isVisibleQ) === current;
  const head = page && (mobile.matches ? current : page.first)
    ? '<div class="page-head" style="animation:rise .3s cubic-bezier(.2,.7,.2,1) both">' +
      // A flat question list gets one category named like the form: do not repeat the title.
      (page.cat.title && page.cat.title !== state.spec.title ? '<h2>' + renderInlineMarkdown(page.cat.title) + '</h2>' : '') +
      (categoryDetails && page.cat.intro ? '<div class="md">' + renderMarkdown(page.cat.intro) + '</div>' : '') +
      (categoryDetails ? (page.cat.preview?.alwaysOpen
        ? previewInline(page.cat.preview, 'cat:' + page.cat.id)
        : previewButton(page.cat.preview, 'cat:' + page.cat.id)) : '') +
      '</div>'
    : '';
  mainEl.innerHTML = head + '<div class="page anim" id="pageHost" data-dir="' + state.dir + '">' + vis.map(questionHtml).join('') + '</div>';
  mainEl.classList.remove('anim');
  trackInlineFrames(mainEl);
  updateFooter();
  if (scroll !== false) window.scrollTo({ top: 0, behavior: motion() });
}

function refreshQuestion(id) {
  const host = qEl(id);
  if (!host) return;
  const tmp = document.createElement('div');
  tmp.innerHTML = questionHtml(state.byId[id]);
  const fresh = tmp.firstElementChild;
  host.replaceWith(fresh);
  trackInlineFrames(fresh);
  updateFooter();
}

// "12 questions · about 4 min" under the title, for the questions shown now.
function updateMeta() {
  const el = $('#formMeta');
  if (!el || !state.spec) return;
  const visible = allQuestions(state.spec).filter(isVisibleQ);
  const seconds = estimateSeconds(visible);
  const minutes = Math.ceil(seconds / 60);
  el.textContent = tr(visible.length === 1 ? 'meta.count.one' : 'meta.count.other', { n: visible.length }) + ' · ' +
    (seconds < 60 ? tr('meta.timeShort') : tr('meta.time', { m: minutes }));
}

function updateFooter() {
  if (state.review || state.submitted) return;
  updateMeta();
  $('#prev').hidden = false;
  $('#skipSection').hidden = false;
  $('#next').hidden = false;
  $('#pager').hidden = false;
  const page = state.pages[state.page];
  $('#sectionLabel').textContent = page ? page.cat.title : '';
  $('#prev').classList.remove('wide');
  $('#finish').hidden = mobile.matches;
  if (mobile.matches) {
    const visible = visibleQuestions();
    const index = visible.findIndex((q) => q.id === state.anchor);
    const total = visible.length;
    $('.lbl', $('#prev')).textContent = ' ' + tr('mobile.previous');
    $('#prev').disabled = index <= 0;
    $('#next').disabled = false;
    $('#next').textContent = tr(index + 1 < total ? 'mobile.next' : 'mobile.review');
    $('#skipSection').hidden = true;
    $('#pager').textContent = tr('progress.count', { n: index + 1, total });
    $('#progressBar').style.transform = 'scaleX(' + (total ? (index + 1) / total : 0) + ')';
    return;
  }
  $('.lbl', $('#prev')).textContent = ' ' + tr('nav.back');
  const nextIdx = nextPage();
  $('#prev').disabled = prevPage() < 0;
  $('#next').disabled = nextIdx < 0;
  const finishLabel = (state.spec.settings && state.spec.settings.finishLabel) || tr('nav.finish');
  $('#finish').textContent = finishLabel;
  const submitLabel = (state.spec.settings && state.spec.settings.submitLabel) || tr('nav.next');
  $('#next').textContent = submitLabel + ' →';
  const visiblePages = state.pages.filter((_, i) => visibleOnPage(i).length).length;
  const passed = state.pages.slice(0, state.page + 1).filter((_, i) => visibleOnPage(i).length).length;
  $('#progressBar').style.transform = 'scaleX(' + (visiblePages ? passed / visiblePages : 0) + ')';
  const pager = $('#pager');
  const visibleQs = allQuestions(state.spec).filter(isVisibleQ);
  const firstHere = visibleOnPage(state.page)[0];
  const qNumber = firstHere ? visibleQs.indexOf(firstHere) + 1 : 0;
  const count = qNumber > 0 ? '<span class="page-count">' + trh('progress.count', { n: qNumber, total: visibleQs.length }) + '</span>' : '';
  if (state.pages.length <= 15) {
    let n = 0;
    pager.innerHTML = state.pages.map((_, i) => {
      if (!visibleOnPage(i).length) return '';
      const dot = '<button type="button" class="pdot' + (i === state.page ? ' cur' : '') + '" data-page="' + i + '" aria-label="' + trh('progress.pageDot', { n: ++n }) + '"></button>';
      return dot;
    }).join('') + count;
  } else {
    pager.innerHTML = count || '<span class="page-count">' + trh('progress.page', { n: passed, total: visiblePages }) + '</span>';
  }
}

function validateQuestion(q) {
  const v = state.answers[q.id];
  if (!isVisibleQ(q)) return null;
  if (state.skipped[q.id] || state.delegated[q.id]) return null;
  if (q.required && isEmpty(v)) return tr('err.required');
  if (!isEmpty(v)) {
    if (q.type === 'number') {
      const n = Number(v);
      if (Number.isNaN(n)) return tr('err.number');
      if (n < q.min || n > q.max) return tr('err.range', { min: q.min, max: q.max });
    }
    if ((q.type === 'single' || q.type === 'multi') && q.allowOther) {
      const usesOther = Array.isArray(v) ? v.includes('__other__') : v === '__other__';
      if (usesOther && !(state.other[q.id] || '').trim()) return tr('err.other');
    }
  }
  if (q.type === 'matrix' && q.required) {
    const val = state.answers[q.id] || {};
    if (q.rows.some((r) => !val[r.value])) return tr('err.matrix');
  }
  return null;
}

function showError(id, msg) {
  const host = qEl(id);
  if (!host) return;
  const err = host.querySelector('.err');
  err.id = 'err_' + id;
  err.hidden = !msg;
  host.classList.toggle('invalid', !!msg);
  if (msg) {
    err.textContent = msg;
    host.setAttribute('aria-describedby', err.id);
  } else {
    host.removeAttribute('aria-describedby');
    host.querySelector('[aria-describedby="' + cssEscape(err.id) + '"]')?.removeAttribute('aria-describedby');
  }
}

function validateAll() {
  const bad = [];
  for (const q of allQuestions(state.spec)) {
    const msg = validateQuestion(q);
    if (qEl(q.id)) showError(q.id, msg);
    if (msg) bad.push(q);
  }
  return bad;
}

function focusInvalidQuestion(q, msg) {
  showError(q.id, msg);
  const host = qEl(q.id);
  const field = host.querySelector('[data-other]:not([hidden]), [data-field], [data-range]');
  host.tabIndex = -1;
  const target = field || host;
  target.setAttribute('aria-describedby', 'err_' + q.id);
  target.focus({ preventScroll: true });
  host.querySelector('.err').scrollIntoView({ block: 'nearest', behavior: motion() });
}

function goToQuestion(id) {
  if (speech.guard(() => goToQuestion(id))) return;
  for (let i = 0; i < state.pages.length; i++) {
    if (state.pages[i].questions.some((q) => q.id === id)) {
      state.page = i; state.anchor = id; state.dir = 'fwd'; render(!mobile.matches);
      if (mobile.matches) {
        const q = state.byId[id];
        const msg = validateQuestion(q);
        if (msg) focusInvalidQuestion(q, msg);
        else focusMobileHeading();
        return;
      }
      for (const q of state.pages[i].questions) showError(q.id, validateQuestion(q));
      const el = qEl(id); if (el) el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      return;
    }
  }
}

function next() {
  if (state.submitted || state.review || speech.guard(next)) return;
  if (mobile.matches) {
    const visible = visibleQuestions();
    const index = visible.findIndex((q) => q.id === state.anchor);
    const q = visible[index];
    const msg = q && validateQuestion(q);
    if (msg) return focusInvalidQuestion(q, msg);
    if (index + 1 >= visible.length) return finish();
    state.dir = 'fwd';
    state.anchor = visible[index + 1].id;
    render(false);
    focusMobileHeading();
    return;
  }
  const idx = nextPage();
  if (idx < 0) return finish();
  const bad = validateAll().filter((q) => state.pages[state.page].questions.includes(q));
  if (bad.length) { const el = qEl(bad[0].id); if (el) el.scrollIntoView({ behavior: 'smooth', block: 'center' }); toast(tr('err.completeRequired')); return; }
  state.page = idx; state.dir = 'fwd'; scheduleSave(true); render();
}
function prev() {
  if (state.submitted || state.review || speech.guard(prev)) return;
  if (mobile.matches) {
    const visible = visibleQuestions();
    const index = visible.findIndex((q) => q.id === state.anchor);
    if (index <= 0) return;
    state.dir = 'back';
    state.anchor = visible[index - 1].id;
    render(false);
    focusMobileHeading();
    return;
  }
  const idx = prevPage();
  if (idx < 0) return;
  state.page = idx; state.dir = 'back'; save(); render();
}

function buildOutput() {
  const out = {};
  for (const q of allQuestions(state.spec)) {
    if (!isVisibleQ(q) || state.skipped[q.id]) continue;
    const v = state.answers[q.id];
    if (isEmpty(v)) continue;
    if (q.type === 'single') out[q.id] = { type: 'single', value: v === '__other__' ? null : v, other: (state.other[q.id] || null) };
    else if (q.type === 'multi') out[q.id] = { type: 'multi', value: (Array.isArray(v) ? v : []).filter((x) => x !== '__other__'), other: (state.other[q.id] || null) };
    else if (q.type === 'visual') out[q.id] = { type: 'visual', value: v };
    else if (q.type === 'number') out[q.id] = { type: 'number', value: Number(v) };
    else if (q.type === 'scale') out[q.id] = { type: 'scale', value: Number(v) };
    else if (q.type === 'boolean') out[q.id] = { type: 'boolean', value: !!v };
    else if (q.type === 'file') out[q.id] = { type: 'file', value: v };
    else if (q.type === 'matrix') { if (v && typeof v === 'object' && Object.keys(v).length) out[q.id] = { type: 'matrix', value: v }; }
    else if (q.type === 'rank') out[q.id] = { type: 'rank', value: v };
    else out[q.id] = { type: q.type, value: v };
  }
  return out;
}

function skippedIds() {
  const out = new Set();
  for (const q of allQuestions(state.spec)) {
    if (!isVisibleQ(q)) continue;
    if (state.delegated[q.id]) continue;
    if (state.skipped[q.id]) out.add(q.id);
    else if (!q.required && isEmpty(state.answers[q.id])) out.add(q.id);
  }
  return [...out];
}
function skippedKeys() {
  return Object.keys(state.skipped).filter((id) => state.skipped[id]);
}
function delegatedKeys() {
  return Object.keys(state.delegated).filter((id) => state.delegated[id]);
}
function delegatedIds() {
  return allQuestions(state.spec).filter((q) => isVisibleQ(q) && state.delegated[q.id]).map((q) => q.id);
}
function unansweredIds() {
  return allQuestions(state.spec).filter((q) => isVisibleQ(q) && q.required && isEmpty(state.answers[q.id]) && !state.skipped[q.id] && !state.delegated[q.id]).map((q) => q.id);
}
function hiddenIds() {
  return allQuestions(state.spec).filter((q) => !isVisibleQ(q)).map((q) => q.id);
}
function notesForSubmit() {
  const hidden = new Set(hiddenIds());
  const out = {};
  for (const q of allQuestions(state.spec)) {
    if (hidden.has(q.id)) continue;
    const text = (state.notes[q.id] || '').trim();
    if (text) out[q.id] = text;
  }
  return out;
}

function finish() {
  if (speech.guard(finish)) return;
  const bad = validateAll();
  if (bad.length) { goToQuestion(bad[0].id); toast(tr('err.completeRequired')); return; }
  state.review = true;
  render();
}
function editAnswers() {
  state.review = false;
  render(!mobile.matches);
  if (mobile.matches) focusMobileHeading();
}

function renderReview() {
  const foot = $('#foot');
  foot.hidden = false;
  $('#prev').hidden = false;
  $('#next').hidden = true;
  $('#skipSection').hidden = true;
  $('#pager').hidden = true;
  $('#prev').disabled = false;
  $('#finish').hidden = false;
  $('#prev').classList.add('wide');
  $('.lbl', $('#prev')).textContent = ' ' + tr('nav.keepEditing');
  $('#finish').textContent = tr(mobile.matches ? 'mobile.finish' : 'nav.confirm');
  const rows = [];
  for (const cat of state.spec.categories) {
    const qs = cat.questions.filter(isVisibleQ);
    if (!qs.length) continue;
    rows.push('<div class="rv-cat">' + renderInlineMarkdown(cat.title) + '</div>');
    for (const q of qs) {
      const v = state.answers[q.id];
      const skipped = !state.delegated[q.id] && (state.skipped[q.id] || (!q.required && isEmpty(v)));
      let text = '—';
      if (state.delegated[q.id]) text = tr('q.delegated');
      else if (skipped) text = tr('q.skipped');
      else if (!isEmpty(v)) {
        if (q.type === 'file') text = v.map((f) => f.name).join(', ');
        else if (q.type === 'boolean') text = tr(v ? 'q.yes' : 'q.no');
        else if (q.type === 'matrix') text = Object.entries(v).map(([r, c]) => r + ': ' + c).join(', ');
        else if (q.type === 'rank') text = v.join(' › ');
        else if (Array.isArray(v)) text = v.filter((x) => x !== '__other__').map((x) => optionLabel(q, x)).join(', ') + (state.other[q.id] ? ' (+ ' + state.other[q.id] + ')' : '');
        else if (v === '__other__') text = state.other[q.id] || tr('q.otherAnswer');
        else text = optionLabel(q, v) + ((q.type === 'single' || q.type === 'multi') && state.other[q.id] ? ' (+ ' + state.other[q.id] + ')' : '');
      }
      const note = (state.notes[q.id] || '').trim();
      rows.push('<div class="rv"><div class="rq">' + renderInlineMarkdown(q.label) + '</div>' +
        '<div class="ra' + (skipped || text === '—' ? ' empty' : '') + '">' + escapeHtml(text) + '</div>' +
        (note ? '<div class="rv-note">' + trh('q.note') + ': ' + escapeHtml(note) + '</div>' : '') +
        (mobile.matches ? '<button class="btn ghost rv-edit" type="button" data-edit-question="' +
          escapeHtml(q.id) + '">' + trh('mobile.edit') + '</button>' : '') + '</div>');
    }
  }
  mainEl.innerHTML = '<div class="review"><h2 tabindex="-1">' + trh('review.title') + '</h2><p>' + trh('review.text') + '</p>' + rows.join('') + '</div>';
  if (mobile.matches) focusMobileHeading();
  else window.scrollTo({ top: 0, behavior: motion() });
}

const SUBMIT_RETRY_MS = [1000, 2000, 4000];

// POST the answers, retrying network errors and 5xx. A repeat submit after a lost
// response returns 200 (alreadySubmitted), so a retry can never look like a failure.
async function postSubmit(payload) {
  for (let attempt = 0; ; attempt++) {
    try {
      const res = await fetch(base + '/api/submit', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload) });
      if (res.ok) return true;
      if (res.status < 500 || attempt >= SUBMIT_RETRY_MS.length) return false;
    } catch {
      if (attempt >= SUBMIT_RETRY_MS.length) return false;
    }
    await new Promise((resolve) => setTimeout(resolve, SUBMIT_RETRY_MS[attempt]));
  }
}

async function submit() {
  const btn = $('#finish');
  if (btn) { btn.disabled = true; btn.textContent = tr('nav.sending'); }
  const payload = {
    answers: buildOutput(),
    notes: notesForSubmit(),
    skipped: skippedIds(),
    unanswered: unansweredIds(),
    hidden: hiddenIds(),
    delegated: delegatedIds(),
    durationMs: Date.now() - state.startedAt,
  };
  if (await postSubmit(payload)) {
    state.submitted = true;
    try { localStorage.removeItem(STORE); } catch { /* ignore */ }
    showDone(payload);
    return;
  }
  if (btn) { btn.disabled = false; btn.textContent = tr('nav.confirm'); }
  showSubmitFailed(payload);
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const area = document.createElement('textarea');
    area.value = text;
    document.body.appendChild(area);
    area.select();
    try { document.execCommand('copy'); } catch { /* ignore */ }
    area.remove();
  }
  toast(tr('common.copied'));
}

// The form server cannot be reached: never lose the answers. Offer a copy the
// user can paste into the agent's chat, and keep "Confirm & send" for a retry.
function showSubmitFailed(payload) {
  const old = $('.submit-fail');
  if (old) old.remove();
  const box = document.createElement('div');
  box.className = 'submit-fail';
  box.setAttribute('role', 'alert');
  box.innerHTML = '<h3>' + trh('fail.title') + '</h3>' +
    '<p>' + trh('fail.text') + '</p>' +
    '<div class="row"><button class="btn primary" type="button" data-fail="copy">' + trh('fail.copy') + '</button>' +
    '<button class="btn ghost" type="button" data-fail="json">' + trh('done.json') + '</button></div>';
  box.querySelector('[data-fail="copy"]').addEventListener('click', () => copyText(summaryMarkdown(payload)));
  box.querySelector('[data-fail="json"]').addEventListener('click', () => download('brainstormform-answers.json', JSON.stringify(payload, null, 2), 'application/json'));
  mainEl.prepend(box);
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

function summaryMarkdown(payload) {
  const lines = ['# ' + state.spec.title, '', '_Submitted ' + new Date().toLocaleString() + '_', ''];
  for (const cat of state.spec.categories) {
    const qs = cat.questions.filter(isVisibleQ);
    if (!qs.length) continue;
    lines.push('## ' + cat.title, '');
    for (const q of qs) {
      const a = payload.answers[q.id];
      lines.push('**' + q.label + '**');
      if (payload.delegated && payload.delegated.includes(q.id)) lines.push('_You decide (the agent chooses)_');
      else if (!a) lines.push('_skipped_');
      else if (a.type === 'file') lines.push(a.value.map((f) => '- ' + f.name + ' (' + f.path + ')').join('\n'));
      else if (Array.isArray(a.value)) lines.push('- ' + a.value.join('\n- ') + (a.other ? ' (other: ' + a.other + ')' : ''));
      else if (a.value && typeof a.value === 'object') lines.push(Object.entries(a.value).map(([k, v]) => '- ' + k + ': ' + v).join('\n'));
      else lines.push(String(a.value) + (a.other ? ' (other: ' + a.other + ')' : ''));
      if (payload.notes && payload.notes[q.id]) lines.push('_Note: ' + payload.notes[q.id] + '_');
      lines.push('');
    }
  }
  return lines.join('\n');
}

function download(name, text, mime) {
  const blob = new Blob([text], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

const PICKUP_HINT_MS = 20000;
let pickupTimer = null;

// Done screen. "Saved" is true at once; "your agent has the answers" only turns
// true when an agent actually reads them (the server sends `delivered`).
function showDone(payload) {
  speech.close();
  $('#foot').hidden = true;
  const answered = payload ? Object.keys(payload.answers).length : 0;
  mainEl.innerHTML = '<div class="done"><div class="tick">✓</div><h2>' + trh('done.title') + '</h2>' +
    '<ul class="pickup" aria-live="polite">' +
    '<li class="ok"><span class="pk-icon">✓</span><span>' + (payload ? trh(answered === 1 ? 'done.saved.one' : 'done.saved.other', { n: answered }) : trh('done.submitted')) + '</span></li>' +
    '<li id="pickupLine"><span class="pk-icon"></span><span class="pk-text"></span></li></ul>' +
    '<div class="pickup-hint" id="pickupHint" hidden><p>' + trh('done.hint') + '</p>' +
    '<div class="copy-line"><code id="pickupMsg"></code><button class="btn ghost" type="button" id="pickupCopy">' + trh('common.copy') + '</button></div></div>' +
    (payload
      ? '<div class="row"><button class="btn primary" id="dlJson" type="button">' + trh('done.json') + '</button>' +
        '<button class="btn ghost" id="dlMd" type="button">' + trh('done.md') + '</button></div>'
      : '') +
    '</div>';
  if (payload) {
    $('#dlJson').addEventListener('click', () => download('brainstormform-answers.json', JSON.stringify(payload, null, 2), 'application/json'));
    $('#dlMd').addEventListener('click', () => download('brainstormform-answers.md', summaryMarkdown(payload), 'text/markdown'));
  }
  const message = tr('done.message', { id: state.sessionId || '' });
  $('#pickupMsg').textContent = message;
  $('#pickupCopy').addEventListener('click', () => copyText(message));
  $('#introBox').hidden = true;
  $('#progressBar').style.transform = 'scaleX(1)';
  renderPickup();
  clearTimeout(pickupTimer);
  if (!state.delivered) pickupTimer = setTimeout(() => { if (!state.delivered) $('#pickupHint').hidden = false; }, PICKUP_HINT_MS);
}

function renderPickup() {
  const line = $('#pickupLine');
  if (!line) return;
  line.className = state.delivered ? 'ok' : 'wait';
  $('.pk-icon', line).textContent = state.delivered ? '✓' : '';
  $('.pk-text', line).textContent = tr(state.delivered ? 'done.delivered' : 'done.waiting');
  if (state.delivered) {
    const hint = $('#pickupHint');
    if (hint) hint.hidden = true;
  }
}

function onDelivered() {
  state.delivered = true;
  clearTimeout(pickupTimer);
  renderPickup();
}

let toastTimer;
function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), 2800);
}

let saveTimer = null;
let saving = false;
let saveQueued = false;
function setSaveState(text) { $('#saveState').textContent = text; }

function scheduleSave(immediate) {
  if (state.submitted) return;
  setSaveState(tr('save.saving'));
  clearTimeout(saveTimer);
  if (immediate) return save();
  saveTimer = setTimeout(save, 500);
}

function progressJson() {
  return JSON.stringify({ answers: state.answers, other: state.other, notes: state.notes, skipped: skippedKeys(), delegated: delegatedKeys() });
}

async function save() {
  if (state.submitted) return;
  if (saving) { saveQueued = true; return; }
  saving = true;
  try {
    await fetch(base + '/api/progress', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: progressJson(),
    });
    setSaveState(tr('save.saved'));
  } catch {
    setSaveState(tr('save.offline'));
  } finally {
    saving = false;
    if (saveQueued) { saveQueued = false; save(); }
  }
}

function localSave() {
  try { localStorage.setItem(STORE, JSON.stringify({ answers: state.answers, other: state.other, notes: state.notes, skipped: state.skipped, delegated: state.delegated, page: state.page, anchor: state.anchor })); } catch { /* ignore */ }
}
function localRestore() {
  try {
    const raw = localStorage.getItem(STORE);
    if (!raw) return;
    const saved = JSON.parse(raw);
    if (saved.answers) Object.assign(state.answers, saved.answers);
    if (saved.other) Object.assign(state.other, saved.other);
    if (saved.notes) Object.assign(state.notes, saved.notes);
    if (saved.skipped) Object.assign(state.skipped, saved.skipped);
    if (saved.delegated) Object.assign(state.delegated, saved.delegated);
    if (Number.isInteger(saved.page)) state.page = Math.max(0, Math.min(saved.page, state.pages.length - 1));
    if (typeof saved.anchor === 'string') state.anchor = saved.anchor;
  } catch { /* ignore */ }
}

function setTheme(mode, persist = true) {
  document.documentElement.dataset.theme = mode;
  $('#theme').innerHTML = mode === 'dark' ? ICON_SUN : ICON_MOON;
  if (persist) { try { localStorage.setItem(THEME_KEY, mode); } catch { /* ignore */ } }
}
function initTheme(specTheme) {
  let mode;
  try { mode = localStorage.getItem(THEME_KEY); } catch { /* ignore */ }
  if (mode !== 'light' && mode !== 'dark') {
    mode = specTheme === 'light' || specTheme === 'dark'
      ? specTheme
      : matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  }
  setTheme(mode, false);
}

async function uploadFile(qid, file) {
  try {
    const res = await fetch(base + '/api/upload?name=' + encodeURIComponent(file.name), {
      method: 'POST',
      headers: { 'content-type': file.type || 'application/octet-stream' },
      body: file,
    });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const info = await res.json();
    const before = mobile.matches ? visibleKey() : null;
    if (file.type && file.type.startsWith('image/')) state.previews[info.path] = URL.createObjectURL(file);
    if (!Array.isArray(state.answers[qid])) state.answers[qid] = [];
    state.answers[qid].push(info);
    scheduleSave(true);
    refreshQuestion(qid);
    if (before !== null && visibleKey() !== before) syncVisibility();
  } catch {
    toast(tr('err.uploadFailed', { name: file.name }));
  }
}

async function handleFiles(qid, fileList) {
  const q = state.byId[qid];
  const files = Array.from(fileList || []);
  const room = q.multiple ? Math.max(0, q.maxFiles - (state.answers[qid] || []).length) : 1;
  if (!q.multiple && (state.answers[qid] || []).length) state.answers[qid] = [];
  for (const file of files.slice(0, room)) await uploadFile(qid, file);
  if (files.length > room) toast(tr('err.maxFiles', { n: q.maxFiles }));
}

function applyAnswerFromChange(host, t) {
  if (t.dataset && (t.dataset.noteField !== undefined || t.dataset.other !== undefined)) return;
  const q = state.byId[host.dataset.qid];
  if (!q) return;
  if (q.type === 'single' || (q.type === 'visual' && !q.multiple)) state.answers[q.id] = t.value;
  else if (q.type === 'multi' || (q.type === 'visual' && q.multiple)) state.answers[q.id] = Array.from(host.querySelectorAll('input:checked')).map((i) => i.value);
  else if (q.type === 'text' || q.type === 'textarea') state.answers[q.id] = t.value;
  else if (q.type === 'number') state.answers[q.id] = t.value === '' ? '' : Number(t.value);
  delete state.skipped[q.id];
  host.querySelectorAll('.opt,.vcard').forEach((lbl) => { const inp = lbl.querySelector('input'); if (inp) lbl.classList.toggle('sel', inp.checked); });
  const other = host.querySelector('.other-input');
  if (other) {
    const v = state.answers[q.id];
    const on = Array.isArray(v) ? v.includes('__other__') : v === '__other__';
    other.hidden = !on;
    if (on) other.focus();
  }
  showError(q.id, null);
}

function onChoiceChange(before) {
  scheduleSave(true);
  if (visibleKey() !== before) syncVisibility();
  maybeAdvance();
}

function syncVisibility() {
  if (!mobile.matches) render(false);
  else if (!qEl(state.anchor) || !isVisibleQ(state.byId[state.anchor])) {
    render(false);
    focusMobileHeading();
  } else updateFooter();
}

function maybeAdvance() {
  if (mobile.matches || !state.spec.settings.autoAdvance || speech.busy) return;
  clearTimeout(state.advanceTimer);
  state.advanceTimer = setTimeout(() => { if (!state.review && !state.submitted && !speech.busy) next(); }, 350);
}

mainEl.addEventListener('change', (e) => {
  const t = e.target;
  if (t.closest('.speech-field')) return;
  if (t.matches('input[type=file]')) { handleFiles(t.dataset.file, t.files); t.value = ''; return; }
  if (t.dataset && (t.dataset.noteField !== undefined || t.dataset.other !== undefined)) return;
  const host = t.closest('[data-qid]');
  if (!host) return;
  const before = visibleKey();
  if (t.dataset && t.dataset.matrix !== undefined) {
    const id = t.dataset.matrix;
    const current = state.answers[id] && typeof state.answers[id] === 'object' ? { ...state.answers[id] } : {};
    current[t.dataset.row] = t.value;
    state.answers[id] = current;
    delete state.skipped[id];
    showError(id, null);
    scheduleSave(true);
    if (mobile.matches && visibleKey() !== before) syncVisibility();
    return;
  }
  applyAnswerFromChange(host, t);
  onChoiceChange(before);
});

mainEl.addEventListener('input', (e) => {
  const t = e.target;
  if (t.closest('.speech-field')) return;
  const before = mobile.matches ? visibleKey() : null;
  if (t.dataset && t.dataset.range !== undefined) {
    const id = t.dataset.range;
    state.answers[id] = Number(t.value);
    delete state.skipped[id];
    scheduleSave();
    if (before !== null && visibleKey() !== before) syncVisibility();
    return;
  }
  if (t.dataset && t.dataset.other !== undefined) {
    state.other[t.dataset.other] = t.value;
    showError(t.dataset.other, null);
    scheduleSave();
    return;
  }
  if (t.dataset && t.dataset.noteField !== undefined) {
    state.notes[t.dataset.noteField] = t.value;
    const wrap = t.closest('.note-wrap');
    const btn = wrap && wrap.querySelector('.note-toggle');
    if (btn) { const has = t.value.trim().length > 0; btn.classList.toggle('on', has); btn.textContent = tr(has ? 'q.note' : 'q.addNote'); }
    scheduleSave();
    return;
  }
  if (!t.dataset || !t.dataset.field) return;
  const q = state.byId[t.dataset.field];
  if (!q) return;
  state.answers[q.id] = q.type === 'number' ? (t.value === '' ? '' : Number(t.value)) : t.value;
  delete state.skipped[q.id];
  if (q.type === 'textarea') { const c = t.parentElement.querySelector('.count'); if (c) c.textContent = t.value.length; }
  showError(q.id, null);
  scheduleSave();
  if (before !== null && visibleKey() !== before) syncVisibility();
});

mainEl.addEventListener('click', (e) => {
  const t = e.target;
  const edit = t.closest('[data-edit-question]');
  if (edit) { state.review = false; goToQuestion(edit.dataset.editQuestion); return; }
  if (t.matches && t.matches('input[type=file]')) return;
  const pvBtn = t.closest('[data-preview]');
  if (pvBtn) { e.preventDefault(); e.stopPropagation(); openPreview(pvBtn.dataset.preview); return; }
  const more = t.closest('.pv-more');
  if (more) {
    const box = more.closest('.pv-inline-code');
    box.classList.toggle('open');
    more.textContent = tr(box.classList.contains('open') ? 'pv.showLess' : 'pv.showAll');
    return;
  }
  const zone = t.closest('[data-drop]');
  if (zone) { const input = qEl(zone.dataset.drop).querySelector('input[type=file]'); if (input) input.click(); return; }
  const noteBtn = t.closest('[data-note]');
  if (noteBtn) {
    const field = qEl(noteBtn.dataset.note).querySelector('[data-note-field]');
    if (field) { field.hidden = !field.hidden; if (!field.hidden) field.focus(); }
    return;
  }
  const rm = t.closest('[data-remove]');
  if (rm) {
    const before = mobile.matches ? visibleKey() : null;
    const id = rm.dataset.remove;
    const list = state.answers[id] || [];
    list.splice(Number(rm.dataset.index), 1);
    state.answers[id] = list;
    scheduleSave(true); refreshQuestion(id);
    if (before !== null && visibleKey() !== before) syncVisibility();
    return;
  }
  const delegate = t.closest('[data-delegate]');
  if (delegate) {
    const id = delegate.dataset.delegate;
    const before = visibleKey();
    if (state.delegated[id]) {
      delete state.delegated[id];
    } else {
      state.delegated[id] = true;
      delete state.skipped[id];
      state.answers[id] = undefined;
      state.other[id] = '';
      showError(id, null);
    }
    scheduleSave(true); refreshQuestion(id);
    if (visibleKey() !== before) syncVisibility();
    return;
  }
  const useRec = t.closest('[data-use-rec]');
  if (useRec) {
    const q = state.byId[useRec.dataset.useRec];
    if (!q) return;
    const before = visibleKey();
    state.answers[q.id] = Array.isArray(q.recommended) ? q.recommended.slice() : q.recommended;
    delete state.skipped[q.id];
    delete state.delegated[q.id];
    showError(q.id, null);
    scheduleSave(true); refreshQuestion(q.id);
    if (visibleKey() !== before) syncVisibility();
    return;
  }
  const skip = t.closest('[data-skip]');
  if (skip) {
    const id = skip.dataset.skip;
    const before = visibleKey();
    if (state.skipped[id]) {
      delete state.skipped[id];
    } else {
      state.skipped[id] = true;
      state.answers[id] = undefined;
      state.other[id] = '';
    }
    scheduleSave(true); refreshQuestion(id);
    if (visibleKey() !== before) syncVisibility();
    return;
  }
  const rankBtn = t.closest('[data-rank]');
  if (rankBtn) {
    const before = mobile.matches ? visibleKey() : null;
    const id = rankBtn.dataset.rank;
    const q = state.byId[id];
    const order = (Array.isArray(state.answers[id]) && state.answers[id].length ? state.answers[id] : q.options.map((o) => o.value)).slice();
    const i = Number(rankBtn.dataset.i);
    const j = rankBtn.dataset.move === 'up' ? i - 1 : i + 1;
    if (j < 0 || j >= order.length) return;
    [order[i], order[j]] = [order[j], order[i]];
    state.answers[id] = order;
    delete state.skipped[id];
    scheduleSave(true); refreshQuestion(id);
    if (before !== null && visibleKey() !== before) syncVisibility();
    return;
  }
  const seg = t.closest('[data-seg]');
  if (seg) {
    const id = seg.dataset.seg;
    const q = state.byId[id];
    const before = visibleKey();
    state.answers[id] = q.type === 'boolean' ? seg.dataset.value === 'true' : Number(seg.dataset.value);
    delete state.skipped[id];
    qEl(id).querySelectorAll('.seg').forEach((s) => {
      s.classList.toggle('sel', s === seg);
      s.setAttribute('aria-pressed', String(s === seg));
    });
    showError(id, null);
    onChoiceChange(before);
  }
});

mainEl.addEventListener('dragover', (e) => { const z = e.target.closest('[data-drop]'); if (!z) return; e.preventDefault(); z.classList.add('over'); });
mainEl.addEventListener('dragleave', (e) => { const z = e.target.closest('[data-drop]'); if (z) z.classList.remove('over'); });
mainEl.addEventListener('drop', (e) => { const z = e.target.closest('[data-drop]'); if (!z) return; e.preventDefault(); z.classList.remove('over'); handleFiles(z.dataset.drop, e.dataTransfer.files); });

function navigatePage(target) {
  if (target === state.page || speech.guard(() => navigatePage(target))) return;
  if (target > state.page) {
    const bad = validateAll().filter((q) => state.pages[state.page].questions.includes(q));
    if (bad.length) { toast(tr('err.completeRequired')); return; }
  }
  state.dir = target > state.page ? 'fwd' : 'back';
  state.page = target;
  scheduleSave(true); render();
}
$('#pager').addEventListener('click', (e) => {
  const dot = e.target.closest('[data-page]');
  if (dot) navigatePage(Number(dot.dataset.page));
});

$('#prev').addEventListener('click', () => { if (state.review) { editAnswers(); return; } prev(); });
$('#next').addEventListener('click', next);
$('#finish').addEventListener('click', () => { if (state.review) { submit(); return; } finish(); });
$('#theme').addEventListener('click', () => setTheme(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark'));
function skipSection() {
  if (state.review || state.submitted || speech.guard(skipSection)) return;
  for (const q of visibleOnPage(state.page)) {
    if (q.required) continue;
    state.skipped[q.id] = true;
    state.answers[q.id] = undefined;
  }
  scheduleSave(true);
  const idx = nextPage();
  if (idx < 0) { render(); return; }
  state.page = idx; state.dir = 'fwd'; render();
}
$('#skipSection').addEventListener('click', skipSection);
$('#helpClose').addEventListener('click', () => { $('#help').hidden = true; });
function toggleHelp() { $('#help').hidden = !$('#help').hidden; }

const PROFILE_FIELDS = ['name', 'role', 'experience', 'background', 'language', 'languageLevel', 'detail', 'notes'];
const profileInput = (field) => $('#' + 'p' + field[0].toUpperCase() + field.slice(1));

async function openSettings() {
  try {
    const data = await (await fetch(base + '/api/profile')).json();
    const p = data.profile || {};
    for (const f of PROFILE_FIELDS) profileInput(f).value = p[f] || '';
    $('#pExamples').checked = p.examples === true;
  } catch { /* open blank */ }
  $('#settingsPanel').hidden = false;
  void speech.check();
}
function closeSettings() { $('#settingsPanel').hidden = true; }

async function saveSettings() {
  const profile = {};
  for (const f of PROFILE_FIELDS) {
    const value = profileInput(f).value.trim();
    if (value) profile[f] = value;
  }
  profile.examples = $('#pExamples').checked;
  try {
    const res = await fetch(base + '/api/profile', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ profile }),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) { toast(body.error || tr('profile.saveFailed')); return; }
    toast(tr('profile.saved'));
    closeSettings();
  } catch {
    toast(tr('profile.saveFailed'));
  }
}

async function clearSettings() {
  try {
    await fetch(base + '/api/profile', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ clear: true }) });
  } catch { /* ignore */ }
  for (const f of PROFILE_FIELDS) profileInput(f).value = '';
  $('#pExamples').checked = false;
  toast(tr('profile.cleared'));
}

$('#settings').addEventListener('click', openSettings);
$('#settingsClose').addEventListener('click', closeSettings);
$('#settingsSave').addEventListener('click', saveSettings);
$('#settingsClear').addEventListener('click', clearSettings);

function previewDefaultTab(canRender) {
  if (!canRender) return 'code';
  let pref = 'preview';
  try { pref = localStorage.getItem(PREVIEW_TAB_KEY) || 'preview'; } catch { /* ignore */ }
  return pref === 'code' ? 'code' : 'preview';
}
function setPreviewTab(tab) {
  for (const b of document.querySelectorAll('#previewPanel .pv-tab')) {
    b.classList.toggle('on', b.dataset.pvTab === tab);
    b.setAttribute('aria-selected', String(b.dataset.pvTab === tab));
    b.tabIndex = b.dataset.pvTab === tab ? 0 : -1;
  }
  for (const p of document.querySelectorAll('#previewPanel .pv-pane')) p.hidden = p.dataset.pvPane !== tab;
  try { localStorage.setItem(PREVIEW_TAB_KEY, tab); } catch { /* ignore */ }
  if (tab === 'preview') refit($('#pvFrame'));
}
function setPreviewWidth(w) {
  const frame = $('#pvFrame');
  frame.dataset.w = w;
  for (const b of document.querySelectorAll('#previewPanel .pv-dev')) b.classList.toggle('on', b.dataset.pvWidth === w);
  if (!$('#previewPanel').hidden) trackFrame(frame, $('#pvStage'), w, 'fill');
}
function codeWithLines(code, language) {
  const lines = String(code).split('\n').length;
  let gutter = '';
  for (let i = 1; i <= lines; i++) gutter += i + '\n';
  return '<span class="pv-gutter" aria-hidden="true">' + gutter + '</span><code id="pvCodeInner">' + highlightCode(code, language) + '</code>';
}
let previewOpener = null;
function openPreview(key) {
  const preview = state.previews[key];
  if (!preview) return;
  currentPreview = preview;
  if ($('#previewPanel').hidden) previewOpener = document.activeElement;
  const canRender = preview.render && !!preview.url;
  $('#pvTitle').textContent = preview.title || tr('pv.example');
  $('#pvCode').innerHTML = codeWithLines(preview.code || '', preview.language);
  const frame = $('#pvFrame');
  frame.removeAttribute('src');
  const info = frames.get(frame);
  if (info) info.height = null;
  $('#pvDevices').hidden = !canRender;
  $('#pvNewTab').hidden = !canRender;
  $('#pvCopy').hidden = !preview.code;
  for (const b of document.querySelectorAll('#previewPanel .pv-tab')) if (b.dataset.pvTab === 'preview') b.hidden = !canRender;
  if (canRender) frame.src = previewSrc(preview);
  setPreviewTab(previewDefaultTab(canRender));
  renderPager(key);
  const wasOpen = !$('#previewPanel').hidden;
  $('#previewPanel').hidden = false;
  setPreviewWidth(wasOpen ? ($('#pvFrame').dataset.w || 'desktop') : 'desktop');
  if (!wasOpen) $('#pvClose').focus();
}

// Design compare: from an option's preview, page through the sibling options
// of the same question and pick one without leaving the pop-up.
let pagerState = null;
function renderPager(key) {
  const owner = state.previewOwner[key];
  const q = owner && state.byId[owner.qid];
  const keys = q ? q.options.filter((o) => o.preview).map((o) => 'o:' + q.id + ':' + o.value) : [];
  pagerState = owner && keys.length ? { qid: owner.qid, value: owner.value, keys, index: keys.indexOf(key) } : null;
  const pager = $('#pvPager');
  pager.hidden = !pagerState;
  if (!pagerState) return;
  const multi = keys.length > 1;
  $('#pvPrev').hidden = !multi;
  $('#pvNext').hidden = !multi;
  $('#pvPagerText').hidden = !multi;
  $('#pvPagerText').textContent = tr('pv.pager', { n: pagerState.index + 1, total: keys.length });
  const v = state.answers[q.id];
  const chosen = Array.isArray(v) ? v.includes(owner.value) : v === owner.value;
  $('#pvChoose').textContent = tr(chosen ? 'pv.chosen' : 'pv.choose');
  $('#pvChoose').disabled = chosen;
}
function pageDesign(step) {
  if (!pagerState || pagerState.keys.length < 2) return;
  const n = pagerState.keys.length;
  openPreview(pagerState.keys[(pagerState.index + step + n) % n]);
}
function chooseDesign() {
  if (!pagerState) return;
  const q = state.byId[pagerState.qid];
  if (!q) return;
  const before = visibleKey();
  if (q.type === 'visual' && q.multiple) {
    const list = Array.isArray(state.answers[q.id]) ? state.answers[q.id].slice() : [];
    if (!list.includes(pagerState.value)) list.push(pagerState.value);
    state.answers[q.id] = list;
  } else if (q.type === 'multi') {
    const list = Array.isArray(state.answers[q.id]) ? state.answers[q.id].slice() : [];
    if (!list.includes(pagerState.value)) list.push(pagerState.value);
    state.answers[q.id] = list;
  } else {
    state.answers[q.id] = pagerState.value;
  }
  delete state.skipped[q.id];
  delete state.delegated[q.id];
  showError(q.id, null);
  scheduleSave(true);
  closePreview();
  refreshQuestion(q.id);
  if (visibleKey() !== before) syncVisibility();
  maybeAdvance();
}
function closePreview() {
  if ($('#previewPanel').hidden) return;
  $('#previewPanel').hidden = true;
  $('.preview-card').classList.remove('full');
  $('#pvFull').classList.remove('on');
  $('#pvFull').textContent = tr('pv.full');
  if (previewOpener && document.contains(previewOpener)) previewOpener.focus();
  previewOpener = null;
  pagerState = null;
  $('#pvFrame').removeAttribute('src');
  currentPreview = null;
}
async function copyPreview() {
  const code = (currentPreview && currentPreview.code) || '';
  try {
    await navigator.clipboard.writeText(code);
    toast(tr('pv.copied'));
  } catch {
    toast(tr('pv.copyFailed'));
  }
}
$('#pvClose').addEventListener('click', closePreview);
for (const b of document.querySelectorAll('#previewPanel .pv-tab')) b.addEventListener('click', () => setPreviewTab(b.dataset.pvTab));
// Tablist keys: left/right move between the visible tabs.
$('#previewPanel .pv-tabs').addEventListener('keydown', (e) => {
  if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
  const tabs = [...document.querySelectorAll('#previewPanel .pv-tab')].filter((b) => !b.hidden);
  const i = tabs.indexOf(document.activeElement);
  if (i < 0) return;
  const next = tabs[(i + (e.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length];
  setPreviewTab(next.dataset.pvTab);
  next.focus();
  e.preventDefault();
});
// Keep keyboard focus inside an open dialog.
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Tab') return;
  const dialog = [...document.querySelectorAll('.help')].find((d) => !d.hidden);
  if (!dialog) return;
  const items = [...dialog.querySelectorAll('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])')].filter((el) => !el.disabled && !el.hidden && el.offsetParent !== null);
  if (!items.length) return;
  const first = items[0];
  const last = items[items.length - 1];
  if (!dialog.contains(document.activeElement)) { first.focus(); e.preventDefault(); return; }
  if (e.shiftKey && document.activeElement === first) { last.focus(); e.preventDefault(); }
  else if (!e.shiftKey && document.activeElement === last) { first.focus(); e.preventDefault(); }
}, true);
for (const b of document.querySelectorAll('#previewPanel .pv-dev')) b.addEventListener('click', () => setPreviewWidth(b.dataset.pvWidth));
$('#pvWrap').addEventListener('click', () => { $('#pvWrap').classList.toggle('on'); $('#pvCode').classList.toggle('wrap'); });
$('#pvFull').addEventListener('click', () => {
  const full = $('.preview-card').classList.toggle('full');
  $('#pvFull').classList.toggle('on', full);
  $('#pvFull').textContent = tr(full ? 'pv.exitFull' : 'pv.full');
  refit($('#pvFrame'));
});
$('#pvNewTab').addEventListener('click', () => { if (currentPreview && currentPreview.url) window.open(previewSrc(currentPreview), '_blank', 'noopener'); });
$('#pvCopy').addEventListener('click', copyPreview);
$('#pvPrev').addEventListener('click', () => pageDesign(-1));
$('#pvNext').addEventListener('click', () => pageDesign(1));
$('#pvChoose').addEventListener('click', chooseDesign);
document.addEventListener('keydown', (e) => {
  if ($('#previewPanel').hidden || !pagerState || e.defaultPrevented) return;
  if (e.target.closest && e.target.closest('.pv-tabs, input, textarea, select')) return;
  if (e.key === 'ArrowLeft') { pageDesign(-1); e.preventDefault(); }
  else if (e.key === 'ArrowRight') { pageDesign(1); e.preventDefault(); }
});

function activeChoiceQuestion() {
  const focused = document.activeElement && document.activeElement.closest('[data-qid]');
  if (focused) { const q = state.byId[focused.dataset.qid]; if (q && (q.type === 'single' || q.type === 'multi' || q.type === 'visual' || q.type === 'boolean' || q.type === 'scale')) return q; }
  return (mobile.matches ? [state.byId[state.anchor]].filter(Boolean) : visibleOnPage(state.page)).find((q) => ['single', 'multi', 'visual', 'boolean', 'scale'].includes(q.type) && isEmpty(state.answers[q.id]) && !state.skipped[q.id]);
}

document.addEventListener('keydown', (e) => {
  if (state.submitted || e.target.closest('.speech-field, .speech-dialog, .speech-settings')) return;
  const tag = (e.target.tagName || '').toLowerCase();
  if (tag === 'input' || tag === 'textarea' || tag === 'select' || e.target.closest('.md-table')) return;
  if (e.key === 'Escape') { $('#help').hidden = true; closeSettings(); closePreview(); return; }
  if (!$('#previewPanel').hidden || (mobile.matches && e.target.closest('button, a, summary'))) return;
  if (e.key === '?') { e.preventDefault(); toggleHelp(); return; }
  if (/^[1-9]$/.test(e.key)) {
    const q = activeChoiceQuestion();
    if (!q) return;
    const idx = Number(e.key) - 1;
    const before = visibleKey();
    if (q.type === 'boolean' || (q.type === 'scale' && state.spec.settings.scaleStyle !== 'slider')) {
      const button = qEl(q.id)?.querySelectorAll('.seg')[idx];
      if (!button) return;
      e.preventDefault();
      button.click();
      return;
    }
    if (q.type === 'scale') { const v = q.min + idx * q.step; if (v > q.max) return; state.answers[q.id] = v; }
    else if (q.options && q.options[idx]) {
      const value = q.options[idx].value;
      if (q.type === 'single' || (q.type === 'visual' && !q.multiple)) state.answers[q.id] = value;
      else { const arr = Array.isArray(state.answers[q.id]) ? state.answers[q.id] : []; state.answers[q.id] = arr.includes(value) ? arr.filter((x) => x !== value) : [...arr, value]; }
    } else return;
    delete state.skipped[q.id];
    e.preventDefault();
    if (mobile.matches) refreshQuestion(q.id);
    onChoiceChange(before);
    return;
  }
  if (e.key === 'Enter') { e.preventDefault(); next(); return; }
  if (e.key === 'ArrowLeft') prev();
  else if (e.key === 'ArrowRight') next();
});

mainEl.addEventListener('focusin', (e) => {
  const question = e.target.closest('[data-qid]');
  if (!mobile.matches && question) state.anchor = question.dataset.qid;
});

mobile.addEventListener('change', () => {
  clearTimeout(state.advanceTimer);
  if (state.spec && !state.submitted) render(false);
});

if (window.visualViewport) {
  const updateKeyboardInset = () => {
    const viewport = window.visualViewport;
    const editing = document.activeElement?.matches('input, textarea');
    const inset = editing && viewport.scale === 1
      ? Math.max(0, window.innerHeight - viewport.height - viewport.offsetTop) : 0;
    document.documentElement.style.setProperty('--keyboard-inset', inset + 'px');
  };
  window.visualViewport.addEventListener('resize', updateKeyboardInset);
  window.visualViewport.addEventListener('scroll', updateKeyboardInset);
}

window.addEventListener('beforeunload', () => {
  localSave();
  if (!state.submitted && navigator.sendBeacon) {
    try { navigator.sendBeacon(base + '/api/progress', new Blob([progressJson()], { type: 'application/json' })); } catch { /* ignore */ }
  }
});

let newCount = 0;
let es = null;
function openStream() {
  try { es = new EventSource(base + '/api/events'); } catch { return; }
  es.addEventListener('closed', () => { speech.close(); es.close(); });
  es.addEventListener('delivered', () => {
    onDelivered();
    // The server stops right after delivery; do not keep reconnecting.
    es.close();
  });
  es.addEventListener('hello', (e) => { const d = JSON.parse(e.data); state.revision = d.revision || state.revision; if (d.status === 'submitted') onRemoteSubmit(); });
  es.addEventListener('state', (e) => { const d = JSON.parse(e.data); state.revision = d.revision || state.revision; if (d.status === 'submitted') onRemoteSubmit(); });
  es.addEventListener('appended', (e) => {
    const d = JSON.parse(e.data);
    const before = new Set(allQuestions(state.spec).map((q) => q.id));
    state.spec = d.spec;
    state.revision = d.revision;
    indexSpec();
    state.pages = buildPages(state.spec);
    const newQuestions = allQuestions(state.spec).filter((q) => !before.has(q.id));
    seedAnswers(newQuestions, state, state.spec.settings);
    const added = newQuestions.length;
    if (added > 0) toast(tr(added === 1 ? 'toast.added.one' : 'toast.added.other', { n: added }));
    render();
  });
  es.addEventListener('error', () => { /* EventSource retries automatically */ });
}
function onRemoteSubmit() {
  if (state.submitted) return;
  state.submitted = true;
  showDone(null);
}

function indexSpec() {
  state.byId = {};
  state.previews = {};
  state.previewOwner = {};
  for (const cat of state.spec.categories) {
    if (cat.preview) state.previews['cat:' + cat.id] = cat.preview;
    for (const q of cat.questions) {
      state.byId[q.id] = q;
      if (q.preview) state.previews['q:' + q.id] = q.preview;
      if (Array.isArray(q.options)) {
        for (const o of q.options) {
          if (!o.preview) continue;
          state.previews['o:' + q.id + ':' + o.value] = o.preview;
          state.previewOwner['o:' + q.id + ':' + o.value] = { qid: q.id, value: o.value };
        }
      }
    }
  }
}

function applyStaticText() {
  document.documentElement.lang = locale;
  for (const el of document.querySelectorAll('[data-i18n]')) el.textContent = tr(el.dataset.i18n);
  for (const el of document.querySelectorAll('[data-i18n-ph]')) el.placeholder = tr(el.dataset.i18nPh);
  for (const el of document.querySelectorAll('[data-i18n-aria]')) el.setAttribute('aria-label', tr(el.dataset.i18nAria));
  for (const el of document.querySelectorAll('[data-i18n-title]')) el.title = tr(el.dataset.i18nTitle);
}

async function boot() {
  initTheme();
  applyStaticText();
  let data;
  try {
    const res = await fetch(base + '/api/questions');
    if (!res.ok) throw new Error('HTTP ' + res.status);
    data = await res.json();
  } catch (err) {
    mainEl.innerHTML = '<div class="fatal">' + trh('err.load', { error: err.message }) + '</div>';
    return;
  }
  state.spec = data.spec;
  state.revision = data.revision;
  state.status = data.status;
  state.sessionId = data.sessionId;
  state.delivered = !!data.delivered;
  locale = resolveLocale(data.locale, navigator.language) || 'en';
  applyStaticText();
  initTheme(state.spec.settings && state.spec.settings.theme);
  document.title = state.spec.title || 'Brainstormform';
  $('#title').textContent = state.spec.title || '';
  $('#intro').innerHTML = state.spec.intro ? renderMarkdown(state.spec.intro) : '';
  $('#intro').hidden = !state.spec.intro;
  $('#introBox').hidden = false;
  $('#foot').hidden = false;
  indexSpec();
  state.pages = buildPages(state.spec);

  localRestore();
  try {
    const res = await fetch(base + '/api/progress');
    if (res.ok) {
      const p = await res.json();
      if (p && p.answers) Object.assign(state.answers, p.answers);
      if (p && p.other) Object.assign(state.other, p.other);
      if (p && p.notes) Object.assign(state.notes, p.notes);
      if (p && Array.isArray(p.skipped)) for (const id of p.skipped) state.skipped[id] = true;
      if (p && Array.isArray(p.delegated)) for (const id of p.delegated) state.delegated[id] = true;
    }
  } catch { /* ignore */ }

  seedAnswers(allQuestions(state.spec), state, state.spec.settings);

  if (state.status === 'submitted') {
    onRemoteSubmit();
    if (!noStream && !state.delivered) openStream();
    return;
  }
  render();
  if (speech.supported) void speech.check();
  if (!noStream) openStream();
}

boot();
