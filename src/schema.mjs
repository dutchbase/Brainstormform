import { readFileSync } from 'node:fs';
import { allQuestions } from './render.mjs';

export { allQuestions };

const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
export const VERSION = pkg.version;

export class SpecError extends Error {
  constructor(message) {
    super(message);
    this.name = 'SpecError';
  }
}

export const QUESTION_TYPES = [
  'single',
  'multi',
  'visual',
  'text',
  'textarea',
  'number',
  'scale',
  'boolean',
  'file',
  'matrix',
  'rank',
];
const TYPES = new Set(QUESTION_TYPES);
const CHOICE_TYPES = new Set(['single', 'multi', 'visual']);

export const PREVIEW_LANGUAGES = ['html', 'svg', 'markdown', 'css', 'js', 'ts', 'tsx', 'jsx', 'vue', 'svelte', 'text'];
const RENDERABLE_LANGUAGES = new Set(['html', 'svg', 'markdown']);
const PREVIEW_EXT_LANGUAGE = {
  '.html': 'html', '.htm': 'html', '.svg': 'svg', '.md': 'markdown', '.markdown': 'markdown',
  '.css': 'css', '.js': 'js', '.mjs': 'js', '.ts': 'ts', '.tsx': 'tsx', '.jsx': 'jsx',
  '.vue': 'vue', '.svelte': 'svelte', '.json': 'text', '.txt': 'text',
};

function languageFromPath(src) {
  const ext = String(src == null ? '' : src).toLowerCase().match(/\.[a-z0-9]+$/);
  return (ext && PREVIEW_EXT_LANGUAGE[ext[0]]) || 'text';
}

function normalizePreview(input, where) {
  let obj;
  if (typeof input === 'string') obj = { code: input };
  else if (input && typeof input === 'object' && !Array.isArray(input)) obj = input;
  else throw new SpecError(`${where}.preview must be a string or an object.`);

  const language = obj.language == null ? (obj.src != null ? languageFromPath(obj.src) : 'html') : String(obj.language);
  if (!PREVIEW_LANGUAGES.includes(language)) {
    throw new SpecError(`${where}.preview.language "${language}" is invalid. Allowed: ${PREVIEW_LANGUAGES.join(', ')}.`);
  }
  if (obj.code != null && obj.src != null) {
    throw new SpecError(`${where}.preview cannot have both "code" and "src".`);
  }
  if (obj.code == null && obj.src == null) {
    throw new SpecError(`${where}.preview needs "code" or "src".`);
  }
  const renderable = RENDERABLE_LANGUAGES.has(language);
  const render = obj.render === undefined ? renderable : obj.render === true;
  if (render && !renderable) {
    throw new SpecError(`${where}.preview.language "${language}" cannot be rendered; only ${[...RENDERABLE_LANGUAGES].join(', ')} can. Set "render": false or drop it.`);
  }
  const out = { language, render };
  if (obj.code != null) out.code = String(obj.code);
  else out.src = String(obj.src);
  if (obj.title != null) out.title = String(obj.title);
  if (obj.alwaysOpen === true) out.alwaysOpen = true;
  if (obj.theme === true) out.theme = true;
  return out;
}

function normalizeOptions(input, where) {
  return input.options.map((opt, i) => {
    const value = opt && typeof opt === 'object' ? opt.value : opt;
    const text = opt && typeof opt === 'object' ? opt.label ?? opt.value : opt;
    if (value == null) throw new SpecError(`${where}.options[${i}] needs a "value".`);
    const out = { value: String(value), label: String(text) };
    if (opt && typeof opt === 'object' && opt.description != null) out.description = String(opt.description);
    if (opt && typeof opt === 'object' && opt.preview !== undefined) {
      out.preview = normalizePreview(opt.preview, `${where}.options[${i}]`);
    }
    if (input.type === 'visual') {
      // A design option can show a picture or a live preview of the design itself.
      const image = opt && typeof opt === 'object' ? opt.image : undefined;
      if (image != null) out.image = String(image);
      else if (!(out.preview && out.preview.render)) {
        throw new SpecError(`${where}.options[${i}] needs an image or a renderable preview (html, svg or markdown) for type "visual".`);
      }
    }
    return out;
  });
}

function normalizeAxis(list, where, name) {
  return list.map((item, i) => {
    const value = item && typeof item === 'object' ? item.value : item;
    const label = item && typeof item === 'object' ? item.label ?? item.value : item;
    if (value == null) throw new SpecError(`${where}.${name}[${i}] needs a "value".`);
    return { value: String(value), label: String(label) };
  });
}

function slug(value, fallback) {
  const out = String(value || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return out || fallback;
}

function normalizeShowIf(input, where, earlierIds) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new SpecError(`${where}.showIf must be an object.`);
  }
  const question = input.question == null ? '' : String(input.question);
  if (!question) throw new SpecError(`${where}.showIf.question is required.`);
  if (!earlierIds.has(question)) {
    throw new SpecError(`${where}.showIf references "${question}", which must appear earlier in the form.`);
  }
  if ('equals' in input) return { question, op: 'equals', value: input.equals };
  if ('not' in input) return { question, op: 'not_equals', value: input.not };
  if ('contains' in input) return { question, op: 'contains', value: input.contains };
  if ('in' in input) {
    if (!Array.isArray(input.in)) throw new SpecError(`${where}.showIf.in must be an array.`);
    return { question, op: 'in', value: input.in };
  }
  if ('answered' in input) return { question, op: 'answered', value: input.answered !== false };
  throw new SpecError(`${where}.showIf needs one of: equals, not, in, contains, answered.`);
}

// The agent's advice for a question: a value the user can take with one click.
function normalizeRecommended(value, q, where) {
  const options = (q.options || []).map((o) => String(o.value));
  const single = q.type === 'single' || (q.type === 'visual' && !q.multiple);
  const multiple = q.type === 'multi' || (q.type === 'visual' && q.multiple);
  if (single) {
    if (!options.includes(String(value))) throw new SpecError(`${where}.recommended "${value}" is not one of the option values.`);
    return String(value);
  }
  if (multiple) {
    const list = (Array.isArray(value) ? value : [value]).map(String);
    if (!list.length || list.some((v) => !options.includes(v))) throw new SpecError(`${where}.recommended must list option values.`);
    return list;
  }
  if (q.type === 'boolean') {
    if (typeof value !== 'boolean') throw new SpecError(`${where}.recommended must be true or false.`);
    return value;
  }
  if (q.type === 'scale' || q.type === 'number') {
    const n = Number(value);
    if (!Number.isFinite(n) || n < q.min || n > q.max) throw new SpecError(`${where}.recommended must be a number between ${q.min} and ${q.max}.`);
    return n;
  }
  if (q.type === 'text' || q.type === 'textarea') {
    if (typeof value !== 'string' || !value.trim()) throw new SpecError(`${where}.recommended must be a non-empty string.`);
    return value;
  }
  throw new SpecError(`${where}: recommended is not supported for type "${q.type}".`);
}

// Question types where the agent can (and should) usually recommend an answer.
const RECOMMENDABLE = new Set(['single', 'multi', 'visual', 'boolean', 'scale']);

export function recommendationCoverage(spec) {
  let eligible = 0;
  let withRecommendation = 0;
  for (const category of spec.categories || []) {
    for (const q of category.questions || []) {
      if (!RECOMMENDABLE.has(q.type)) continue;
      eligible++;
      if (q.recommended !== undefined) withRecommendation++;
    }
  }
  return { eligible, withRecommendation };
}

export const RECOMMEND_HINT =
  'Add "recommended" (with a one-sentence "recommendedWhy") to more questions: give your advice wherever you have a sensible default. The user relies on it and can always pick something else or answer "You decide".';

// A hint for the agent when it recommends too few answers; null when coverage is fine.
export function recommendationHint(spec) {
  const { eligible, withRecommendation } = recommendationCoverage(spec);
  return eligible >= 3 && withRecommendation / eligible < 0.6 ? RECOMMEND_HINT : null;
}

function normalizeQuestion(input, where, state) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new SpecError(`${where} must be an object.`);
  }
  if (!TYPES.has(input.type)) {
    throw new SpecError(`${where}.type "${input.type}" is invalid. Allowed: ${QUESTION_TYPES.join(', ')}.`);
  }

  const id = input.id == null ? `q${++state.count}` : String(input.id);
  if (state.seen.has(id)) throw new SpecError(`Duplicate question id "${id}".`);

  const label = input.label == null ? String(input.title || '') : String(input.label);
  if (!label) throw new SpecError(`${where}.label is required.`);

  const q = { id, type: input.type, label, required: input.required === true };
  if (input.showIf !== undefined) q.showIf = normalizeShowIf(input.showIf, where, state.seen);
  if (input.then !== undefined) {
    const t = input.then;
    if (!t || typeof t !== 'object' || Array.isArray(t)) throw new SpecError(`${where}.then must be an object.`);
    if (!Array.isArray(t.add) || t.add.length === 0) throw new SpecError(`${where}.then.add must be a non-empty array of questions.`);
    const cond = normalizeShowIf(t, `${where}.then`, new Set([...state.seen, id]));
    q.then = { question: cond.question, op: cond.op, value: cond.value, add: t.add };
  }
  const intro = input.intro !== undefined ? input.intro : input.help;
  if (intro != null) q.intro = String(intro);
  const explanation = input.explanation !== undefined ? input.explanation : input.content;
  if (explanation != null) q.explanation = String(explanation);
  if (input.placeholder != null) q.placeholder = String(input.placeholder);
  if (input.default !== undefined) q.default = input.default;

  if (CHOICE_TYPES.has(input.type)) {
    if (!Array.isArray(input.options) || input.options.length === 0) {
      throw new SpecError(`${where}.options must be a non-empty array for type "${input.type}".`);
    }
    q.options = normalizeOptions(input, where);
    q.allowOther = (input.type === 'single' || input.type === 'multi') && input.allowOther === true;
    if (input.type === 'visual') q.multiple = input.multiple === true;
  }

  if (input.type === 'rank') {
    if (!Array.isArray(input.options) || input.options.length < 2) {
      throw new SpecError(`${where}.options must have at least two entries for type "rank".`);
    }
    q.options = normalizeOptions(input, where);
  }

  if (input.type === 'matrix') {
    if (!Array.isArray(input.rows) || input.rows.length === 0) {
      throw new SpecError(`${where}.rows must be a non-empty array.`);
    }
    if (!Array.isArray(input.columns) || input.columns.length === 0) {
      throw new SpecError(`${where}.columns must be a non-empty array.`);
    }
    q.rows = normalizeAxis(input.rows, where, 'rows');
    q.columns = normalizeAxis(input.columns, where, 'columns');
  }

  if (input.type === 'number' || input.type === 'scale') {
    const fallbackMin = input.type === 'scale' ? 1 : undefined;
    const fallbackMax = input.type === 'scale' ? 5 : undefined;
    q.min = Number.isFinite(input.min) ? input.min : fallbackMin;
    q.max = Number.isFinite(input.max) ? input.max : fallbackMax;
    if (q.min === undefined || q.max === undefined) {
      throw new SpecError(`${where} of type "number" requires numeric "min" and "max".`);
    }
    if (q.min >= q.max) throw new SpecError(`${where}.min must be less than max.`);
    if (input.step !== undefined) {
      const step = Number(input.step);
      if (!Number.isFinite(step) || step <= 0) {
        throw new SpecError(`${where}.step must be a positive number.`);
      }
      q.step = step;
    } else {
      q.step = 1;
    }
    if (Array.isArray(input.scaleLabels)) q.scaleLabels = input.scaleLabels.map((s) => String(s));
  }

  if (input.type === 'file') {
    q.accept = input.accept != null ? String(input.accept) : '*/*';
    q.multiple = input.multiple === true;
    q.maxFiles = Number.isFinite(input.maxFiles) ? Math.max(1, Math.floor(input.maxFiles)) : q.multiple ? 5 : 1;
  }

  if (input.preview !== undefined) q.preview = normalizePreview(input.preview, where);

  if (input.recommended !== undefined) q.recommended = normalizeRecommended(input.recommended, q, where);
  if (input.recommendedWhy != null) {
    if (q.recommended === undefined) throw new SpecError(`${where}.recommendedWhy needs "recommended".`);
    const why = String(input.recommendedWhy);
    if (why.length > 500) throw new SpecError(`${where}.recommendedWhy must be at most 500 characters.`);
    q.recommendedWhy = why;
  }

  state.seen.add(id);
  return q;
}

function normalizeCategory(input, where, state, { requireTitle }) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new SpecError(`${where} must be an object.`);
  }
  if (requireTitle && !input.title) throw new SpecError(`${where}.title is required.`);
  if (!Array.isArray(input.questions) || input.questions.length === 0) {
    throw new SpecError(`${where} must have a non-empty "questions" array.`);
  }
  const questions = input.questions.map((q, qi) => normalizeQuestion(q, `${where}.questions[${qi}]`, state));
  const out = {
    id: String(input.id || slug(input.title, `${where.replace(/[^\w]+/g, '-')}-${state.categoryCount}`)),
    title: String(input.title || `Section ${++state.categoryCount}`),
    questions,
  };
  const intro = input.intro !== undefined ? input.intro : input.description;
  if (intro != null) out.intro = String(intro);
  if (input.preview !== undefined) out.preview = normalizePreview(input.preview, where);
  return out;
}

function categoryBaseId(input, index) {
  return String((input && input.id) || slug(input && input.title, `cat${index + 1}`));
}

export function normalizeSpec(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new SpecError('Spec must be a JSON object.');
  }

  let categories;
  if (Array.isArray(input.categories)) {
    categories = input.categories;
  } else if (Array.isArray(input.questions)) {
    categories = [{ id: 'default', title: input.title || 'Questions', questions: input.questions }];
  } else {
    throw new SpecError('Spec must contain a "categories" array or a flat "questions" array.');
  }
  if (categories.length === 0) throw new SpecError('Spec has no categories.');

  const rawSettings = input.settings && typeof input.settings === 'object' ? input.settings : {};
  const settings = {
    pageSize: Number.isFinite(rawSettings.pageSize) ? Math.max(1, Math.floor(rawSettings.pageSize)) : 5,
    theme: rawSettings.theme === 'light' || rawSettings.theme === 'dark' ? rawSettings.theme : 'auto',
    scaleStyle: rawSettings.scaleStyle === 'slider' ? 'slider' : 'buttons',
    autoAdvance: rawSettings.autoAdvance === true,
    allowDelegate: rawSettings.allowDelegate !== false,
  };
  // Without explicit labels the form uses its own words in the form language.
  if (rawSettings.submitLabel != null) settings.submitLabel = String(rawSettings.submitLabel);
  if (rawSettings.finishLabel != null) settings.finishLabel = String(rawSettings.finishLabel);
  if (rawSettings.locale != null) {
    if (typeof rawSettings.locale !== 'string' || !rawSettings.locale.trim() || rawSettings.locale.length > 40) {
      throw new SpecError('settings.locale must be a language name or tag, e.g. "nl" or "Nederlands".');
    }
    settings.locale = rawSettings.locale.trim();
  }

  const state = { seen: new Set(), count: 0, categoryCount: 0 };
  const categoryIds = new Set();
  const outCategories = categories.map((cat, ci) => {
    const where = `categories[${ci}]`;
    const out = normalizeCategory(cat, where, state, { requireTitle: true });
    if (categoryIds.has(out.id)) out.id = `${out.id}-${ci + 1}`;
    categoryIds.add(out.id);
    return out;
  });

  return {
    version: 1,
    title: input.title != null ? String(input.title) : 'Brainstorm',
    ...(input.intro != null ? { intro: String(input.intro) } : {}),
    settings,
    categories: outCategories,
  };
}

export function normalizeFragment(spec, fragment) {
  let rawCategories;
  if (Array.isArray(fragment)) {
    rawCategories = [{ title: 'Follow-up questions', questions: fragment }];
  } else if (fragment && Array.isArray(fragment.categories)) {
    rawCategories = fragment.categories;
  } else if (fragment && Array.isArray(fragment.questions)) {
    rawCategories = [{ title: fragment.title || 'Follow-up questions', questions: fragment.questions }];
  } else {
    throw new SpecError('Fragment must be an array of questions or an object with "categories" or "questions".');
  }
  if (rawCategories.length === 0) throw new SpecError('Fragment has no questions.');

  const state = {
    seen: collectIds(spec),
    count: allQuestions(spec).length,
    categoryCount: spec.categories.length,
  };
  const categoryIds = new Set(spec.categories.map((c) => c.id));

  return rawCategories.map((cat, ci) => {
    const where = `fragment.categories[${ci}]`;
    const out = normalizeCategory(cat, where, state, { requireTitle: ci === 0 ? false : true });
    if (categoryIds.has(out.id)) out.id = `${out.id}-${Date.now().toString(36)}`;
    categoryIds.add(out.id);
    return out;
  });
}

export function appendFragment(spec, fragment) {
  const categories = normalizeFragment(spec, fragment);
  return { ...spec, categories: [...spec.categories, ...categories] };
}

export function collectIds(spec) {
  const ids = new Set();
  for (const cat of spec.categories) for (const q of cat.questions) ids.add(q.id);
  return ids;
}

export const SPEC_SCHEMA = {
  $schema: 'http://json-schema.org/draft-07/schema#',
  title: 'Brainstormform questions',
  type: 'object',
  properties: {
    version: { const: 1 },
    title: { type: 'string' },
    intro: { type: 'string' },
    settings: {
      type: 'object',
      properties: {
        pageSize: { type: 'integer', minimum: 1, default: 5 },
        theme: { enum: ['auto', 'light', 'dark'], default: 'auto' },
        submitLabel: { type: 'string' },
        finishLabel: { type: 'string' },
        locale: { type: 'string', description: 'Language of the form buttons and labels, e.g. "nl"; defaults to the profile language' },
        scaleStyle: { enum: ['buttons', 'slider'], default: 'buttons' },
        autoAdvance: { type: 'boolean', default: false },
        allowDelegate: { type: 'boolean', default: true, description: 'Show a "You decide" choice on every question' },
      },
      additionalProperties: false,
    },
    categories: {
      type: 'array',
      minItems: 1,
      items: {
        type: 'object',
        required: ['title', 'questions'],
        properties: {
          id: { type: 'string' },
          title: { type: 'string' },
          intro: { type: 'string', description: 'Markdown, shown under the heading' },
          description: { type: 'string', description: 'Alias for intro' },
          preview: { $ref: '#/definitions/preview' },
          questions: { type: 'array', minItems: 1, items: { $ref: '#/definitions/question' } },
        },
      },
    },
  },
  definitions: {
    preview: {
      type: 'object',
      description: 'A code/design example shown as a View example button or inline; question, category or option level',
      properties: {
        language: { enum: PREVIEW_LANGUAGES },
        title: { type: 'string', description: 'Button/tab label' },
        code: { type: 'string', description: 'Inline source' },
        src: { type: 'string', description: 'Path to a local source file, relative to the ask dir' },
        render: { type: 'boolean', description: 'Show a live preview; only html, svg and markdown can render' },
        alwaysOpen: { type: 'boolean', description: 'Show the preview inline instead of behind a button' },
        theme: { type: 'boolean', description: 'Follow the form dark/light mode in the preview' },
      },
    },
    question: {
      type: 'object',
      required: ['type', 'label'],
      properties: {
        id: { type: 'string' },
        type: { enum: QUESTION_TYPES },
        label: { type: 'string' },
        intro: { type: 'string', description: 'Markdown help text' },
        explanation: { type: 'string', description: 'Markdown context shown with the question, including links, images, pipe tables and fenced code' },
        recommended: { description: 'Your advised answer: an option value (array for multi), true/false, a number or a text. Matching options are badged and preselected unless a saved answer, Skip, You decide or default takes precedence. Other inputs offer "Use recommended".' },
        recommendedWhy: { type: 'string', maxLength: 500, description: 'One plain sentence: why you recommend it' },
        content: { type: 'string', description: 'Alias for explanation' },
        preview: { $ref: '#/definitions/preview' },
        required: { type: 'boolean', default: false },
        placeholder: { type: 'string' },
        default: {},
        showIf: {
          type: 'object',
          description: 'Show only when an earlier answer matches',
          properties: {
            question: { type: 'string' },
            equals: {},
            not: {},
            in: { type: 'array' },
            contains: {},
            answered: { type: 'boolean' },
          },
          required: ['question'],
        },
        then: {
          type: 'object',
          description: 'Append follow-up questions when an earlier answer matches',
          properties: {
            question: { type: 'string' },
            equals: {},
            not: {},
            in: { type: 'array' },
            contains: {},
            answered: { type: 'boolean' },
            add: { type: 'array', items: { $ref: '#/definitions/question' } },
          },
          required: ['question', 'add'],
        },
        options: {
          type: 'array',
          items: {
            type: 'object',
            required: ['value'],
            properties: {
              value: {},
              label: { type: 'string' },
              description: { type: 'string' },
              image: { type: 'string', description: 'visual only: https URL or local file path; or give a renderable preview instead' },
              preview: { $ref: '#/definitions/preview' },
            },
          },
        },
        allowOther: { type: 'boolean' },
        multiple: { type: 'boolean' },
        rows: { type: 'array', description: 'matrix only: row axis [{ value, label }]' },
        columns: { type: 'array', description: 'matrix only: column axis [{ value, label }]' },
        min: { type: 'number' },
        max: { type: 'number' },
        step: { type: 'number' },
        scaleLabels: { type: 'array', items: { type: 'string' } },
        accept: { type: 'string' },
        maxFiles: { type: 'integer' },
      },
    },
  },
};

const EXAMPLE = {
  title: 'Project kickoff brainstorm',
  intro: 'A few questions to nail down scope. The form saves as you type.',
  settings: { pageSize: 4 },
  categories: [
    {
      title: 'Scope',
      intro: 'What are we actually building, and how big is it?',
      questions: [
        {
          id: 'goal',
          type: 'textarea',
          label: 'What is the primary goal?',
          intro: 'One or two sentences is plenty.',
          required: true,
        },
        {
          id: 'platforms',
          type: 'multi',
          label: 'Which platforms must we support?',
          options: [
            { value: 'web', label: 'Web' },
            { value: 'ios', label: 'iOS' },
            { value: 'android', label: 'Android' },
          ],
          allowOther: true,
        },
        {
          id: 'appstore',
          type: 'text',
          label: 'Which app store account should we ship under?',
          showIf: { question: 'platforms', contains: 'ios' },
        },
        {
          id: 'urgency',
          type: 'scale',
          label: 'How urgent is this?',
          min: 1,
          max: 5,
          scaleLabels: ['Whenever', 'Very urgent'],
        },
      ],
    },
    {
      title: 'Design',
      questions: [
        {
          id: 'mood',
          type: 'visual',
          label: 'Pick a visual direction',
          preview: {
            language: 'html',
            title: 'Hero mockup',
            code: '<section style="padding:40px;font-family:system-ui"><h1>Ship it</h1></section>',
          },
          options: [
            { value: 'minimal', label: 'Minimal', image: 'https://placehold.co/320x200?text=Minimal' },
            {
              value: 'bold',
              label: 'Bold',
              image: 'https://placehold.co/320x200?text=Bold',
              preview: { language: 'ts', render: false, code: 'type Mood = "bold";' },
            },
          ],
        },
        {
          id: 'notes',
          type: 'textarea',
          label: 'Anything else?',
          intro: 'Links are welcome, e.g. [our brand guide](https://example.com).',
        },
      ],
    },
  ],
};

export function schemaText() {
  return JSON.stringify(SPEC_SCHEMA, null, 2);
}

export function guideText() {
  return `# Brainstormform — question format

Ask a user unlimited questions through a local web form, live.

## Commands

  brainstormform ask questions.json --open        # start a form, prints {sessionId,url}
  brainstormform progress <id>                    # current draft answers + status
  brainstormform progress <id> --since 4          # answers + which ids changed since progressRevision 4
  brainstormform add <id> more-questions.json     # append questions to a live form
  brainstormform wait <id> --timeout 600          # block until the user presses Finish

Use --format json|md on wait/get/progress/export for a compact id->value map or
a Markdown summary. ask --from <id> seeds defaults from a past session; ask
--preset discovery loads a bundled question bank; resume <id> restarts a session.

MCP tools: ask_questions, read_answers, add_questions, wait_for_answers.
The full format is also served as the brainstormform://guide resource.

## Spec format

Top level: title, intro (Markdown), settings { pageSize, theme, submitLabel,
finishLabel, scaleStyle, autoAdvance, locale, allowDelegate }, and either
categories: [{ title, intro?, questions: [...] }] or a flat questions: [...].

Question:
- type: one of ${QUESTION_TYPES.join(', ')}
- label (required), id (auto q1..qN), required?
- intro (Markdown, short help), explanation (Markdown context block with links
  and images, e.g. ![diagram](https://…/d.png) or a local file under the ask dir).
  Block Markdown supports pipe tables and fenced code in intros, explanations
  and Markdown previews.
- preview: a code or design example. { language, code | src, render?, title?,
  alwaysOpen?, theme? }. Attach it to a question, a category, or a single option.
  Only html, svg and markdown render live; css/js/ts/tsx/jsx/vue/svelte/text show
  as highlighted code (setting render:true on those is an error). The user gets a
  "View example" button that opens a Preview/Code pop-up with a Desktop/Tablet/
  Mobile toggle; alwaysOpen shows it inline instead. theme:true makes the preview
  follow the form's dark/light mode. src is a local file path like images.
- showIf: { question, equals | not | in | contains | answered } to show conditionally
- then: { question, equals | not | in | contains | answered, add: [...] } appends
  follow-up questions to the live form the moment the condition first matches
- single/multi: options [{ value, label?, description? }], allowOther?
- visual: options [{ value, label?, description?, image | preview }] where image is an https URL or
  local path; an option with a renderable preview (html/svg/markdown) and no image shows a live
  thumbnail of the design, so the user can compare designs side by side
- number/scale: min, max, step?, scaleLabels?
- file: accept?, multiple?, maxFiles?
- matrix: rows + columns, each [{ value, label? }] or plain strings; answer is { row: column }
- rank: options [{ value, label? }] (at least two); answer is the ordered value array
- text/textarea: placeholder?
- recommended + recommendedWhy: your advice. Give it on nearly every single,
  multi, visual, boolean and scale question where a sensible default exists:
  recommended is an option value (an array for multi), true/false, a number in
  range, or a text. Write one sentence for recommendedWhy. Matching option
  buttons and choices are badged and preselected unless a saved answer, Skip,
  You decide or explicit default takes precedence. Users can edit the selection
  before confirming. Other inputs offer "Use recommended" beside the field.

Every question also has a **You decide** choice (settings.allowDelegate:false
turns it off). The ids the user left to you come back in "delegated": pick a
sensible answer for each, then tell the user what you chose and why.

Every question also accepts a free-text **note** from the user, returned in
"notes" keyed by question id. Encourage the user to add one when none of the
options quite fits or they want to qualify an answer.

"add" appends new questions to a running form. Existing questions cannot be changed.

## Example

${JSON.stringify(EXAMPLE, null, 2)}

## Answers output

{
  "sessionId": "...", "submittedAt": "ISO", "durationMs": 12345,
  "answers": {
    "goal":      { "type": "textarea", "value": "Ship v1" },
    "platforms": { "type": "multi", "value": ["web","ios"], "other": "desktop" },
    "urgency":   { "type": "scale", "value": 4 }
  },
  "notes": { "urgency": "urgent, but not at the cost of quality" },
  "skipped": ["notes"],
  "unanswered": [],
  "hidden": ["appstore"]
}

Add --format json for a compact { answers: { id: value }, notes? } map, or
--format md for a Markdown summary.
`;
}

export function exampleSpec() {
  return JSON.parse(JSON.stringify(EXAMPLE));
}

export const EXPERIENCE_LEVELS = ['new', 'learning', 'professional', 'senior', 'expert'];
export const LANGUAGE_LEVELS = ['plain', 'standard', 'technical'];
export const DETAIL_LEVELS = ['brief', 'normal', 'detailed'];

const PROFILE_TEXT_FIELDS = ['name', 'role', 'background', 'language', 'notes'];

export function normalizeProfile(input, { now = new Date() } = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new SpecError('Profile must be a JSON object.');
  }
  const out = { version: 1 };
  for (const field of PROFILE_TEXT_FIELDS) {
    if (input[field] == null) continue;
    const text = String(input[field]).trim();
    if (text) out[field] = text;
  }
  const pick = (field, allowed) => {
    if (input[field] == null || input[field] === '') return;
    const value = String(input[field]);
    if (!allowed.includes(value)) throw new SpecError(`Profile.${field} "${value}" is invalid. Allowed: ${allowed.join(', ')}.`);
    out[field] = value;
  };
  pick('experience', EXPERIENCE_LEVELS);
  pick('languageLevel', LANGUAGE_LEVELS);
  pick('detail', DETAIL_LEVELS);
  if (input.examples !== undefined) {
    if (typeof input.examples !== 'boolean') throw new SpecError('Profile.examples must be a boolean.');
    out.examples = input.examples;
  }
  out.updatedAt = typeof input.updatedAt === 'string' && input.updatedAt ? input.updatedAt : now.toISOString();
  return out;
}

export function profileSummary(profile) {
  if (!profile) return { configured: false };
  const parts = [];
  if (profile.experience) parts.push(`Experience: ${profile.experience}.`);
  if (profile.languageLevel) parts.push(`Use ${profile.languageLevel} language.`);
  if (profile.detail) parts.push(`Detail: ${profile.detail}.`);
  if (profile.examples) parts.push('Include examples.');
  if (profile.language) parts.push(`Language: ${profile.language}.`);
  if (profile.background) parts.push(`Background: ${profile.background}`);
  return {
    configured: true,
    name: profile.name,
    role: profile.role,
    experience: profile.experience,
    language: profile.language,
    languageLevel: profile.languageLevel,
    detail: profile.detail,
    examples: profile.examples,
    summary: parts.join(' ').trim(),
  };
}

export const PROFILE_QUESTION_IDS = ['name', 'role', 'experience', 'background', 'language', 'languageLevel', 'detail', 'examples', 'notes'];

export function profileFromAnswers(record, { now } = {}) {
  const answers = (record && record.answers) || {};
  const notes = (record && record.notes) || {};
  const picked = {};
  for (const id of PROFILE_QUESTION_IDS) {
    const entry = answers[id];
    if (entry === undefined) continue;
    picked[id] = entry && typeof entry === 'object' && !Array.isArray(entry) && 'type' in entry ? entry.value : entry;
  }
  const extra = [];
  for (const id of PROFILE_QUESTION_IDS) {
    if (id === 'notes') continue;
    const text = notes[id] == null ? '' : String(notes[id]).trim();
    if (text) extra.push(`${id}: ${text}`);
  }
  if (extra.length) picked.notes = [picked.notes, extra.join('\n')].filter(Boolean).join('\n');
  return normalizeProfile(picked, { now });
}

export function seedDefaults(spec, answers) {
  const byId = new Map();
  for (const [id, entry] of Object.entries(answers || {})) {
    const value = entry && typeof entry === 'object' && !Array.isArray(entry) && 'type' in entry ? entry.value : entry;
    if (value !== undefined && value !== null && value !== '') byId.set(id, value);
  }
  const out = JSON.parse(JSON.stringify(spec));
  for (const q of out.categories.flatMap((c) => c.questions)) if (byId.has(q.id)) q.default = byId.get(q.id);
  return out;
}
