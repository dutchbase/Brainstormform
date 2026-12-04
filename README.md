# Brainstormform

[![CI](https://github.com/dutchbase/Brainstormform/actions/workflows/ci.yml/badge.svg)](https://github.com/dutchbase/Brainstormform/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Node](https://img.shields.io/badge/node-%E2%89%A518.17-informational.svg)](https://nodejs.org)
[![MCP server](https://img.shields.io/badge/MCP-server-5b52e8.svg)](docs/mcp.md)

**Ask a user as many questions as you need, then get out of the way.**

Your coding agent can ask you questions, but usually only a handful at a time,
one round, no files. Brainstormform is a small local tool that lets an agent open
a real form in your browser instead: as many questions as it wants, grouped into
sections, with file uploads, conditional follow-ups, and answers that flow back
as JSON.

It runs on your machine in a temporary local server, with no npm runtime
dependencies and no telemetry.

![The Brainstormform form in action](docs/assets/demo.gif)

## Why

Built-in "ask the user" tools are built for a quick decision. They fall over the
moment a real planning session starts:

- The cap is around 4–6 questions, so the agent drops the ones that matter.
- There is nowhere to put a section heading or an explanation.
- You cannot attach a screenshot, a PDF or a reference image.
- It is one round. The agent cannot ask a follow-up based on what you just said.

Brainstormform is what you use when the questions are the point.

## What you get

- **Unlimited questions, in sections.** Desktop uses paginated sections. At
  widths up to 640 CSS pixels, the form shows one question at a time and
  remembers your place when you reload or resize.
- **Every common answer type.** Single and multi choice, text, long text, number,
  rating scale, yes/no, file upload, image cards, a matrix grid and a drag-free
  ranking question.
- **Conditional questions.** Show a question only when an earlier answer calls
  for it.
- **A note on any answer.** Add context to any question, including ones you skip.
- **Optional local dictation.** Speak into text fields, open notes and the
  **Other** field. The transcript is added directly after any existing text,
  and you can edit it in place or undo the addition.
- **Code and design examples.** Attach a snippet or a design mockup to a
  question, a section or an answer option; open it to see it as code or as a live,
  sandboxed preview sized for desktop, tablet and phone.
- **Compare designs side by side.** Design options show live thumbnails; open
  one to page through them at desktop, tablet and phone size and pick one.
- **Advice when you are not sure.** The agent marks its recommended answer with
  a reason, and you can answer any question with "You decide".
- **In your language.** The form's own text follows your profile language
  (English or Dutch) and shows how many questions there are and how long they take.
- **Live follow-ups.** The agent reads your answers as you go and can add new
  questions to the same form while you are still filling it in.
- **Answers as JSON.** Typed and clean, straight into the agent's context. Or ask
  for a compact map or Markdown with `--format json|md` to save tokens.
- **Personalized questions.** A profile you set once from the ⚙ menu — experience
  level, language, how much detail — is stored locally and shared with every
  agent, so a senior developer and a new vibecoder get questions written for them.
- **Local by default.** Each form runs on a loopback port with a random session
  token. An HTTPS Tailscale Serve proxy can make it reachable on your own devices.

## Install

Requires Node 18.17 or newer.

```bash
curl -fsSL https://raw.githubusercontent.com/dutchbase/Brainstormform/main/install.sh | sh
brainstormform setup        # wires up Claude Code, Codex and opencode for you
```

To run directly from GitHub:

```bash
npx -y github:dutchbase/Brainstormform ask questions.json --open
```

From a checkout, run `npm link` in the repository. See the
[installation guide](docs/install.md) for all options and manual agent configuration.

## Quickstart

```bash
brainstormform ask examples/questions.json --open
# {"sessionId":"bf-...","url":"http://127.0.0.1:PORT/s/TOKEN","pid":1234}

# the form is open in your browser; when you press Finish:
brainstormform wait bf-... --timeout 600
```

Write your own questions with `brainstormform guide` as a reference, then point
`ask` at the file. A whole form is just JSON.

## Live sessions

This is the part that makes it useful for brainstorming rather than a one-off
survey. Answers save as you type, so the agent can keep up:

```bash
brainstormform ask questions.json --open
brainstormform progress bf-...            # what has been answered so far
brainstormform add bf-... followups.json  # add questions based on those answers
brainstormform wait bf-... --timeout 600  # resolves only when you press Finish
```

The agent can loop `progress` and `add` as many times as it wants. New questions
drop into the open form without disturbing what you have already answered. Read
more in [docs/live-sessions.md](docs/live-sessions.md).

## Dictation and phone access

Typing works with the standard install. Dictation is optional and uses FFmpeg
and whisper.cpp with the multilingual base model on the form host. After
[setting up local dictation](docs/install.md#optional-local-dictation), run:

```bash
brainstormform speech status
```

On a phone, open the form through an HTTPS Tailscale Serve proxy and allow
microphone access when you first choose **Dictate**. The browser sends the
recording to the form host, where FFmpeg and Whisper process it in memory. The
result goes directly into the original field and saves through the normal
autosave. See [mobile navigation and dictation](docs/live-sessions.md#mobile-question-mode)
for details.

## Works with your agent

Any agent that can run a shell command can use the CLI. For MCP clients there is
also a stdio server, and `brainstormform setup` detects and configures the ones
it finds:

```bash
brainstormform setup                 # Claude Code, Codex, opencode, Cursor, Gemini CLI
brainstormform setup --target codex  # just one
```

It installs the skill, writes the MCP entry (backing up any config first), and
runs a health check. Manual snippets for every client live in
[docs/mcp.md](docs/mcp.md). The MCP server exposes `ask_questions`,
`read_answers`, `add_questions` and `wait_for_answers`. Agents can also check
dictation status and manage installation offers through `speech_settings`.

### Tell your agent when to use it

The skill installed by `setup` teaches the agent to choose between Brainstormform
and its built-in question tool: small and static goes to the built-in tool, while
more than a few questions, sections, uploads or live follow-ups come here. It
also advises the agent to use the superpowers **brainstorming** skill as a front
end for creative work — recommended, not required. A copy is bundled in
`skills/brainstorming/` and installed by the same command when you don't already
have one. To install them on their own:

```bash
brainstormform install-skill
```

## Question types

`single` · `multi` · `visual` · `text` · `textarea` · `number` · `scale` ·
`boolean` · `file` · `matrix` · `rank`

Questions support Markdown help text, conditional `showIf`, and suggestions.
The full format is in [docs/schema.md](docs/schema.md).

## Privacy & trust

- **No telemetry or cloud transcription.** Dictation audio goes to the form
  host and stays in memory during processing. Browser text entered into an
  answer is saved through the usual autosave.
- The server binds to loopback on a random port and protects each session with a
  random token. It checks request hosts and caps upload sizes.
- Sessions live in `$XDG_RUNTIME_DIR`. When the agent reads the answers the form
  server stops, but the files stay for 24 h so a late or repeated read still
  works; then they are removed. `stop <id>` deletes a session at once.
- Run `brainstormform doctor` to see a health check and the exact paths the tool
  can touch: [what it touches on disk](docs/install.md#what-it-touches-on-disk).
- Releases publish checksums (`SHA256SUMS`) and are cut from tagged commits.

## Documentation

- [Install](docs/install.md)
- [Question format](docs/schema.md)
- [CLI reference](docs/cli.md)
- [MCP setup](docs/mcp.md)
- [Live sessions](docs/live-sessions.md)

## Releases

See [CHANGELOG.md](CHANGELOG.md) for shipped features and upcoming changes.
Brainstormform is designed for local, single-user sessions.

## Contributing

Contributions are welcome. The codebase is small and dependency-free, so it is a
good place to start. See [CONTRIBUTING.md](CONTRIBUTING.md).

## License

[MIT](LICENSE)
