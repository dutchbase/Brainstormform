# AGENTS.md

Guidance for AI agents working in or with the Brainstormform repository.

## What this is

Brainstormform is a local tool that opens a web form in the user's browser and
returns their answers to an agent. It has a CLI, an MCP server, and a bundled
skill. Zero runtime dependencies; Node 18.17+.

## When to use Brainstormform (vs your built-in question tool)

Use your **built-in question tool** for 1–6 static questions asked once.

Use **Brainstormform** when any of these is true:

- More than about six questions, or the number is unknown up front.
- The questions split into categories or sections.
- The user needs to upload files or images.
- You want to ask follow-ups based on earlier answers while they answer.
- The user asked for a brainstorm, interview or requirements session.

The same rule is shipped as a skill in `skills/brainstormform/SKILL.md`.

## Brainstorming skill

For creative work, the superpowers `brainstorming` skill is a good front end that
draws out intent, requirements and design; Brainstormform is the question
surface. Using it is recommended, not required. Agents that have superpowers
installed can use it directly. For agents that do not, a copy is bundled at
`skills/brainstorming/` (vendored under MIT, see `skills/brainstorming/NOTICE`),
and `brainstormform install-skill` installs it alongside the Brainstormform
skill, skipping it when a copy is already present.

## User profile

A machine-wide profile at `~/.config/brainstormform/profile.json` (see
`docs/profile.md`) holds the user's identity, experience level and wording
preferences. Read it with `brainstormform profile` / the `get_profile` MCP tool
before writing questions, and tailor by `experience`, `languageLevel`, `detail`,
`examples` and `language`. `ask`/`ask_questions` return a short summary; follow-up
forms in the same session can reuse it. When no profile exists, ask for one first
with `ask --preset profile --save-profile` (MCP:
`ask_questions({ preset: "profile", saveAsProfile: true })`). The user can also
edit it from the ⚙ settings menu in any form.

## Using it

```bash
brainstormform ask questions.json --open        # -> {"sessionId","url"}
brainstormform progress <id>                    # answers so far (live)
brainstormform add <id> followups.json          # append questions to the live form
brainstormform wait <id> --timeout 600          # resolves when the user presses Finish
```

MCP tools: `ask_questions`, `read_answers`, `add_questions`, `wait_for_answers`.
Run `brainstormform guide` for the full question format.

Keep waiting until the user presses Finish: while `wait_for_answers` (or `wait`)
returns "open", call it again, and do not end your turn. Codex stops tool calls
after 60 s unless `tool_timeout_sec` is set (`brainstormform setup` does it), so
in Codex each wait returns within 50 s by default — call again. After Finish the
answers stay readable with `read_answers` / `get` for 24 h.

## Working on this repo

- No dependencies, no build step. Do not add either without a strong reason.
- `src/render.mjs` and `src/i18n.mjs` are shared between the browser (served as
  modules) and Node tests. Keep them free of DOM and Node APIs.
- `src/ui.html` is the whole front end and imports `render.mjs` via
  `window.__BF_BASE__`.
- Run tests with `npm test` (Node's built-in runner). Add a check for
  non-trivial logic.
- Update `docs/` and `CHANGELOG.md` when behaviour or the spec changes.

## Layout

| Path | Purpose |
| --- | --- |
| `src/cli.mjs` | Commands and session lifecycle |
| `src/server.mjs` | The localhost form server (progress, SSE, append, submit) |
| `src/session.mjs` | Session dirs, waiting, export/archive/commit |
| `src/schema.mjs` | Question spec validation and docs |
| `src/render.mjs` | Markdown + conditional logic (shared, pure) |
| `src/i18n.mjs` | Form text in English and Dutch (shared, pure) |
| `src/preview.mjs` | Builds the sandboxed preview documents |
| `src/mcp.mjs` | MCP server and notifications |
| `src/agents.mjs` | Per-agent config adapters |
| `src/setup.mjs` / `src/doctor.mjs` | Installer and diagnostics |
| `src/ui.html` | Front end |
| `skills/brainstormform/SKILL.md` | The agent skill |
| `skills/brainstorming/` | Vendored superpowers brainstorming skill (MIT) |
| `presets/` | Bundled question banks (`profile`, `discovery`) |
| `docs/` | Schema, CLI, MCP, live sessions, install |

## Commits

Keep commits focused. Do not commit the `brainstormform-*/`, `.brainstormform/`
or `*.tgz` artifacts.
