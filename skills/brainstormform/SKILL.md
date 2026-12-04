---
name: brainstormform
description: Decide between an agent's built-in question tool and Brainstormform, and drive the Brainstormform live form. Use when a task needs user input during planning or brainstorming — requirements gathering, scope decisions, design choices, naming, prioritisation, or any "ask the user" moment. Also use for "ask me questions", "brainstorm this with me", "interview me", "I want to answer a lot of questions", "let me pick from options", "collect my preferences", "ask follow-ups based on my answers", or when a single question needs file or image uploads.
---

# Brainstormform

Brainstormform opens a paginated web form on `127.0.0.1` where a user answers any
number of questions. Answers are saved as the user types, you can read them
mid-session and append follow-ups, and you only get the "done" signal when the
user presses Finish.

## Pair with the brainstorming skill (recommended)

For creative work, the **brainstorming skill** (superpowers: `brainstorming`) is
a useful front end: it helps classify the task and draw out intent, requirements
and design before you build. You are not required to use it — reach for it when
the task warrants it. When you do, Brainstormform is the question surface:
instead of asking clarifying questions one at a time, open a live form so the
user can answer them all in one sitting, with categories, files and conditional
follow-ups.

If the brainstorming skill is not installed, Brainstormform provides a copy.
`brainstormform install-skill` installs both skills into your agent's skill
directory (the bundled brainstorming copy is skipped when one is already there).

## Personalize the questions

Before writing questions, know who you are writing them for.

- `ask`/`ask_questions` returns a short `profile` summary. Read the **full**
  profile once with `brainstormform profile` (CLI) or `get_profile` (MCP), and
  tailor wording to it. For follow-up forms in the same session the profile is
  already in your context — do not fetch it again.
- No profile yet (`configured: false`, or `profile.profileHint` says so)? Ask for
  one first, then continue:

  ```bash
  brainstormform ask --preset profile --save-profile --open
  brainstormform wait bf-...
  ```

  MCP: `ask_questions({ preset: "profile", saveAsProfile: true })`.

- Tailor by `experience`: `new`/`learning` → plain language, define jargon, add
  context and examples, split the hard questions into smaller ones; `professional`
  → normal technical language; `senior`/`expert` → terse and precise, skip basics.
- Honour `languageLevel` (`plain`/`standard`/`technical`), `detail`
  (`brief`/`normal`/`detailed`) and `examples`.
- Write question text in the profile's `language` when set.

## First: pick the right tool

Use the **built-in question tool** when the exchange is small and static:

- 1–6 questions, asked once.
- No categories, no file uploads, no follow-ups.
- A quick yes/no or "pick one of three" during ordinary work.

Use **Brainstormform** when any of these are true:

- More than ~6 questions, or the count is unclear up front.
- The questions naturally split into categories or sections.
- The user needs to upload files or images.
- You want to ask follow-ups **based on** earlier answers while they answer.
- It is a deliberate brainstorming or requirements-gathering session.
- The user asked for it ("ask me lots of questions", "interview me").

Rule of thumb: if you would have to drop good questions to fit the built-in
tool's limit, use Brainstormform instead.

## Check it is available

```bash
brainstormform version
```

If it is missing, fall back to the built-in question tool and say so.

## One-shot form (no follow-ups)

```bash
brainstormform ask questions.json --open
# -> {"sessionId":"bf-...","url":"http://127.0.0.1:PORT/s/TOKEN","pid":123}
brainstormform wait bf-... --timeout 600      # answers JSON on stdout when finished
```

`wait` exits 3 on timeout — just call it again. Add `--format json` for a
compact id→value map or `--format md` for Markdown. After the answers are read
the form server stops, but the answers stay readable with `get <id>` for 24 h.
Pass `--keep`, `--out` or `--archive` for a lasting copy.

## Live form (read answers, add follow-ups)

This is the reason to use Brainstormform for a real brainstorm:

```bash
brainstormform ask questions.json --open      # start
brainstormform progress bf-...                # what the user has answered so far
brainstormform progress bf-... --since 4      # also list ids changed since progressRevision 4
brainstormform add bf-... followups.json      # append questions based on their answers
brainstormform wait bf-... --timeout 600      # block until they press Finish
```

Typical loop: start with a broad category, read `progress`, then `add` targeted
follow-ups while the user is still answering. You can repeat this several times.
`ask --from <prevId>` seeds a new form with a past session's answers. Once the
user presses Finish the session closes; if you still need input, start a new
session.

## MCP tools (preferred when available)

- `ask_questions({ title, categories | questions, open })` → `{ sessionId, url }`
- `read_answers({ sessionId, format?, since? })` → answers so far + status
- `add_questions({ sessionId, questions | categories })` → append follow-ups
- `wait_for_answers({ sessionId, timeoutSeconds, format? })` → final answers

Prefer MCP over the CLI. Read the `brainstormform://guide` resource for the full
format.

## Local dictation setup

The opening response includes `speech`. A working chain enables dictation in
supported secure browsers regardless of the installation preference. Opening a
form, checking status and recording never install anything.

1. If `speech.canOfferInstall` is true on Arch/Omarchy or macOS with Homebrew,
   check the missing pieces on the form host with `command -v ffmpeg`,
   `command -v whisper-cli` and the model path in the installation guide.
   Use the package manager's read-only preview to estimate the download including
   missing dependencies. On Arch run
   `pacman -Sp --needed --print-format '%n %s' <packages>` (sizes in bytes).
   On macOS use `HOMEBREW_NO_AUTO_UPDATE=1 brew install --dry-run <formulae>`,
   then use the corresponding uncached bottle sizes if the preview omits totals.
   Say when the package manager cannot determine a size. The multilingual model
   is about 142 MiB when needed.
2. Before asking the user, run `speech_settings({ action: "claim" })` or
   `brainstormform speech claim`. Ask only if the result includes an `offerId`.
   State which packages and model are needed, the expected download and that
   audio is processed on the form host. Keep typing available while the user
   decides. An offer expires after ten minutes.
3. On explicit consent, run `accept` with that exact `offerId` and wait for
   success before installing. On refusal run `decline` immediately and continue
   the form. Use `release` when you abandon an offer without a decision. A
   declined preference persists until the user resets it in form settings.
4. Install only the required official packages. Use
   `sudo pacman -S --needed whisper-cpp ffmpeg` on Arch/Omarchy or
   `brew install whisper.cpp ffmpeg` on macOS, with already working packages
   omitted. If a probe failed with both binaries installed, identify the
   defective component before proposing a repair.
5. If the multilingual model is missing or defective, download the pinned
   `ggml-base.bin` into a temporary file in
   `${XDG_CONFIG_HOME:-$HOME/.config}/brainstormform/models/`. Use the
   [pinned model download](https://huggingface.co/ggerganov/whisper.cpp/resolve/fb5ed9369c26eaf08392504d8446da431e0fffb9/ggml-base.bin)
   and verify SHA-256
   `60ed5bc3dd14eea856493d334349b405782ddcaf0028d4b5df4088345fba2efe`.
   Rename the verified file atomically to `ggml-base.bin` in the same directory.
   Run `brainstormform speech status` or `speech_settings({ action: "status" })`
   to verify the local conversion and inference chain, then have the form
   refresh speech status in Settings.

If an accepted setup still fails, explain the repair for its current reason.
For `runtime_missing` or `converter_missing`, check the corresponding binary
and the agent and form server's `PATH`. For `model_missing`, check that the
pinned file is readable under the same XDG config root. For `probe_failed`,
check the model checksum and reinstall the defective official package if
needed. Ask before changing installed software or downloading files. For other
hosts, give manual setup instructions if asked and use the same local status
check.

## Waiting for Finish

The user may need many minutes. Do not rely on notifications (many agents, Codex
among them, never show them to you). Follow these rules:

- After `ask_questions`, give the user the url, then call `wait_for_answers`.
  While it returns `"status": "open"`, call it again with the same `sessionId`.
  Never end your turn while the form is open, unless the user tells you to stop.
- **Claude Code:** MCP `wait_for_answers` blocks until Finish. With the CLI, run
  `brainstormform wait <id> --timeout 3000` with `run_in_background: true`; you
  are notified when it exits.
- **Codex:** call MCP `wait_for_answers` in a loop. Each call returns after at
  most 50 s unless setup configured `--max-wait`; that is normal, call again.
  CLI fallback: `brainstormform wait <id> --timeout 50`, repeated.
- **If your turn ended anyway:** when the user says they finished, call
  `read_answers` (MCP) or `brainstormform get <id>`. The answers stay readable for
  24 h after Finish. The form also shows the user a message to send you if you
  are not reading.
You can also attach a code or design example to a question, a category or an
option with `preview` — see "Show, don't just tell" below.

## Question format

Run `brainstormform guide` for the full format. Summary: `categories` hold
`questions`; types are `single`, `multi`, `visual`, `text`, `textarea`, `number`,
`scale`, `boolean`, `file`, `matrix`, `rank`; `showIf` shows a question
conditionally; every question accepts a free-text `note`.

Give each question an optional `explanation` (Markdown) with the context that
makes it easy to answer: a sentence on why it matters, `[links](https://…)`
(open in a new tab), and images. Images can be `https://` URLs or local files
under the directory you run `ask` from, e.g. `![mockup](./mock.png)` — generate a
mockup or take a screenshot into that directory and reference it. The older name
`content` is an alias for `explanation`.

## Show, don't just tell

When the answer is easier to judge by seeing it, attach a `preview` — a code or
design example — to a question, a category, or a single option:

```jsonc
{ "preview": { "language": "html", "title": "Hero mockup",
  "code": "<section style=\"padding:40px\"><h1>Ship it</h1></section>" } }
```

The user gets a **View example** button that opens a Preview/Code pop-up, with a
Desktop/Tablet/Mobile toggle so they can check the design at each size. Use it to
propose two or three designs and let the user pick — put a `preview` on each
`visual` option. Prefer `html` (and `svg`, `markdown`) because those render live;
`css`, `js`, `ts`, `tsx`, `jsx`, `vue` and `svelte` show as code only, so build
designs in HTML and offer to port them afterwards. `code` can be inline or a local
`src` file. Add `"alwaysOpen": true` for a preview that should sit inline, and
`"theme": true` to follow the form's dark/light mode.

To let the user compare designs, make a `visual` question whose options carry a
`preview` and no `image`: each card shows a live thumbnail, and the pop-up pages
through the options with a **Choose this design** button (see
`examples/design-compare.json`). Put `recommended` on the design you advise.

Design example checklist:

- Real, specific content (names, prices, copy) — never lorem ipsum.
- A full HTML document per option, styled with Tailwind classes or plain HTML
  (plain HTML gets clean base styles automatically).
- Design for 1280 px wide and make sure it still works at 390 px: the user can
  switch Desktop / Tablet / Mobile.
- Keep each preview self-contained and under about 30 KB inline; use `src` for
  larger files.
- Give every preview and option a short `title` / `label` the user can refer to.

## Quality rules

- Ask real, decision-ready questions — not filler to hit a count.
- Group related questions into categories.
- Mark only genuinely required questions as `required: true`.
- **Recommend an answer.** Add `recommended` with a one-sentence
  `recommendedWhy` to nearly every `single`, `multi`, `visual`, `boolean` and
  `scale` question where you have a sensible default. The form preselects
  matching options and adds a **Recommended** badge. Saved answers, **Skip**,
  **You decide**, and explicit defaults take precedence. Users can edit their
  selection before confirming. Fields without matching options offer **Use recommended**.
- Use Markdown pipe tables in intros, explanations, and Markdown previews for
  comparisons. Use fenced code when you want to show the Markdown source.
- Read `delegated` in the answers: those are questions the user answered with
  **You decide**. Choose for them, then tell the user what you chose and why.
- Prefer `single`/`multi` with concrete options over open text; add `allowOther`
  when options may not cover everything.
- Tell the user they can add a **note** to any question, and read the `notes`
  map in the answers. A single choice often has no clean correct option; the note
  is where the nuance goes, so ask questions that invite it.
- Use `scale` for intensity and `boolean` for yes/no.
- Add `showIf` so the form stays short and relevant.
- Keep `id`s stable and readable; you reference them in `showIf` and answers.
- Do not duplicate what you already know.
