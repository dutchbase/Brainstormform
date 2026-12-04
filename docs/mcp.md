# MCP setup

`brainstormform mcp` runs a stdio MCP server with four tools and live
notifications. Any MCP-capable agent can use it.

## Tools

| Tool | Arguments | Returns |
| --- | --- | --- |
| `ask_questions` | the form spec, `open`, `waitSeconds`, `keep`, `preset`, `saveAsProfile` | `{ sessionId, url, profile, speech }` |
| `read_answers` | `sessionId`, `format?`, `since?` | answers so far + `{ status, revision, answered, notes }` |
| `add_questions` | `sessionId`, `questions` or `categories` | `{ revision, questionCount }` |
| `wait_for_answers` | `sessionId`, `timeoutSeconds`, `format?` | final answers after Finish |
| `get_profile` | — | `{ configured, profile, path, summary }` |
| `speech_settings` | `action`, `offerId` for accept, decline or release | Local dictation status or installation offer result |

`ask_questions` starts the form and checks local speech availability. Pass
`waitSeconds` to also wait up to that long for the user to finish.
`wait_for_answers` accepts `timeoutSeconds` (default 600); pass `0` to return
immediately and poll instead of blocking. When the user has not pressed Finish
yet it returns

```json
{ "status": "open", "sessionId": "bf-…", "url": "…", "answered": 3, "total": 12,
  "next": "The user has not pressed Finish yet. Call wait_for_answers again with the same sessionId. Do not end your turn." }
```

and the agent calls it again. `ask_questions` also returns a `next` hint.

### Long waits, cancel and progress

- **Requests run in parallel.** A blocking `wait_for_answers` never holds up
  `read_answers`, `ping` or a second wait.
- **Cancel.** `notifications/cancelled` stops a running wait. The session and
  its answers stay; no response is sent for the cancelled request.
- **Progress.** When the request has `_meta.progressToken`, the server sends
  `notifications/progress` every 15 s ("Waiting for the user: 3 of 12
  answered"), which lets clients that reset their timeout on progress wait longer.
- **Codex.** Codex stops a tool call after its `tool_timeout_sec` (60 s by
  default). When the client is Codex, each wait is therefore capped at 50 s,
  unless the server runs with `mcp --max-wait <seconds>`. `brainstormform setup`
  writes `--max-wait 1700` together with `tool_timeout_sec = 1800`.
- **Answers stay.** After Finish the answers stay readable with `read_answers`
  for 24 h, also when a wait was cancelled or timed out.

To keep responses small, pass `format: "json"` for a compact
`{ answers: { id: value }, notes? }` map, or `format: "md"` for a Markdown
summary. `read_answers` also takes `since: <progressRevision>`; `answers` is
always the full current set, and `changed` lists the ids updated after that
revision. Results are sent as compact JSON text.

Typical flow:

```
ask_questions({ title, categories, open: true })   -> { sessionId, url }
read_answers({ sessionId })                         -> what they answered so far
add_questions({ sessionId, questions: [...] })      -> follow-ups appear live
wait_for_answers({ sessionId, timeoutSeconds: 600 })-> final answers after Finish
```

## Notifications

The server advertises the `resources` capability and exposes each open session
as `brainstormform://session/<id>`. It sends:

- `notifications/resources/updated` when answers change or the session is submitted.
- `notifications/message` log lines (`progress` / `submitted`).

Many clients (Codex among them) do not show these notifications to the model.
Do not rely on them: call `wait_for_answers` again while it returns `open`, or
poll `read_answers`.

A static `brainstormform://guide` resource returns the full question format, so
the tool descriptions can stay short. `brainstormform://profile` returns the
[user profile](profile.md), and the `get_profile` tool returns it with a short
summary. When no profile exists, onboard with
`ask_questions({ preset: "profile", saveAsProfile: true })`.

Questions accept an optional `explanation` — a Markdown context block with links
and images (`content` is an alias). Images may be `https://` URLs or local files
under the directory `ask` runs from.

## Client config

Claude Code:

```bash
claude mcp add brainstormform -- node /abs/path/to/brainstormform/bin/brainstormform mcp
```

opencode (`opencode.json`):

```json
{
  "$schema": "https://opencode.ai/config.json",
  "mcp": {
    "brainstormform": {
      "type": "local",
      "command": ["node", "/abs/path/to/brainstormform/bin/brainstormform", "mcp"],
      "enabled": true
    }
  }
}
```

Codex (`~/.codex/config.toml`):

```toml
[mcp_servers.brainstormform]
command = "node"
args = ["/abs/path/to/brainstormform/bin/brainstormform", "mcp"]
```

## Skill

Install the companion skill so the agent knows *when* to reach for
Brainstormform instead of its built-in question tool:

```bash
brainstormform install-skill
```

See [`skills/brainstormform/SKILL.md`](../skills/brainstormform/SKILL.md).

## Dictation installation offers

`ask_questions` includes `speech` when it returns an open session.
Use `speech_settings({ action: "status" })` to recheck local availability.
`canOfferInstall` indicates an unavailable chain with an unset preference and
no active offer. On a host with a supported install route, call
`speech_settings({ action: "claim" })` before asking permission. Proceed with
the question only if the response contains an `offerId`.

Call the tool again with the same `offerId` and action `accept` after explicit
consent or `decline` after a refusal. Action `release` abandons the offer.
Offers expire after ten minutes. The tool records the user's choice and leaves
installation to the agent. See [local setup](install.md#optional-local-dictation).
