# Brainstormform 0.7 — Reliable delivery, better examples, polished UI, new features

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.
> First execution step: copy this file to `docs/superpowers/plans/2026-11-29-brainstormform-0.7.md` and commit it.

**Goal:** Make sure the agent always gets the answers (also in Codex), make code/design examples render properly, polish the glass UI for every screen size, and add four features: recommended answers + "You decide", design compare, question count + time estimate, and a form in the user's language.

**Architecture:** The MCP server stops handling requests one at a time and supports cancel and progress. Sessions keep their answers for 24 h instead of being deleted the moment one process reads them. Preview building moves to its own module that injects a viewport, base styles and a resize script; the UI scales previews from real device widths. UI text moves to a shared pure `i18n.mjs`.

**Tech Stack:** Node ≥18.17, zero runtime dependencies, no build step, `node --test`, plain HTML/CSS/ES modules in the browser.

**Spec:** No separate spec file. The requirements are the user's request and answers, captured in "Context" below.

## Context

The user reported:
1. The background looks like a repeating image or pattern.
2. Code/design examples are not always shown properly.
3. Sometimes the agent does not get the answers after the user submits.
4. Codex never detects the submit; Claude Code does.
5. "Find what else can be improved." The user chose: Recommended + You decide (the agent must give a recommended answer as often as possible), Design compare, Count and time, Form in your language. UI direction: keep and polish the modern glass-panel look; very modern, clean, responsive on all screens including mobile.

Root causes found (verified in code):
- **Background** — `src/ui.html:25-29`: the radial gradient sits on `body`, which has `height:100%`. The canvas takes the body background and tiles it every viewport height on long pages → a repeating glow band.
- **Lost answers / Codex** — `src/mcp.mjs:339-363` runs requests one after another (`chain = chain.then`). A blocking `wait_for_answers` (default 600 s, `src/mcp.mjs:232-243`) blocks every later call. Codex has no `tool_timeout_sec` (default 60 s; `~/.codex/config.toml` entry written by `mergeCodexToml`, `src/agents.mjs:35-55`), so its call times out, and every retry queues behind the old wait. When the user submits, the orphan wait returns answers to a dead request and `finish()` → `stopSession()` (`src/session.mjs:308-320`) **deletes the session**. A later `read_answers` says "Unknown session".
- `notifications/cancelled` is ignored, and the server sends no progress notifications. `SKILL.md:117` says MCP gives notifications; Codex does not act on them.
- Idle shutdown (`src/server.mjs:702-715`, 1 h) also deletes the session directory, submitted answers included.
- `src/ui.js:417-438`: submit has no retry; a retry after a lost response gets HTTP 409 and shows "Could not submit" although the answers are saved. The done screen says "Your agent has received the answers" before any agent read them (`src/ui.js:470-481`).
- **Examples** — `src/server.mjs:74-102`: fragments get `body{padding:16px;background:#fff}` but no viewport meta; full documents without `<head>` get the helpers before `<html>` (invalid); SVG uses `min-height:100vh`. Inline previews are fixed at `height:320px` (`src/ui.html:183`). The modal "Desktop" view is only ~930 px wide, so Tailwind `lg:` (1024 px) layouts render as tablet layouts. `visual` options require an `image`, so designs cannot be compared side by side.

## Global Constraints

- Zero runtime dependencies. No build step. Node `>=18.17`.
- `src/render.mjs` and the new `src/i18n.mjs` are shared by browser and Node: no DOM and no Node APIs in them.
- `src/ui.html` + `src/ui.js` are the whole front end; shared modules load via `base + '/app/<file>.mjs'`.
- Tests: `npm test` (Node built-in runner). Every non-trivial logic change gets a test.
- Update `docs/` and `CHANGELOG.md` when behaviour or the spec changes; do it inside the task that changes it.
- Do not commit `brainstormform-*/`, `.brainstormform/`, `*.tgz`.
- Answers go to the agent in English field names; only UI chrome is translated.
- End every commit message with the session attribution lines.
- Never run `pkill chromium`; stop headless Playwright with `pkill -f 'user-data-dir=/tmp/playwright'`. Stop every server you start.

## Review Focus

1. **User submits while no agent call is waiting** (Codex ended its turn) and the agent reads hours later → answers are still there for 24 h. Test: Task 1 `get after idle shutdown still returns answers`.
2. **Submit response lost on the network, user presses again** → the form shows success, not an error. Test: Task 3 `repeat submit returns 200 alreadySubmitted`.
3. **A Codex wait timed out and the agent calls again** → the new call answers at once, not queued behind the old wait. Test: Task 2 `read_answers resolves while a wait blocks`.
4. **Full HTML preview without `<head>`, or with its own viewport** → valid markup, no duplicate meta. Test: Task 6 `document without head` and `existing viewport not duplicated`.
5. **Agent config with a stale Node path after a Node upgrade** (mise paths contain the version) → `doctor` flags it. Test: Task 4 `codexEntryIssues reports a missing path`.

## File Structure

| File | Change |
| --- | --- |
| `src/session.mjs` | `closeSession`, `pruneSessions`, `waitForAnswers` gets `signal`/`onTick` |
| `src/mcp.mjs` | concurrent requests, cancel, progress, Codex wait cap, `next` hints |
| `src/server.mjs` | idempotent submit, `/api/delivered`, no delete on shutdown, serve `i18n.mjs`, `locale` in `/api/questions`, use `preview.mjs` |
| `src/preview.mjs` (new) | `PREVIEW_CSP`, `previewDoc()` — moved out of server.mjs and fixed |
| `src/i18n.mjs` (new) | `STRINGS`, `resolveLocale()`, `t()` — shared, pure |
| `src/render.mjs` | `estimateSeconds()`, delegated in formats, highlight fixes |
| `src/schema.mjs` | `recommended`, `recommendedWhy`, `settings.allowDelegate`, `settings.locale`, visual option with preview, `recommendationCoverage()` |
| `src/agents.mjs` | Codex block with `tool_timeout_sec` + `--max-wait`; `codexEntryIssues()` |
| `src/doctor.mjs`, `src/cli.mjs` | doctor checks; `mcp --max-wait`; `deliver` uses `closeSession` |
| `src/ui.js`, `src/ui.html` | retry/done status, preview scaling, glass polish, i18n, features |
| `skills/brainstormform/SKILL.md` | per-agent waiting rules, recommended answers, design-example checklist |
| `test/mcp.test.mjs`, `test/preview.test.mjs`, `test/i18n.test.mjs` (new) | new tests |
| `examples/design-compare.json` (new) | three HTML designs for compare and manual checks |

---

## Phase 1 — The agent always gets the answers

### Task 1: Keep answers after delivery (non-destructive close + 24 h retention)

**Files:**
- Modify: `src/session.mjs` (`stopSession` at 308-320, `createSession`, `listSessions`)
- Modify: `src/server.mjs:702-715` (`shutdown`), add `/api/delivered` route
- Modify: `src/mcp.mjs:95-106` (`finish`), `src/cli.mjs:68-90` (`deliver`)
- Test: `test/smoke.test.mjs`

**Interfaces:**
- Produces: `closeSession(id: string): Promise<void>` — writes `meta.deliveredAt` (ISO), POSTs `meta.url + '/api/delivered'` (1 s timeout), falls back to `SIGTERM`; **never deletes files**.
- Produces: `pruneSessions({ maxAgeMs = 86400000, now = Date.now() } = {}): Promise<string[]>` — removes session dirs whose server pid is dead and whose `meta.json` mtime is older than `maxAgeMs`; returns removed ids.
- Produces: server route `POST /s/<token>/api/delivered` → `200 {ok:true}`, broadcasts SSE `delivered`, shuts down after 1500 ms.
- `stopSession` stays destructive (used only by the explicit `stop` command).

- [ ] **Step 1: Write failing tests**

```js
test('closeSession stops the server but keeps answers.json', async () => {
  // create session + startServer-like daemon via startDetachedServer, POST submit
  await closeSession(id);
  assert.ok(await readJson(path.join(sessionDir(id), 'answers.json'), null));
  assert.ok((await readJson(path.join(sessionDir(id), 'meta.json'))).deliveredAt);
});
test('get after idle shutdown still returns answers', async () => {
  // startDetachedServer(id, { idleTimeout: 1 }); submit; wait 2.5 s
  const { answers } = await waitForAnswers(id, { timeoutMs: 0 });
  assert.equal(answers.answers.a.value, 'x');
});
test('pruneSessions removes only old dead sessions', async () => {
  // two sessions, set meta.json mtime of one to now-25h via fsp.utimes
  assert.deepEqual(await pruneSessions({ maxAgeMs: 86400000 }), [oldId]);
});
test('delivered route broadcasts and stops the server', async () => {
  // open /api/events, POST /api/delivered, expect an 'event: delivered' chunk
});
```

- [ ] **Step 2: Run** `node --test test/smoke.test.mjs` — expected FAIL (`closeSession is not a function`).
- [ ] **Step 3: Implement.**
  - `shutdown()` in `runDaemon` no longer calls `fsp.rm`.
  - `finish()` (mcp) and `deliver()` (cli) call `closeSession` instead of `stopSession`.
  - `callRead` (mcp) and `get`/`progress` (cli) also call `closeSession` when `answers.json` exists and `meta.deliveredAt` is not set. A read of the final answers counts as delivery.
  - `createSession` calls `pruneSessions()` without awaiting it (catch and ignore errors).
  - Update the existing tests that expect the dir to be gone after `wait`.
- [ ] **Step 4: Run** `npm test` — expected PASS.
- [ ] **Step 5: Docs.** `docs/live-sessions.md`: "Answers stay readable for 24 h after submit; `get`/`read_answers` work after Finish." `docs/cli.md`: same note on `get`, `stop` still deletes.
- [ ] **Step 6: Commit** `fix(session): keep answers after delivery and prune after 24 h`

### Task 2: MCP server — parallel requests, cancel, progress, Codex wait cap, next-step hints

**Files:**
- Modify: `src/mcp.mjs` (`runMcp` 337-371, `handle`, `callAsk` 157-184, `callWait` 232-243, `initialize` instructions)
- Modify: `src/session.mjs:150-190` (`waitForAnswers`)
- Modify: `src/cli.mjs:545-548` (`mcp --max-wait <s>`)
- Test: `test/mcp.test.mjs` (new; move the MCP test from smoke into it)

**Interfaces:**
- Produces: `waitForAnswers(id, { timeoutMs, pollMs, signal?: AbortSignal, onTick?: (elapsedMs, meta) => void })` → adds `error: 'cancelled'` when `signal` aborts.
- Produces: `handle(msg, ctx = {})`, `ctx = { signal?: AbortSignal, progress?: (value: number, message: string) => void }`. Existing `handle(msg)` calls keep working.
- Produces: `runMcp({ maxWait?: number })`; `export function waitCap(clientName: string|undefined, maxWait: number|undefined): number` — returns `maxWait` when set, `50` when `/codex/i.test(clientName)`, else `Infinity`.
- Wait result when still open: `{ status:'open', sessionId, url, answered, total, next: 'The user has not pressed Finish yet. Call wait_for_answers again with the same sessionId. Do not end your turn.' }`.
- `ask_questions` result adds `next: 'Give the user the url. Then call wait_for_answers({ sessionId }) and repeat it until it returns the answers.'`.

- [ ] **Step 1: Write failing tests** in `test/mcp.test.mjs`

```js
test('waitCap caps Codex at 50 s unless --max-wait is set', () => {
  assert.equal(waitCap('codex-mcp-client', undefined), 50);
  assert.equal(waitCap('codex-mcp-client', 1700), 1700);
  assert.equal(waitCap('claude-code', undefined), Infinity);
});
test('read_answers resolves while a wait blocks', async () => {
  // spawn `node bin/brainstormform mcp`, send initialize, ask_questions(open:false),
  // send wait_for_answers id 10 (timeoutSeconds 30), then read_answers id 11
  // expect the response for id 11 within 2 s, before id 10
});
test('notifications/cancelled aborts a wait and sends no response', async () => {
  // send wait id 20, then {method:'notifications/cancelled', params:{requestId:20}}
  // the session dir still exists; no message with id 20 arrives within 1.5 s
});
test('wait sends progress when a progressToken is given', async () => {
  // params._meta.progressToken = 'p1'; set BRAINSTORMFORM_PROGRESS_MS=200 in the child env
  // expect a notifications/progress with progressToken 'p1' and increasing progress
});
test('open wait result tells the agent to call again', async () => {
  // wait_for_answers({ sessionId, timeoutSeconds: 0 }) → JSON with status 'open' and next containing 'Call wait_for_answers again'
});
```

- [ ] **Step 2: Run** `node --test test/mcp.test.mjs` — expected FAIL.
- [ ] **Step 3: Implement.**
  - `runMcp`: start each message's `handle` at once (no shared chain). Keep `inflight: Map<id, AbortController>`. On `notifications/cancelled`, abort `params.requestId`. Skip the response of an aborted request. Batches: `Promise.all`, then one array response.
  - On `initialize`, store `params.clientInfo?.name` in module state.
  - `callWait`/`callAsk`: `timeout = Math.min(requested ?? 600, waitCap(clientName, maxWait))`. Pass `signal`. If `ctx.progress` exists, `onTick` sends progress every `BRAINSTORMFORM_PROGRESS_MS` (default 15000) with `progress = elapsed seconds`, `message = 'Waiting for the user: <answered> of <total> answered'`.
  - Send progress as `{method:'notifications/progress', params:{progressToken, progress, message}}` only when `params._meta.progressToken` exists.
  - Update the `initialize` instructions and the `wait_for_answers` description: "Call it again until it returns answers; never end your turn while the form is open."
- [ ] **Step 4: Run** `npm test` — expected PASS.
- [ ] **Step 5: Docs.** `docs/mcp.md`: cancel, progress, the Codex 50 s cap, `--max-wait`, the `next` field.
- [ ] **Step 6: Commit** `fix(mcp): handle requests in parallel, support cancel and progress, cap Codex waits`

### Task 3: Safe submit and an honest done screen

**Files:**
- Modify: `src/server.mjs:564-613` (submit), `src/ui.js:417-481` (submit, `showDone`), `src/ui.html` (done styles)
- Test: `test/smoke.test.mjs`

**Interfaces:**
- Consumes: SSE `delivered` from Task 1.
- Produces: a repeat `POST /api/submit` after a submit → `200 { ok: true, alreadySubmitted: true }` (the stored answers are not changed).
- Produces: `/api/questions` response adds `sessionId`.

- [ ] **Step 1: Write the failing test**

```js
test('repeat submit returns 200 alreadySubmitted and keeps the first answers', async () => {
  // submit {a:'x'}, then submit {a:'y'}
  assert.equal(second.status, 200);
  assert.equal((await second.json()).alreadySubmitted, true);
  assert.equal(stored.answers.a.value, 'x');
});
```

- [ ] **Step 2: Run** — expected FAIL (409).
- [ ] **Step 3: Implement server change.** Then the UI:
  - `submit()` retries network errors and 5xx 3 times (wait 1 s, 2 s, 4 s). 200 (also `alreadySubmitted`) → done.
  - After the last failure: a panel "Could not reach your agent's form server" with **Copy answers** (Markdown from `summaryMarkdown`) and **Download JSON**. Keep the localStorage copy.
  - Done screen: a two-line status list. "✓ Answers saved". Then "⏳ Waiting for your agent to pick them up…", which becomes "✓ Your agent has the answers" on the SSE `delivered` event.
  - After 20 s without `delivered`: "Your agent is not reading yet. Go back to your agent and send:" plus a copy box with `I finished the form. Read the answers of session <sessionId>.`
- [ ] **Step 4: Run** `npm test` — PASS. Manual check: submit with the server stopped → the copy panel shows. Submit with no agent → the hint shows after 20 s.
- [ ] **Step 5: Commit** `fix(ui): retry submit, accept repeat submits, show real agent pickup status`

### Task 4: Codex setup and doctor checks

**Files:**
- Modify: `src/agents.mjs:35-55` (`mergeCodexToml`), `src/doctor.mjs:79-130`
- Test: `test/agents.test.mjs`

**Interfaces:**
- Produces: constants `CODEX_TOOL_TIMEOUT_SEC = 1800`, `CODEX_MAX_WAIT_SEC = 1700`.
- `mergeCodexToml` block becomes:

  ```toml
  [mcp_servers.brainstormform]
  command = "<node>"
  args = ["<bin>", "mcp", "--max-wait", "1700"]
  tool_timeout_sec = 1800
  ```

- Produces: `codexEntryIssues(tomlText: string, exists = fs.existsSync): string[]` — returns `'missing entry'`, `'tool_timeout_sec missing'`, `'tool_timeout_sec below 600'`, `'missing path: <p>'`. Reuse the same path check for JSON configs: `entryPathIssues(entry, exists): string[]`.

- [ ] **Step 1: Write failing tests**

```js
test('mergeCodexToml writes tool_timeout_sec and --max-wait', () => {
  const { text } = mergeCodexToml('', { binPath: '/b', nodePath: '/n' });
  assert.match(text, /tool_timeout_sec = 1800/);
  assert.match(text, /"--max-wait", "1700"/);
});
test('codexEntryIssues reports a missing path and a missing timeout', () => {
  const toml = '[mcp_servers.brainstormform]\ncommand = "/old/node"\nargs = ["/b", "mcp"]\n';
  assert.deepEqual(codexEntryIssues(toml, (p) => p !== '/old/node'),
    ['tool_timeout_sec missing', 'missing path: /old/node']);
});
```

- [ ] **Step 2: Run** `node --test test/agents.test.mjs` — FAIL.
- [ ] **Step 3: Implement.** `doctor` prints each issue with the fix "run `brainstormform setup`".
- [ ] **Step 4: Run** `npm test` — PASS. Then run `node src/cli.mjs doctor` on this machine. Expected: it flags `tool_timeout_sec missing` for Codex.
- [ ] **Step 5: Docs.** `docs/install.md`: Codex section with the new block and the reason (default 60 s tool timeout).
- [ ] **Step 6: Commit** `fix(setup): give Codex a long tool timeout and let doctor find stale paths`

### Task 5: Skill — wait rules for each agent

**Files:**
- Modify: `skills/brainstormform/SKILL.md:95-118`, `AGENTS.md` ("Using it")

- [ ] **Step 1:** Replace "Prefer MCP … notifications" with a section **"Waiting for Finish"**:
  - Always call `wait_for_answers` after `ask_questions`, and call it again while `status` is `open`. Never end the turn while the form is open, unless the user says so.
  - **Claude Code:** MCP `wait_for_answers` (it blocks), or Bash `brainstormform wait <id> --timeout 3000` with `run_in_background: true`.
  - **Codex:** MCP `wait_for_answers` in a loop (each call returns after at most 50 s without `--max-wait`). CLI fallback: `brainstormform wait <id> --timeout 50` in a loop.
  - **If the turn ended anyway:** when the user says they finished, call `read_answers` / `brainstormform get <id>`. Answers stay for 24 h.
- [ ] **Step 2:** Run `node src/cli.mjs install-skill` into a temp HOME and check that the file is copied (existing test `the bundled … skill` still passes: `npm test`).
- [ ] **Step 3: Commit** `docs(skill): explicit wait loop per agent`

---

## Phase 2 — Examples that look right

### Task 6: `src/preview.mjs` — correct preview documents

**Files:**
- Create: `src/preview.mjs` (move `PREVIEW_CSP`, `PREVIEW_HELPERS`, `previewDoc`, `withTheme` from `src/server.mjs:72-102`)
- Modify: `src/server.mjs` (import from `preview.mjs`)
- Test: `test/preview.test.mjs` (new)

**Interfaces:**
- Produces: `PREVIEW_CSP` (unchanged value), `previewDoc(language: 'html'|'svg'|'markdown', code: string, { dark = false } = {}): string`, `RESIZE_MESSAGE = 'bf-preview-size'`.
- Rules:
  - All docs: one `<meta name="viewport" content="width=device-width, initial-scale=1">` (skip it when the code has one), the Tailwind CDN script, and an inline resize script. The script posts `{type:'bf-preview-size', height}` to `parent` on load, on `ResizeObserver(document.documentElement)`, and once after 400 ms.
  - Fragments and markdown: also a base stylesheet `<style data-bf-base>`. It has a classless modern look: system font, 1.6 line height, h1–h4 scale, `p/ul` spacing, styled `button`, `input`, `select`, `table`, `code`, `img{max-width:100%}`, and `body{margin:0;padding:24px}`. With `dark`, it uses dark colours (`#0c0e14` / `#edf0f7`).
  - Full documents: inject only `*,*::before,*::after{box-sizing:border-box}`, viewport, Tailwind and the resize script, right after `<head…>`. Without `<head>`, insert `<head>…</head>` right after the `<html…>` tag (or after the doctype). Never add body padding or background. `dark` adds only `<style>:root{color-scheme:dark}</style>`.
  - SVG: `body{margin:0;padding:16px;display:grid;place-items:center}` — no `100vh`.

- [ ] **Step 1: Write failing tests**

```js
test('fragment gets viewport, base css and resize script', () => {
  const out = previewDoc('html', '<h1>Hi</h1>');
  assert.match(out, /name="viewport"/); assert.match(out, /data-bf-base/); assert.match(out, /bf-preview-size/);
});
test('full document keeps its own body styles', () => {
  const out = previewDoc('html', '<!doctype html><html><head><title>x</title></head><body style="margin:0">a</body></html>');
  assert.doesNotMatch(out, /data-bf-base/);
  assert.match(out, /<head><meta name="viewport"/);
});
test('document without head gets a head after the html tag', () => {
  assert.match(previewDoc('html', '<html lang="en"><body>hi</body></html>'), /^<html lang="en"><head>[\s\S]*<\/head><body>hi/);
});
test('existing viewport is not duplicated', () => {
  const out = previewDoc('html', '<html><head><meta name="viewport" content="width=device-width"></head><body></body></html>');
  assert.equal(out.match(/name="viewport"/g).length, 1);
});
test('svg is centred without 100vh and dark sets color-scheme', () => {
  assert.doesNotMatch(previewDoc('svg', '<svg/>'), /100vh/);
  assert.match(previewDoc('html', '<p>x</p>', { dark: true }), /color-scheme:\s*dark/);
});
```

- [ ] **Step 2: Run** `node --test test/preview.test.mjs` — FAIL (module missing).
- [ ] **Step 3: Implement** and update the existing `server serves sandboxed previews…` test if its expectations change.
- [ ] **Step 4: Run** `npm test` — PASS.
- [ ] **Step 5: Commit** `fix(preview): valid documents, viewport, base styles and size reporting`

### Task 7: Preview display — real device widths, auto height, full screen, better code view

**Files:**
- Modify: `src/ui.js:66-90` (`previewSrc`, `previewInline`), `src/ui.js:830-850` (modal), `src/ui.html:178-206`
- Modify: `src/render.mjs:22-60` (`highlightCode`)
- Test: `test/render.test.mjs`

**Interfaces:**
- Consumes: `RESIZE_MESSAGE` messages from Task 6.
- Produces (ui.js, internal): `DEVICE_WIDTH = { desktop: 1280, tablet: 768, mobile: 390 }`. `fitFrame(holder: HTMLElement, iframe: HTMLIFrameElement, deviceWidth: number, contentHeight: number|null, mode: 'auto'|'fill')`. It sets `iframe.style.width = deviceWidth`, `transform: scale(s)` with `s = min(1, holder.clientWidth / deviceWidth)`, and the holder height = `contentHeight × s` (auto) or the pane height (fill). Task 12 reuses it.

- [ ] **Step 1: Write failing tests** (render.mjs only; the UI has no DOM tests by design)

```js
test('highlightCode colours a multi-line block comment as one comment', () => {
  const html = highlightCode('/* a\n b */ const x = 1', 'js');
  assert.match(html, /<span class="hl-com">\/\* a\n b \*\/<\/span>/);
});
test('highlightCode keeps a template literal with ${} as one string', () => {
  assert.match(highlightCode('const s = `a ${b} c`', 'js'), /<span class="hl-str">`a \$\{b\} c`<\/span>/);
});
```

- [ ] **Step 2: Run** `node --test test/render.test.mjs` — FAIL.
- [ ] **Step 3: Implement.**
  - `highlightCode`: handle multi-line `/* */` and `<!-- -->`, template literals, JSON keys.
  - UI: one `message` listener. It finds the iframe whose `contentWindow === e.source`, accepts only `type === 'bf-preview-size'` with a finite height, and clamps it to 120…4000.
  - Inline previews: `fitFrame(…, 'desktop' width, height, 'auto')`. Modal: Desktop/Tablet/Mobile set the device width and use `'fill'`. Re-fit on `ResizeObserver` of the holder.
  - Add a **Full screen** action (`.preview-card.full` → `100vw × 100dvh`). On phones the modal is always full screen.
  - Code pane: line numbers via a CSS counter. The inline code block gets `max-height:360px` and a **Show all** toggle. Comment colour `#6b7280` in light mode.
- [ ] **Step 4: Run** `npm test` — PASS. Manual check with `examples/design-compare.json` (Task 12 creates it; until then use `examples/` specs with a preview): a Tailwind `lg:` layout shows the desktop layout in the Desktop view; the inline preview has no inner scrollbar.
- [ ] **Step 5: Docs.** `docs/schema.md` preview section: device widths, auto height, base styles, full-document rule.
- [ ] **Step 6: Commit** `feat(ui): previews at real device widths with auto height and full screen`

---

## Phase 3 — Polished glass UI on every screen

### Task 8: Background fix, design tokens, glass panels, responsive layout, accessibility

Load the `impeccable` skill (polish mode) for this task. Keep the current indigo/violet palette and the glass look.

**Files:**
- Modify: `src/ui.html` (all CSS, tab/dialog markup), `src/ui.js` (tablist keys, dialog focus trap)

- [ ] **Step 1: Background.** `html{background:var(--bg)}`. `body{min-height:100dvh}` and remove `height:100%`. Move the glow to `body::before{content:"";position:fixed;inset:0;z-index:-1;pointer-events:none;background:<accent glow top-right>, <accent-2 glow bottom-left>}`.
- [ ] **Step 2: Tokens.** Add `--sp-1…--sp-8` (4, 8, 12, 16, 24, 32, 48, 64 px), `--fs-xs…--fs-2xl` (12, 14, 16, 18, 22, 30 px), `--glass` (`color-mix(in srgb, var(--panel) 72%, transparent)`), `--glass-border`, and `--ring` (`0 0 0 3px color-mix(in srgb, var(--accent) 35%, transparent)`). Replace hard-coded px with tokens.
- [ ] **Step 3: Glass.** Use `background:var(--glass); backdrop-filter:blur(18px) saturate(140%)` on the bar, question cards, foot nav and modal. Add a solid fallback in `@supports not (backdrop-filter: blur(1px))`.
- [ ] **Step 4: Components.**
  - Option cards: 44 px minimum height, a check indicator when selected, accent border + soft fill, and a hover lift.
  - Progress: "Question N of M · Section title" above the bar.
  - Footer nav: glass, safe-area inset `env(safe-area-inset-bottom)`.
- [ ] **Step 5: Responsive.**
  - Breakpoints 480 / 768 / 1200 px. Content max width 880 px.
  - `.vgrid{grid-template-columns:repeat(auto-fill,minmax(240px,1fr))}`.
  - Phone: 1 column, full-width nav buttons, inputs `font-size:16px` (no iOS zoom), matrix scrolls sideways with a sticky first column, full-screen modal.
- [ ] **Step 6: Accessibility.**
  - `:focus-visible{outline:none; box-shadow:var(--ring)}` on all controls.
  - `--muted` light `#565e72`.
  - Tabs: `aria-selected`, `aria-controls`, ←/→ keys.
  - Dialog: focus trap, Escape closes, focus goes back to the opener.
  - `@media (prefers-reduced-motion: reduce)` turns off transitions.
- [ ] **Step 7: Verify.** Start a demo session with a long spec (`node src/cli.mjs ask examples/<long>.json`, no `--open`). Take headless Playwright screenshots at 390×844, 768×1024 and 1440×900, light and dark, full page. Check:
  - no repeated glow band;
  - `document.documentElement.scrollWidth <= innerWidth` at each size;
  - focus ring visible with Tab.

  Stop the server (`brainstormform stop <id>`) and the browser (`pkill -f 'user-data-dir=/tmp/playwright'`). Run `npm test` — PASS.
- [ ] **Step 8: Commit** `feat(ui): polished responsive glass design and accessibility fixes`

---

## Phase 4 — New features

### Task 9: Form in the user's language

**Files:**
- Create: `src/i18n.mjs`, `test/i18n.test.mjs`
- Modify: `src/server.mjs` (serve `/app/i18n.mjs` like `render.mjs` at 314-321; `/api/questions` adds `locale`), `src/schema.mjs` (`settings.locale`), `src/ui.js`, `src/ui.html` (`data-i18n="key"` on static text)

**Interfaces:**
- Produces: `STRINGS: { en: Record<string,string>, nl: Record<string,string> }`.
- Produces: `resolveLocale(...candidates: Array<string|undefined|null>): 'en'|'nl'|null`. The first candidate that maps wins: `/^(nl|dutch|nederlands|vlaams|flemish)\b/i` or `nl-*` → `'nl'`; `/^(en|english|engels)\b/i` or `en-*` → `'en'`.
- Produces: `t(locale, key, vars = {}): string` — falls back to `en`, then to the key; replaces `{name}` placeholders.
- Server locale = `resolveLocale(spec.settings.locale, profile?.language)`. The UI uses `resolveLocale(serverLocale, navigator.language) ?? 'en'`.

- [ ] **Step 1: Write failing tests**

```js
test('en and nl have the same keys', () => assert.deepEqual(Object.keys(STRINGS.nl).sort(), Object.keys(STRINGS.en).sort()));
test('resolveLocale maps free-text profile languages', () => {
  assert.equal(resolveLocale(undefined, 'Nederlands'), 'nl');
  assert.equal(resolveLocale('nl-BE'), 'nl');
  assert.equal(resolveLocale('English'), 'en');
  assert.equal(resolveLocale('Klingon'), null);
});
test('t falls back to English and fills vars', () => {
  assert.equal(t('nl', 'progress.count', { n: 3, total: 9 }), 'Vraag 3 van 9');
  assert.equal(t('xx', 'nav.next'), STRINGS.en['nav.next']);
});
```

- [ ] **Step 2: Run** `node --test test/i18n.test.mjs` — FAIL.
- [ ] **Step 3: Implement.** Move every user-visible string in `ui.js`/`ui.html` into `STRINGS` (about 70 keys, including the Task 3 done-screen text). Write the Dutch text in plain, short sentences.
- [ ] **Step 4: Run** `npm test` — PASS. Manual check: a profile with `"language": "Nederlands"` → Dutch buttons; `settings.locale: "en"` overrides it.
- [ ] **Step 5: Docs.** `docs/schema.md` (`settings.locale`), `docs/profile.md` (language now also sets the form language).
- [ ] **Step 6: Commit** `feat(ui): form text in the user's language (en, nl)`

### Task 10: Question count and time estimate

**Files:**
- Modify: `src/render.mjs` (new export), `src/ui.js` (intro header), `src/i18n.mjs` (keys)
- Test: `test/render.test.mjs`

**Interfaces:**
- Produces: `SECONDS_PER_TYPE = { single: 8, boolean: 5, multi: 12, visual: 15, scale: 6, number: 8, text: 25, textarea: 60, file: 30, rank: 20, matrix: 10 /* per row */ }`.
- Produces: `estimateSeconds(questions: Question[]): number` — the sum per type, plus 10 s for each question with a `preview`.
- Produces: i18n keys `meta.count` ("{n} questions") and `meta.time` ("about {m} min"). Below 60 s it shows "under 1 min".

- [ ] **Step 1: Write the failing test**

```js
test('estimateSeconds sums per type and counts matrix rows', () => {
  assert.equal(estimateSeconds([{ type: 'single' }, { type: 'textarea' }, { type: 'matrix', rows: ['a', 'b'] }]), 8 + 60 + 20);
  assert.equal(estimateSeconds([{ type: 'text', preview: { code: 'x' } }]), 35);
});
```

- [ ] **Step 2: Run** — FAIL. **Step 3: Implement.** The UI shows "12 questions · about 4 min" under the title. It counts visible questions only (`isVisible`) and recomputes after `append`. **Step 4: Run** `npm test` — PASS.
- [ ] **Step 5: Commit** `feat(ui): show question count and time estimate`

### Task 11: Recommended answers and "You decide"

**Files:**
- Modify: `src/schema.mjs` (`normalizeQuestion` ~215, settings, JSON schema ~360-450, `guideText` ~561), `src/render.mjs` (`compactAnswers` 195, `summaryMarkdown` 220, `progressRecord` 251), `src/server.mjs` (progress + submit accept `delegated`), `src/ui.js`, `src/ui.html`, `src/mcp.mjs` + `src/cli.mjs` (ask result `hint`)
- Test: `test/smoke.test.mjs`, `test/render.test.mjs`

**Interfaces:**
- Question fields:
  - `recommended` — `single`/`visual` (single): one option value; `multi`/`visual` (multiple): array of option values; `boolean`: boolean; `scale`/`number`: number within min…max; `text`/`textarea`: string. Any other type → `SpecError("recommended is not supported for type <t>")`.
  - `recommendedWhy` — string ≤ 500 characters, only valid together with `recommended`.
- `settings.allowDelegate` — boolean, default `true`.
- Answer record and progress gain `delegated: string[]`. `compactAnswers` adds `delegated` when it is not empty. `summaryMarkdown` shows `_You decide (agent chooses)_`. A delegated required question counts as answered.
- Produces: `recommendationCoverage(spec): { eligible: number, withRecommendation: number }`. `ask_questions`/`ask` output adds `hint: 'Add "recommended" (with "recommendedWhy") to more questions; the user relies on your advice.'` when `eligible >= 3` and the ratio is below 0.6.

- [ ] **Step 1: Write failing tests**

```js
test('recommended must be a valid option value or in range', () => {
  assert.throws(() => normalizeSpec({ questions: [{ id: 'a', type: 'single', label: 'A', options: ['x'], recommended: 'y' }] }), SpecError);
  assert.throws(() => normalizeSpec({ questions: [{ id: 's', type: 'scale', label: 'S', min: 1, max: 5, recommended: 9 }] }), SpecError);
  assert.throws(() => normalizeSpec({ questions: [{ id: 't', type: 'text', label: 'T', recommendedWhy: 'x' }] }), SpecError);
  const q = normalizeSpec({ questions: [{ id: 'm', type: 'multi', label: 'M', options: ['x', 'y'], recommended: 'x' }] }).categories[0].questions[0];
  assert.deepEqual(q.recommended, ['x']);
});
test('compactAnswers and markdown report delegated questions', () => {
  const spec = normalizeSpec({ questions: [{ id: 'db', type: 'single', label: 'DB', options: ['pg'] }] });
  assert.deepEqual(compactAnswers({ answers: {}, delegated: ['db'] }).delegated, ['db']);
  assert.match(summaryMarkdown(spec, { answers: {}, delegated: ['db'] }), /agent chooses/);
});
test('submit stores delegated ids', async () => { /* POST {answers:{}, delegated:['a']} → answers.json.delegated deepEqual ['a'] */ });
test('recommendationCoverage counts eligible questions', () => { /* 4 eligible, 1 with recommended → {eligible:4, withRecommendation:1} */ });
```

- [ ] **Step 2: Run** `npm test` — FAIL.
- [ ] **Step 3: Implement the UI.**
  - A **Recommended** pill (★) on the matching option(s), the Yes/No button or the scale step. For text, show "Suggested: …".
  - A soft callout "Agent's advice: <recommendedWhy>" (inline Markdown).
  - A **Use recommended** button that fills the value and does not auto-advance.
  - A **You decide** toggle in `q-foot` next to Skip (hidden when `allowDelegate` is false). When on: the card dims, the inputs are disabled, and the label reads "The agent decides". A new answer clears it.
  - The review page shows "Agent decides".
  - All new text goes through `t()`.
- [ ] **Step 4: Run** `npm test` — PASS.
- [ ] **Step 5: Skill and docs.** `SKILL.md` "Quality rules": "Give `recommended` + a one-sentence `recommendedWhy` on every question where you have a sensible default — aim for nearly all choice, boolean and scale questions. When the user picks *You decide*, choose, then tell them what you chose and why." Also update `docs/schema.md`, `guideText` and the `ask_questions` description.
- [ ] **Step 6: Commit** `feat: recommended answers and a "You decide" option`

### Task 12: Design compare

**Files:**
- Modify: `src/schema.mjs:32-35` and the `visual` option check (`visual type requires an image per option`), `src/ui.js:115-126` (vcard) + modal, `src/ui.html`
- Create: `examples/design-compare.json` (three full HTML landing-page designs using Tailwind, each with `recommended` on one)
- Test: `test/smoke.test.mjs`

**Interfaces:**
- Consumes: `fitFrame` (Task 7), `previewDoc` (Task 6).
- Schema: a `visual` option needs `image` **or** a renderable `preview`. Otherwise: `SpecError("<where>.options[i] needs an image or a renderable preview")`.

- [ ] **Step 1: Write failing tests**

```js
test('visual option accepts a renderable preview instead of an image', () => {
  const spec = normalizeSpec({ questions: [{ type: 'visual', label: 'v', options: [{ value: 'a', preview: '<h1>A</h1>' }] }] });
  assert.equal(spec.categories[0].questions[0].options[0].preview.render, true);
  assert.throws(() => normalizeSpec({ questions: [{ type: 'visual', label: 'v', options: [{ value: 'a', preview: { language: 'ts', code: 'x' } }] }] }), SpecError);
});
```

- [ ] **Step 2: Run** — FAIL. **Step 3: Implement.**
  - A vcard without `image` but with a renderable preview gets a `.vthumb`: an iframe at 1280 px, scaled with `fitFrame` to the card width, a 16:10 window cropped at the top, `pointer-events:none`, `tabindex="-1"`, `loading="lazy"`.
  - The modal opened from an option shows a pager "‹ 2 / 3 ›" over the sibling option previews (←/→ keys) and a **Choose this design** button, which selects the option and closes the modal.
- [ ] **Step 4: Run** `npm test` — PASS. Manual check with `examples/design-compare.json` at 390, 768 and 1440 px.
- [ ] **Step 5: Docs.** `docs/schema.md` (visual + preview). `SKILL.md` "Show, don't just tell" gets a **design-example checklist**:
  - full realistic content, no lorem;
  - Tailwind classes or plain HTML (the base styles cover plain HTML);
  - design for 1280 px and check that it works at 390 px;
  - one self-contained document per option;
  - under 30 KB inline, otherwise use `src`;
  - a `title` on each.
- [ ] **Step 6: Commit** `feat: compare designs side by side with live thumbnails`

---

## Phase 5 — Release

### Task 13: Version 0.7.0 and end-to-end check in both agents

**Files:** `package.json` (version 0.7.0), `CHANGELOG.md`, `README.md` (feature list), `AGENTS.md` (layout table: add `src/preview.mjs`, `src/i18n.mjs`)

- [ ] **Step 1:** Update the files and run `npm test` — PASS.
- [ ] **Step 2: Reinstall locally.** The global copy at `~/.local/share/mise/installs/node/26.13.1/lib/node_modules/brainstormform` is a plain copy. Run `npm install -g .` from the repo, then `brainstormform setup` and `brainstormform doctor`. Expected: no issues, and the Codex entry has `tool_timeout_sec = 1800`.
- [ ] **Step 3: Codex end-to-end.** In a new Codex session, ask it to brainstorm with Brainstormform. Answer slowly (over 2 min), then press Finish. Expected: Codex gets the answers without a prompt from you, and the done screen shows "Your agent has the answers".
- [ ] **Step 4: Claude Code end-to-end.** Same test. Also press Esc during the wait, submit, then ask Claude to read the session. Expected: the answers are returned (kept for 24 h).
- [ ] **Step 5: Commit** `chore: release 0.7.0`

---

## Verification summary

- `npm test` passes after every task.
- `brainstormform doctor` is clean after `setup`.
- Headless screenshots at 390/768/1440 px, light and dark: no tiling glow, no sideways scroll, previews at correct widths.
- Codex and Claude Code both receive the answers on Finish (Task 13).

## Execution

Recommended: **Native** (one session implements every task, then one final review of the branch). Tasks 3, 7, 8, 9, 11 and 12 all edit `ui.js`/`ui.html` in sequence, so parallel subagents give no speed gain, and native costs fewer tokens.

Out of scope (noted, not planned): Windows `which` in setup/doctor, vendoring Tailwind for offline use, a session-history page, DOM test harness.
