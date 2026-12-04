# CLI reference

```
brainstormform <command> [options]
```

## ask

Start a form and print its URL. Returns immediately.

```bash
brainstormform ask questions.json --open
# {"sessionId":"bf-...","url":"http://127.0.0.1:PORT/s/TOKEN","pid":1234,
#  "profile":{...},"profileHint":"Tailor your questions to this profile. ..."}
```

The `profile` field is a short summary of the [user profile](profile.md), and
`profileHint` tells the agent to read the full profile (or to onboard the user
first).

Reads from a file, or from stdin when passed `-` or nothing.

| Flag | Meaning |
| --- | --- |
| `--open` / `--no-open` | Open the browser (default: open) |
| `--keep` | Copy the session, with uploads, to `./brainstormform-<id>/` |
| `--out [dir]` | Write questions, uploads and answers to `dir` (default `.brainstormform/<id>/`), with repo-relative paths |
| `--commit` | With `--out`, `git add` + commit the result |
| `--archive` | Copy the session to `$XDG_STATE_HOME/brainstormform/<id>/` and append to the archive index |
| `--force` | Allow `--out`/`export` to overwrite a non-empty directory |
| `--from <id>` | Seed the new form's defaults with a past session's answers |
| `--preset <name>` | Load a bundled question bank instead of a file (try `discovery`) |
| `--save-profile` | On submit, store the answers as the global user profile (use with `--preset profile`) |
| `--on-submit "cmd"` | Run a shell command when the user presses Finish |
| `--idle-timeout s` | Shut the server down after this long with no activity (default 3600) |
| `--max-upload MB` | Per-file upload limit (default 25) |

## progress

Print what the user has answered so far, without ending the session.

```bash
brainstormform progress bf-...
# { sessionId, status, revision, progressRevision, changed, answered, answers, other, notes, skipped, url }

brainstormform progress bf-... --since 4   # also lists which ids changed since progressRevision 4
```

`answers` is always the full current set — a read never hides earlier answers.
The server increments `progressRevision` on every save and records which question
ids changed; `--since` narrows the `changed` list to the ids updated after that
revision (empty when already up to date). `--format json|md` works here too.

## add

Append questions to a running form. The user sees them appear immediately.

```bash
brainstormform add bf-... /tmp/followups.json
# { "revision": 2, "questionCount": 7 }
```

The fragment can be an array of questions, or `{ "questions": [...] }`, or
`{ "categories": [...] }`. Existing questions cannot be changed. Appending after
the user has finished returns an error (exit 4) — start a new session instead.

## wait / get

```bash
brainstormform wait bf-... --timeout 600   # block until Finish, print answers
brainstormform get bf-...                  # non-blocking poll (exit 4 while open)
```

`wait` exits `3` on timeout (call it again) and `5` if the server exited.
`--timeout 0` returns immediately, which is handy for polling without blocking.
`wait`, `get` and `export` accept `--format json|md` for a compact or Markdown
answer payload.

## export / archive

```bash
brainstormform export bf-... --to ./answers   # materialise a finished session
brainstormform export bf-... --to ./answers --force
brainstormform archive list                   # list archived sessions
```

## install-skill

Install the agent skill that tells agents when to use Brainstormform instead of
their built-in question tool. It also installs the bundled superpowers
`brainstorming` skill (see [install.md](install.md)) unless a copy is already
present.

```bash
brainstormform install-skill                       # all detected agents
brainstormform install-skill --target agents       # ~/.agents/skills
brainstormform install-skill --target opencode     # ~/.config/opencode/skills
brainstormform install-skill --target claude       # ~/.claude/skills
brainstormform install-skill --dir ./skills        # anywhere
```

## Session management

| Command | Purpose |
| --- | --- |
| `list` | Active and finished sessions |
| `stop <id>` | Kill the server and delete the session at once |
| `resume <id>` | Restart the server for a session whose process exited |
| `cleanup` | Remove dead, unsubmitted sessions |

Reading the final answers (`wait`, `get`, `progress` after Finish) stops the form
server but keeps the session files for 24 h, so `get <id>` keeps working. Old
sessions whose server is gone are removed automatically when a new one starts.

## profile

Read and write the machine-wide [user profile](profile.md) that agents use to
tailor questions.

```bash
brainstormform profile                      # profile + summary
brainstormform profile path                 # where it is stored
printf '{"experience":"senior"}' | brainstormform profile set -
brainstormform profile clear
```

## Other

`mcp` (run as an MCP server), `schema`, `guide`, `profile`, `version`, `help`.

## Exit codes

| Code | Meaning |
| --- | --- |
| `0` | Success |
| `1` | Error (bad input, unknown session) |
| `3` | `wait` timed out |
| `4` | Session still open / append rejected because it is closed |
| `5` | Server exited before submission |

## Optional dictation settings

`ask` adds `speech` to its response alongside the existing session fields.
`brainstormform speech status` reports the same
`{ available, reason, installationPreference, canOfferInstall }`. The status
is determined by a local check. `installationPreference` is `unset`,
`accepted` or `declined`. A working manually configured chain stays available
with any preference.

An agent calls `brainstormform speech claim` before offering installation.
Ask only if it returns an `offerId`. The ID expires after ten minutes.
After the user decides, call `brainstormform speech accept <offerId>` or
`brainstormform speech decline <offerId>`. Call
`brainstormform speech release <offerId>` to abandon the offer without a
decision. The commands record preferences and never install software.
A user can reset a refusal in the form's Settings. See
[installation](install.md#optional-local-dictation) for setup and repair.
