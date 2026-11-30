import { renderMarkdown } from './render.mjs';

// Builds the HTML documents for live code/design previews. They are served with
// PREVIEW_CSP into a sandboxed iframe (opaque origin), so a snippet can never
// reach the form or its data. Each document reports its height to the parent
// with a `bf-preview-size` message, so the form can size and scale the frame.

export const PREVIEW_CSP =
  "sandbox allow-scripts; default-src 'none'; img-src https: data:; media-src https: data:; " +
  "style-src 'unsafe-inline' https:; font-src https: data:; script-src 'unsafe-inline' https:; " +
  "connect-src https:; base-uri 'none'; form-action 'none'";

export const RESIZE_MESSAGE = 'bf-preview-size';

const VIEWPORT = '<meta name="viewport" content="width=device-width, initial-scale=1">';
const TAILWIND = '<script src="https://cdn.tailwindcss.com"></script>';

const RESIZE_SCRIPT =
  '<script>(function(){function post(){try{var d=document.documentElement,b=document.body;' +
  'var h=Math.ceil(Math.max(d.getBoundingClientRect().height,b?b.scrollHeight:0));' +
  "parent.postMessage({type:'" + RESIZE_MESSAGE + "',height:h},'*')}catch(e){}}" +
  "document.addEventListener('DOMContentLoaded',function(){post();if(window.ResizeObserver){var o=new ResizeObserver(post);" +
  'o.observe(document.documentElement);if(document.body)o.observe(document.body)}});' +
  "addEventListener('load',post);setTimeout(post,400)})()</script>";

const FONT = 'ui-sans-serif,system-ui,-apple-system,"Segoe UI",Roboto,Inter,Helvetica,Arial,sans-serif';

// Shared colour tokens; the dark set is used when the preview follows a dark form.
const LIGHT_VARS = '--bf-bg:#ffffff;--bf-text:#14161d;--bf-muted:#5b6275;--bf-border:#e3e6ee;--bf-accent:#4f46e5;--bf-soft:#f4f5fa';
const DARK_VARS = 'color-scheme:dark;--bf-bg:#0c0e14;--bf-text:#edf0f7;--bf-muted:#98a1b6;--bf-border:#2a3142;--bf-accent:#8b8bf5;--bf-soft:#161a24';

// Body defaults for every fragment.
const BODY_CSS =
  '*,*::before,*::after{box-sizing:border-box}' +
  `body{margin:0;padding:24px;font:16px/1.6 ${FONT};color:var(--bf-text);background:var(--bf-bg);-webkit-font-smoothing:antialiased}` +
  'img,svg,video{max-width:100%;height:auto}';

// A classless modern look for plain-HTML fragments and Markdown, so an example
// without any styling still reads well.
const ELEMENT_CSS =
  'h1,h2,h3,h4{line-height:1.2;letter-spacing:-.02em;margin:0 0 .5em}h1{font-size:2rem}h2{font-size:1.5rem}h3{font-size:1.2rem}h4{font-size:1rem}' +
  'p,ul,ol,table,pre,blockquote,figure{margin:0 0 1em}a{color:var(--bf-accent)}' +
  'button,input,select,textarea{font:inherit}' +
  'button{cursor:pointer;padding:.55em 1.1em;border-radius:10px;border:1px solid var(--bf-accent);background:var(--bf-accent);color:#fff;font-weight:600}' +
  'input,select,textarea{padding:.55em .75em;border-radius:10px;border:1px solid var(--bf-border);background:var(--bf-bg);color:inherit}' +
  'table{border-collapse:collapse;width:100%}th,td{padding:.55em .75em;border-bottom:1px solid var(--bf-border);text-align:left}' +
  'code,pre{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:.9em}' +
  'pre{padding:1em;border-radius:10px;background:var(--bf-soft);overflow:auto}' +
  'blockquote{padding-left:1em;border-left:3px solid var(--bf-border);color:var(--bf-muted)}' +
  'hr{border:0;border-top:1px solid var(--bf-border);margin:1.5em 0}';

function baseStyle({ dark, elements, extra = '' }) {
  return `<style data-bf-base>:root{${dark ? DARK_VARS : LIGHT_VARS}}${BODY_CSS}${elements ? ELEMENT_CSS : ''}${extra}</style>`;
}

const usesClasses = (code) => /\sclass\s*=/i.test(code);
const hasTailwind = (code) => /cdn\.tailwindcss\.com/i.test(code);
const hasViewport = (code) => /<meta[^>]+name\s*=\s*["']?viewport/i.test(code);

function wrap(head, body) {
  return '<!doctype html><html><head><meta charset="utf-8">' + VIEWPORT + head + RESIZE_SCRIPT + '</head><body>' + body + '</body></html>';
}

// Insert `inject` at the start of the document head, creating a head when the
// document has none (right after <html…>, else after the doctype).
function injectHead(code, inject) {
  if (/<head[\s>]/i.test(code)) return code.replace(/<head(\s[^>]*)?>/i, (m) => m + inject);
  if (/<html[\s>]/i.test(code)) return code.replace(/<html(\s[^>]*)?>/i, (m) => m + '<head>' + inject + '</head>');
  if (/<!doctype[^>]*>/i.test(code)) return code.replace(/<!doctype[^>]*>/i, (m) => m + '<head>' + inject + '</head>');
  return '<head>' + inject + '</head>' + code;
}

export function previewDoc(language, code, { dark = false } = {}) {
  const source = String(code == null ? '' : code);
  if (language === 'svg') {
    return wrap(baseStyle({ dark, elements: false, extra: 'body{padding:16px;display:grid;place-items:center}' }), source);
  }
  if (language === 'markdown') {
    return wrap(baseStyle({ dark, elements: true, extra:
      '.md-table{overflow-x:auto;margin:0 0 1em}.md-table table{margin:0}' +
      '.md-table th{background:var(--bf-soft)}.md-table th,.md-table td{vertical-align:top;min-width:7rem}' +
      '.md-table .md-center{text-align:center}.md-table .md-right{text-align:right}',
    }), renderMarkdown(source));
  }
  if (/<html[\s>]|<!doctype/i.test(source)) {
    // A full document owns its look: only add what makes it render and size well.
    const inject =
      (hasViewport(source) ? '' : VIEWPORT) +
      '<style>*,*::before,*::after{box-sizing:border-box}' + (dark ? ':root{color-scheme:dark}' : '') + '</style>' +
      (usesClasses(source) && !hasTailwind(source) ? TAILWIND : '') +
      RESIZE_SCRIPT;
    return injectHead(source, inject);
  }
  // A fragment styled with utility classes gets Tailwind (with its own reset);
  // a plain-HTML fragment gets the classless base styles instead.
  if (usesClasses(source)) {
    return wrap(baseStyle({ dark, elements: false }) + (hasTailwind(source) ? '' : TAILWIND), source);
  }
  return wrap(baseStyle({ dark, elements: true }), source);
}
