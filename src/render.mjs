// Pure helpers shared by the browser and Node. No DOM, no dependencies.

export function escapeHtml(value) {
  return String(value == null ? '' : value).replace(/[&<>"']/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]),
  );
}

const SAFE_URL = /^(https?:|mailto:)/i;
const SAFE_IMAGE_SRC = /^(https?:|data:image\/|\/(?!\/))/i;

const RENDERABLE_LANGUAGES = new Set(['html', 'svg', 'markdown']);

export function isRenderableLanguage(language) {
  return RENDERABLE_LANGUAGES.has(String(language == null ? '' : language).toLowerCase());
}

const HL_KEYWORDS =
  'const,let,var,function,return,if,else,for,while,do,switch,case,break,continue,import,from,export,default,class,extends,new,this,async,await,try,catch,finally,throw,typeof,instanceof,in,of,delete,void,yield,super,static,get,set,true,false,null,undefined,interface,type,enum,implements,public,private,protected,readonly,as,any,string,number,boolean';
const HL_CSS_KEYWORDS = 'important,media,import,charset,keyframes,supports,font-face,root';

// Best-effort, dependency-free syntax highlighting. Escapes every token itself,
// so callers must drop the result straight into innerHTML.
// ponytail: regex highlighter, swap for a real lib only if agents complain.
export function highlightCode(value, language) {
  const text = String(value == null ? '' : value);
  const lang = String(language == null ? '' : language).toLowerCase();
  if (lang === 'markdown' || lang === 'text' || lang === '') return escapeHtml(text);
  const isHtml = lang === 'html' || lang === 'svg';

  let re;
  let classes;
  if (isHtml) {
    re = /(<!--[\s\S]*?-->)|(<\/?[a-zA-Z][\w:-]*)|(\/?>)|("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')|([a-zA-Z_:][\w:.-]*(?=\s*=))/g;
    classes = ['', 'hl-com', 'hl-tag', 'hl-tag', 'hl-str', 'hl-attr'];
  } else {
    const words = (lang === 'css' ? HL_CSS_KEYWORDS : HL_KEYWORDS).split(',');
    // JSX/TSX and component files also contain markup tags.
    const tags = ['jsx', 'tsx', 'vue', 'svelte'].includes(lang) ? '|(<\\/?[A-Za-z][\\w.:-]*|\\/>)' : '';
    re = new RegExp(
      '(\\/\\/[^\\n]*|\\/\\*[\\s\\S]*?\\*\\/)|("(?:[^"\\\\]|\\\\.)*"|\'(?:[^\'\\\\]|\\\\.)*\'|`(?:[^`\\\\]|\\\\.)*`)|\\b(\\d+(?:\\.\\d+)?)\\b|\\b(' +
        words.join('|') +
        ')\\b' +
        tags,
      'g',
    );
    classes = ['', 'hl-com', 'hl-str', 'hl-num', 'hl-key', 'hl-tag'];
  }

  let out = '';
  let last = 0;
  let m;
  while ((m = re.exec(text)) !== null) {
    if (m.index > last) out += escapeHtml(text.slice(last, m.index));
    let cls = '';
    for (let g = 1; g < classes.length; g++) {
      if (m[g] !== undefined) { cls = classes[g]; break; }
    }
    out += '<span class="' + cls + '">' + escapeHtml(m[0]) + '</span>';
    last = m.index + m[0].length;
    if (m[0] === '') re.lastIndex++;
  }
  out += escapeHtml(text.slice(last));
  return out;
}

export function renderInlineMarkdown(value) {
  let text = escapeHtml(value);
  const stash = [];
  const keep = (html) => {
    stash.push(html);
    return '\u0000' + (stash.length - 1) + '\u0000';
  };

  text = text.replace(/`([^`]+)`/g, (_, code) => keep('<code>' + code + '</code>'));
  text = text.replace(/!\[([^\]]*)\]\(([^)\s]+)\)/g, (match, alt, src) => {
    if (!SAFE_IMAGE_SRC.test(src)) return alt;
    return keep(
      '<a class="md-img" href="' + src + '" target="_blank" rel="noopener noreferrer">' +
        '<img src="' + src + '" alt="' + alt + '" loading="lazy" onerror="this.style.opacity=.15">' +
        '</a>',
    );
  });
  text = text.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (match, label, url) => {
    if (!SAFE_URL.test(url)) return label;
    return keep('<a href="' + url + '" target="_blank" rel="noopener noreferrer">' + label + '</a>');
  });
  text = text.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  text = text.replace(/(^|[^*])\*([^*]+)\*/g, '$1<em>$2</em>');
  text = text.replace(/(^|[^_\w])_([^_]+)_/g, '$1<em>$2</em>');
  text = text.replace(/\u0000(\d+)\u0000/g, (_, i) => stash[Number(i)]);
  return text;
}

function pipeCells(line, singleCell = false) {
  const row = line.trim();
  const cells = [];
  let start = 0;
  let hasPipe = false;
  for (const pipe of row.matchAll(/\\.|\|/g)) {
    if (pipe[0] !== '|') continue;
    hasPipe = true;
    if (pipe.index !== 0) cells.push(row.slice(start, pipe.index));
    start = pipe.index + 1;
  }
  if (!hasPipe && !singleCell) return null;
  if (start < row.length) cells.push(row.slice(start));
  return cells.map((cell) => cell.trim().replace(/(\\.)/g, (pair) => pair === '\\|' ? '|' : pair));
}

const TABLE_SEPARATOR = /^:?-+:?$/;
const FENCE = /^ {0,3}(`{3,}|~{3,})(.*)$/;
const BLOCK_START = /^(?: {0,3}(?:#{1,6}(?:\s|$)|>|(?:-\s*){3,}$|(?:\*\s*){3,}$|(?:_\s*){3,}$)|\s*(?:[-*+]|\d+[.)])\s)/;

export function renderMarkdown(value) {
  const lines = String(value == null ? '' : value).replace(/\r\n?/g, '\n').split('\n');
  const out = [];
  let paragraph = [];
  let list = null;

  const flushParagraph = () => {
    if (paragraph.length) {
      out.push('<p>' + paragraph.join('<br>') + '</p>');
      paragraph = [];
    }
  };
  const closeList = () => {
    if (list) {
      out.push('</' + list + '>');
      list = null;
    }
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trimEnd();
    if (!line.trim()) {
      flushParagraph();
      closeList();
      continue;
    }
    const fence = line.match(FENCE);
    if (fence) {
      flushParagraph();
      closeList();
      const code = [];
      const end = new RegExp('^ {0,3}' + fence[1][0] + '{' + fence[1].length + ',}\\s*$');
      while (++i < lines.length && !end.test(lines[i])) code.push(lines[i]);
      out.push('<pre><code>' + escapeHtml(code.join('\n')) + '</code></pre>');
      continue;
    }
    const header = BLOCK_START.test(line) ? null : pipeCells(line);
    const alignment = header?.length && i + 1 < lines.length
      ? pipeCells(lines[i + 1], header.length === 1) : null;
    if (alignment && alignment.length === header.length && alignment.every((cell) => TABLE_SEPARATOR.test(cell))) {
      flushParagraph();
      closeList();
      const attrs = alignment.map((cell) => cell.endsWith(':')
        ? (cell.startsWith(':') ? ' class="md-center"' : ' class="md-right"')
        : (cell.startsWith(':') ? ' class="md-left"' : ''));
      const row = (tag, cells) => '<tr>' + attrs.map((attr, col) =>
        '<' + tag + (tag === 'th' ? ' scope="col"' : '') + attr + '>' +
        renderInlineMarkdown(cells[col]) + '</' + tag + '>').join('') + '</tr>';
      out.push('<div class="md-table" tabindex="0"><table><thead>' + row('th', header) + '</thead><tbody>');
      i++;
      while (i + 1 < lines.length && lines[i + 1].trim() &&
          !BLOCK_START.test(lines[i + 1]) && !FENCE.test(lines[i + 1])) {
        out.push(row('td', pipeCells(lines[i + 1], true)));
        i++;
      }
      out.push('</tbody></table></div>');
      continue;
    }
    const heading = line.match(/^(#{1,6})\s+(.*)$/);
    if (heading) {
      flushParagraph();
      closeList();
      const level = Math.min(6, heading[1].length) + 1;
      out.push('<h' + level + '>' + renderInlineMarkdown(heading[2]) + '</h' + level + '>');
      continue;
    }
    const bullet = line.match(/^\s*[-*]\s+(.*)$/);
    if (bullet) {
      flushParagraph();
      if (list !== 'ul') {
        closeList();
        out.push('<ul>');
        list = 'ul';
      }
      out.push('<li>' + renderInlineMarkdown(bullet[1]) + '</li>');
      continue;
    }
    const numbered = line.match(/^\s*\d+[.)]\s+(.*)$/);
    if (numbered) {
      flushParagraph();
      if (list !== 'ol') {
        closeList();
        out.push('<ol>');
        list = 'ol';
      }
      out.push('<li>' + renderInlineMarkdown(numbered[1]) + '</li>');
      continue;
    }
    paragraph.push(renderInlineMarkdown(line));
  }
  flushParagraph();
  closeList();
  return out.join('');
}

export function* scaleButtons(q) {
  for (let value = q.min; value <= q.max; value += q.step) {
    yield value;
    if (value + q.step === value) return;
  }
}

export function hasRecommendedOption(q, settings) {
  if (q.recommended === undefined) return false;
  if (q.type === 'scale') {
    if (settings.scaleStyle === 'slider') return false;
    for (const value of scaleButtons(q)) {
      if (value >= q.recommended) return value === q.recommended;
    }
    return false;
  }
  return ['single', 'multi', 'visual', 'boolean'].includes(q.type);
}

export function seedAnswers(questions, { answers, skipped, delegated }, settings) {
  for (const q of questions) {
    if (Object.hasOwn(answers, q.id) || skipped[q.id] || delegated[q.id]) continue;
    let value = q.default;
    if (value === undefined && hasRecommendedOption(q, settings)) value = q.recommended;
    if (value === undefined && q.type === 'rank') value = q.options.map((o) => o.value);
    if (value !== undefined) answers[q.id] = Array.isArray(value) ? value.slice() : value;
  }
}

export function asArray(value) {
  return Array.isArray(value) ? value : value === undefined || value === null || value === '' ? [] : [value];
}

export function evaluateShowIf(showIf, answers) {
  if (!showIf) return true;
  const value = answers ? answers[showIf.question] : undefined;
  const empty = value === undefined || value === null || value === '' || (Array.isArray(value) && value.length === 0);
  switch (showIf.op) {
    case 'answered':
      return showIf.value ? !empty : empty;
    case 'equals':
      return Array.isArray(value) ? value.includes(showIf.value) : value === showIf.value;
    case 'not_equals':
      return Array.isArray(value) ? !value.includes(showIf.value) : value !== showIf.value;
    case 'in':
      return asArray(showIf.value).some((candidate) =>
        Array.isArray(value) ? value.includes(candidate) : value === candidate,
      );
    case 'contains':
      return Array.isArray(value) && value.includes(showIf.value);
    default:
      return true;
  }
}

export function isVisible(question, answers) {
  return evaluateShowIf(question && question.showIf, answers);
}

// Rough seconds a person needs per question type (matrix: per row), used for the
// "about N min" hint at the top of the form.
export const SECONDS_PER_TYPE = { single: 8, boolean: 5, multi: 12, visual: 15, scale: 6, number: 8, text: 25, textarea: 60, file: 30, rank: 20, matrix: 10 };

export function estimateSeconds(questions) {
  let total = 0;
  for (const q of questions || []) {
    const per = SECONDS_PER_TYPE[q.type] || 10;
    total += q.type === 'matrix' ? per * ((q.rows && q.rows.length) || 1) : per;
    if (q.preview) total += 10;
  }
  return total;
}

export function allQuestions(spec) {
  return spec.categories.flatMap((category) => category.questions);
}

export function mobileQuestion(questions, visible, anchor, fallback) {
  const index = questions.findIndex((q) => q.id === anchor);
  if (index < 0) return fallback || visible[0];
  const available = new Set(visible);
  return questions.slice(index).find((q) => available.has(q)) || visible.at(-1);
}

function unwrap(entry) {
  return entry && typeof entry === 'object' && !Array.isArray(entry) && 'type' in entry && 'value' in entry
    ? entry.value
    : entry;
}

export function compactAnswers(record) {
  const source = record || {};
  const answers = {};
  for (const [id, entry] of Object.entries(source.answers || {})) {
    const value = unwrap(entry);
    if (value === undefined || value === null || value === '' || (Array.isArray(value) && value.length === 0)) continue;
    answers[id] = value;
  }
  for (const [id, text] of Object.entries(source.other || {})) {
    if (!String(text || '').trim()) continue;
    answers[id] = answers[id] === undefined ? text : String(answers[id]) + ' — ' + text;
  }
  const out = { answers };
  const notes = source.notes && Object.keys(source.notes).length ? source.notes : undefined;
  if (notes) out.notes = notes;
  if (Array.isArray(source.delegated) && source.delegated.length) out.delegated = source.delegated;
  return out;
}

function renderValue(value) {
  if (value === undefined || value === null || value === '' || (Array.isArray(value) && value.length === 0)) return '_skipped_';
  if (Array.isArray(value)) return '- ' + value.join('\n- ');
  if (typeof value === 'object') return Object.entries(value).map(([k, v]) => '- ' + k + ': ' + v).join('\n');
  return String(value);
}

export function summaryMarkdown(spec, record) {
  const source = record || {};
  const answers = source.answers || {};
  const notes = source.notes || {};
  const delegated = new Set(Array.isArray(source.delegated) ? source.delegated : []);
  const lines = ['# ' + (spec.title || 'Brainstorm'), '', '_Submitted ' + new Date().toLocaleString() + '_', ''];
  for (const category of spec.categories) {
    const visible = category.questions.filter((q) => {
      const value = unwrap(answers[q.id]);
      const hidden = source.hidden && source.hidden.includes(q.id);
      return !hidden && (value !== undefined || notes[q.id] || delegated.has(q.id));
    });
    if (!visible.length) continue;
    lines.push('## ' + category.title, '');
    for (const q of visible) {
      lines.push('**' + (q.label || q.id) + '**');
      lines.push(delegated.has(q.id) ? '_You decide (the agent chooses)_' : renderValue(unwrap(answers[q.id])));
      if (notes[q.id]) lines.push('_Note: ' + notes[q.id] + '_');
      lines.push('');
    }
  }
  return lines.join('\n');
}

export function formatAnswers(spec, record, format = 'full') {
  if (format === 'md' || format === 'markdown') return summaryMarkdown(spec, record);
  if (format === 'json' || format === 'compact') return compactAnswers(record);
  return record;
}

// `answers` is always the full current set: `since` must never make a read look
// like earlier answers disappeared. It only narrows the `changed` id list.
export function progressRecord({ sessionId, status, revision, url, progress, final, since }) {
  const p = progress || {};
  const progressRevision = p.revision || 0;
  const changed = Array.isArray(p.changed) ? p.changed : [];
  const upToDate = Number.isFinite(since) && since >= progressRevision;
  return {
    sessionId,
    status,
    revision,
    progressRevision,
    changed: upToDate ? [] : changed,
    url,
    answered: Object.keys(p.answers || {}).length,
    answers: (final && final.answers) || p.answers || {},
    other: p.other || {},
    notes: (final && final.notes) || p.notes || {},
    skipped: p.skipped || [],
    delegated: (final && final.delegated) || p.delegated || [],
  };
}
