# Question format

A form is a JSON spec. Pass it to `brainstormform ask` (from a file or stdin).

## Top level

```jsonc
{
  "title": "Project kickoff",          // optional, defaults to "Brainstorm"
  "intro": "Optional **Markdown** intro shown at the top.",
  "settings": {
    "pageSize": 5,                     // questions per page (default 5)
    "theme": "auto",                   // auto | light | dark
    "submitLabel": "Continue",         // label for the Next button (default: in the form language)
    "finishLabel": "Finish",           // label for the Finish button (default: in the form language)
    "locale": "nl",                    // form language: "en" or "nl"; default from the profile language
    "scaleStyle": "buttons",           // buttons | slider
    "autoAdvance": false               // advance after a single-choice answer
  },
  "categories": [
    {
      "title": "Scope",                // required when using categories
      "intro": "Optional Markdown shown under the heading.",
      "questions": [ /* ... */ ]
    }
  ]
}
```

**Form language.** The form's own buttons, labels, hints and messages are shown
in English or Dutch. The language comes from `settings.locale`, else from the
`language` field of the [user profile](profile.md) (free text such as
"Nederlands" or "Dutch" works), else from the browser. Write the questions
themselves in the user's language; answers always reach the agent with the
same field names.


A flat `"questions": [ ... ]` array is also accepted and is wrapped in a single
category titled after the form.

## Questions

Every question needs a `type` and a `label`.

| Field | Applies to | Notes |
| --- | --- | --- |
| `id` | all | auto `q1..qN`; used in `showIf` and the answers |
| `required` | all | default `false` |
| `intro` | all | short Markdown help under the label |
| `explanation` | all | Markdown context block; supports links and images |
| `content` | all | alias for `explanation` |
| `preview` | all, plus category and option | a code/design example (below) |
| `placeholder` | text, number | grey hint text |
| `showIf` | all | conditional visibility (below) |
| `then` | all | append follow-ups when an answer matches (below) |

### Types

| Type | Extra fields |
| --- | --- |
| `single` | `options`, `allowOther` |
| `multi` | `options`, `allowOther` |
| `visual` | `options` with `image` or a renderable `preview`, `multiple` |
| `text` / `textarea` | |
| `number` | `min`, `max` (required), `step` (default 1) |
| `scale` | `min`, `max`, `scaleLabels` (default 1–5) |
| `boolean` | |
| `file` | `accept`, `multiple`, `maxFiles` |
| `matrix` | `rows`, `columns` (both `[{ value, label }]` or plain strings) |
| `rank` | at least two `options`; the user reorders them |

A `matrix` answer is an object keyed by row value: `{ "speed": "High" }`. A
`rank` answer is the ordered array of option values.

Options look like:

```jsonc
{ "value": "ios", "label": "iOS", "description": "Optional extra line" }
```

For `visual`, each option needs an `image` **or** a renderable `preview`
(`html`, `svg` or `markdown`). An image is an `https://` URL or a path to a
local file. Local paths are resolved relative to the directory you run `ask`
from and must stay inside it; they are served through a safe, whitelisted route
so the browser never reads arbitrary paths.

**Design compare.** An option with a preview and no image shows a live thumbnail
of the design in its card (the desktop layout on a wide screen, the mobile
layout on a phone), so two or three designs sit side by side. Opening one shows
a pager — previous / next with the arrow keys — and a **Choose this design**
button that selects the option. See `examples/design-compare.json`.

### Conditional questions (`showIf`)

Show a question only when an earlier answer matches. The referenced question must
appear **before** this one.

```jsonc
{ "showIf": { "question": "platforms", "contains": "ios" } }
```

| Operator | Matches when |
| --- | --- |
| `equals` | the answer equals the value |
| `not` | the answer does not equal the value |
| `in` | the answer is one of an array of values |
| `contains` | a multi/visual answer includes the value |
| `answered` | the question has any answer (`true`) or none (`false`) |

### Adaptive follow-ups (`then`)

The form can append questions itself when an answer matches, without the agent
polling. `then` takes the same operators as `showIf` (using `equals`/`not`/`in`/
`contains`/`answered`) plus an `add` array of questions:

```jsonc
{
  "id": "pets",
  "type": "boolean",
  "label": "Do you have pets?",
  "then": {
    "question": "pets",
    "equals": true,
    "add": [{ "id": "petnames", "type": "text", "label": "What are their names?" }]
  }
}
```

A rule can reference its own question. Follow-ups are appended once, the moment
the condition first matches, and the open form receives them live.

### Markdown

`label`, `intro`, `explanation`, option labels and descriptions, and category
intros support a small Markdown subset: `**bold**`, `*italic*`, `` `code` ``,
`[links](https://…)`, `![images](…)`, `- lists` and `# headings`. Links and
images open in a new tab. Block Markdown in intros, explanations, and Markdown
previews also supports fenced code and pipe tables. Use a header and a matching
separator row such as `--- | :---:`. Colons set alignment. Outer pipes are
optional and `\|` inserts a literal pipe inside a cell. Raw HTML is escaped and
only `http`, `https` and
`mailto` links are allowed.

Images may be an `https://` URL, a `data:image/…` URI, or a path to a local file
under the directory you run `ask` from (image extensions only). Local files are
served through the same safe, whitelisted route as `visual` option images, so the
browser never reads arbitrary paths.

```jsonc
{ "explanation": "Here is the layout we sketched:\n\n![wireframe](./wireframe.png)" }
```

## Recommended answers and "You decide"

Give your advice on a question with `recommended` and a one-sentence
`recommendedWhy`. Do it on nearly every `single`, `multi`, `visual`, `boolean`
and `scale` question where a sensible default exists — many users rely on it.

```jsonc
{ "id": "db", "type": "single", "label": "Which database?",
  "options": ["PostgreSQL", "MySQL", "SQLite"],
  "recommended": "PostgreSQL",
  "recommendedWhy": "Most hosts offer it and it grows with you." }
```

| Type | `recommended` |
| --- | --- |
| `single`, `visual` | one option value |
| `multi`, `visual` with `multiple` | an array of option values (a single value is wrapped) |
| `boolean` | `true` or `false` |
| `scale`, `number` | a number between `min` and `max` |
| `text`, `textarea` | a text |

Other types reject `recommended`; `recommendedWhy` without `recommended` is an
error. The form badges and preselects recommended choice, visual, yes/no and
scale buttons. A saved answer (including an empty selection), active **Skip**
or **You decide**, or an explicit `default` takes precedence. Users can change
the selection before confirming. For text and number fields, sliders, and scale
recommendations without a corresponding button, use the **Use recommended**
action beside the input to apply the suggestion.

`ask` / `ask_questions` add a `hint` when fewer than 60 % of those questions
(and at least three) carry a recommendation.

Every question also has a **You decide** choice (turn it off with
`settings.allowDelegate: false`). It counts as an answer for required questions.
The ids come back in `delegated` (full and `json` formats) and as "You decide
(the agent chooses)" in Markdown. Choose an answer for each, then tell the user
what you chose and why.

## Code & design examples (`preview`)

An agent can attach a code snippet or a design example so the user can view it as
**code** or as a **live rendered preview**. `preview` can sit on a question, a
whole category, or a single answer option:

```jsonc
{
  "id": "layout",
  "type": "visual",
  "label": "Pick a layout",
  "preview": {
    "language": "html",
    "title": "Hero mockup",
    "code": "<section style=\"padding:40px\"><h1>Ship it</h1></section>"
  },
  "options": [
    { "value": "a", "image": "./a.png", "preview": { "language": "tsx", "render": false, "code": "export const A = () => <h1>A</h1>;" } }
  ]
}
```

| Field | Notes |
| --- | --- |
| `language` | `html`, `svg`, `markdown`, `css`, `js`, `ts`, `tsx`, `jsx`, `vue`, `svelte`, `text`. Defaults to `html`, or inferred from a `src` file extension. |
| `code` | Inline source. Required unless `src` is given. |
| `src` | Path to a local source file, resolved like images (relative to the ask dir, must stay inside it). |
| `render` | Live preview. Only `html`, `svg` and `markdown` can render; defaults to `true` for those, `false` otherwise. `"render": true` on any other language is an error. |
| `title` | Label for the button and the pop-up heading. |
| `alwaysOpen` | Show the preview inline under the question instead of behind the button. |
| `theme` | Let the preview follow the form's dark/light mode. |

A plain string is shorthand for an HTML snippet: `"preview": "<h1>hi</h1>"`.

How it behaves:

- By default the user sees a **View example** button. It opens a pop-up with a
  **Preview** and a **Code** tab, a Desktop / Tablet / Mobile width toggle, and
  Copy, Wrap and Open-in-new-tab actions.
- Rendered previews run in a **sandboxed iframe** (a sealed box with its own
  origin, so a snippet can never touch the form or its data). HTML, SVG and
  Markdown render; CSS, JS, TypeScript, React/Vue/Svelte show as highlighted code
  only — no compiler is bundled, so keep designs in HTML/CSS.
- Previews render at a **real device width** — Desktop 1280 px, Tablet 768 px,
  Mobile 390 px — and are scaled down to fit, so a desktop design shows its
  desktop layout (Tailwind `lg:` and up) even in a narrow window. The pop-up has a
  **Full screen** action; on a phone it is always full screen.
- Inline previews (`alwaysOpen`) size themselves to their content (up to 720 px
  high, then they scroll). In a narrow column they show the mobile width.
- Every preview gets a viewport tag. A **fragment** (no `<html>`) gets a body
  padding and font; plain HTML without `class` attributes also gets a clean
  classless base style for headings, text, links, buttons, inputs and tables. A
  fragment that uses `class` attributes gets Tailwind (via the Tailwind Play CDN,
  so an offline machine loses the utility classes). A **full document** keeps its
  own styles; only the viewport, `box-sizing`, Tailwind (when it uses classes)
  and the size reporter are added.
- Previews may load internet images and fonts. Inline code examples longer than
  18 lines are folded behind **Show all**; the pop-up code view has line numbers.
- Markdown uses the same renderer as `intro`/`explanation`; raw HTML stays escaped.

## Answers output

When the user presses Finish, `brainstormform wait` prints:

```json
{
  "sessionId": "bf-...",
  "submittedAt": "2026-01-01T00:00:00.000Z",
  "durationMs": 42000,
  "answers": {
    "goal":      { "type": "textarea", "value": "Ship v1" },
    "platforms": { "type": "multi", "value": ["web","ios"], "other": "desktop" },
    "urgency":   { "type": "scale", "value": 4 },
    "mood":      { "type": "visual", "value": "minimal" },
    "references":{ "type": "file", "value": [{ "name":"x.png", "path":"/abs/path", "size":123, "mime":"image/png" }] }
  },
  "notes": { "platforms": "mostly web, iOS later" },
  "skipped": ["notes"],
  "unanswered": [],
  "hidden": ["appstore"]
}
```

- `skipped` — optional questions the user left blank or explicitly skipped.
- `unanswered` — required questions still empty (empty when validation passes).
- `hidden` — questions hidden by `showIf`, excluded from the answers.
- `notes` — free-text annotations keyed by question id. Every question offers an
  "Add a note" control, so a user can qualify an answer or explain why none of
  the options fit. Agents should read these alongside the answers.

For lower-token reads, `wait`, `get`, `progress` and `export` accept
`--format json` (a compact `{ answers: { id: value }, notes? }` map) or
`--format md` (a Markdown summary). The default `full` shape above is unchanged.

## Schema

`brainstormform schema` prints a JSON Schema for tooling.
`brainstormform guide` prints this format with a worked example.
