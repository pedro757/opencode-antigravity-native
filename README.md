# Google Antigravity for OpenCode

Use Google's Antigravity agent in OpenCode's native terminal UI: the normal
composer, transcript, `/models` picker, and permission prompts. No patched
OpenCode build, separate OpenCode service, or separate UI is required.

## Install

Requires OpenCode v2 (tested with **2.4.4**) and the official
[Antigravity CLI](https://antigravity.google/docs/cli/acp) (`agy` on the OpenCode
server's `PATH`, tested with **1.5.24**). Sign in with `agy` (or
`agy acp --login` over SSH) if you haven't already. The plugin does not read or
copy sign-in tokens.

Clone this repo somewhere outside your project, for example:

```sh
git clone https://github.com/pedro757/opencode-antigravity-native.git \
  "$HOME/.config/opencode/antigravity-native"
```

Add the plugin path to the `plugins` array in your global
`~/.config/opencode/opencode.jsonc`. Keep any existing entries:

```jsonc
{
  "plugins": ["./antigravity-native"]
}
```

In OpenCode, run `/reload` if needed, open `/models`, and select a model under
**Google Antigravity**. The plugin lists the models and thinking levels offered
by your `agy acp` session. Use `/variants` to change the thinking level or
restore **Default** for the selected model. Send a text prompt with **Enter**.
OpenCode displays the selected variant next to the model and applies it before
dispatching each turn. A separately launched `agy` uses its own effort setting
when reopening the conversation.

Session titles use OpenCode's built-in title agent when `agents.title.model` is
set to a non-Antigravity model. When a session has no title yet, the bridge also
applies native conversation titles reported by Antigravity (`session_info_update`).

## Plugin options

Configure optional behavior on the plugin entry in `opencode.jsonc`:

```jsonc
{
  "plugins": [
    {
      "package": "./antigravity-native",
      "options": {
        "mode": "auto",
        "allowSubagents": false,
        "fullAccess": false,
        "additionalDirectories": [],
        "systemPromptAppend": "",
        "cleanDeletedSessions": false
      }
    }
  ]
}
```

- `mode`: Default Antigravity execution mode under `--sandbox` for non-Plan
  agents (`"default"`, `"accept-edits"`, or `"auto"`). Defaults to `"default"`.
  Use `/agy-mode` to override per session.
- `fullAccess`: Launches `agy acp --dangerously-skip-permissions` (no terminal
  sandbox or approval prompts) for non-Plan agents. OpenCode's Plan agent always
  uses a sandboxed ACP process in Plan mode. Off by default.
- `allowSubagents`: Opts in to delegating OpenCode subagents to Antigravity.
- `additionalDirectories`: Extra workspace directories passed via `--add-dir`
  and ACP `additionalDirectories` when supported.
- `systemPromptAppend`: Optional text appended via ACP
  `_meta.antigravity.systemPrompt.append` when supported.
- `cleanDeletedSessions`: When `true`, deletes the underlying saved Antigravity
  conversation (`agy conversations clean --yes <id>`) when an OpenCode session
  is deleted. Temporary model-discovery conversations are always cleaned up.

## How it works

The plugin runs the official `agy acp` subprocess over stdio. Antigravity owns
its system prompt, tools, and conversation state. The plugin forwards new,
interactive text prompts and displays replies and tool activity in OpenCode.
It requests Antigravity's `--sandbox` mode at launch (unless `fullAccess: true`);
sandbox availability depends on the host and CLI version.

**Permissions:** Antigravity decides which actions to ask about. OpenCode can
deny or present an approval prompt for those actions (including multi-hunk
`edit_file` diff previews on `agy` 1.5.22+), but it cannot intercept actions
Antigravity doesn't ask about. Set rules you want applied to all Antigravity
actions in Antigravity's `/permissions`. OpenCode's Plan agent always requests
Antigravity's native Plan mode.

This is an experimental third-party integration. It uses OpenCode TUI
internals that can change between releases. Submit from the composer; use
OpenCode's queue shortcut to wait for the next turn. On `agy` 1.5+ a plain-text
follow-up can steer a running turn. Headless runs are not supported. The
interactive check is not a security boundary against another local API client.
See Google's
[ACP documentation](https://antigravity.google/docs/ide/extensions/acp) and
[terms](https://antigravity.google/terms) for applicable usage limits.

## Fork a session

OpenCode's `/fork` (and `better-sidechats` `/btw` / `/side`) copies the
transcript to the chosen point. On `agy` 1.5.23+, when a fork matches the
parent session's current tip, the plugin uses native ACP `session/fork` to
branch Antigravity's conversation directly without re-serializing history. For
mid-conversation forks, diverged parents, or older `agy` versions, it falls back
to starting a new Antigravity conversation seeded with the copied conversation
text (up to the 64 KB history budget). Later messages continue in the new
conversation.

## Work in a session

- Attach files in the native composer. The bridge sends supported image and
  audio blocks directly, embeds small text files, and supplies other files as
  links to private temporary copies.
- The prompt footer shows context tokens and percentage in OpenCode’s usual
  format (from ACP `usage_update`), plus a live `N/M steps` progress badge while
  Antigravity tracks multi-step work (`update_steps` / `plan`).
- Answer Antigravity questions (including multi-select array fields and URL-mode
  prompts) in OpenCode's built-in question menu. Use `/agy-answer` to refresh
  pending questions.
- `/agy-work` shows task steps, reported subagent and `run_workflow` updates,
  child transcripts when Antigravity exposes them, and recent background
  replies. `/agy-stop` also stops detached work.
- `/agy-usage` displays your Antigravity 5-hour and weekly quota limits using
  `agy usage --json` (`agy` 1.5.22+).
- `/agy-mode` switches the current session's Antigravity execution mode
  (`default`, `accept-edits`, `auto`, or `full-access` when enabled).
- `/agy-cmd` opens a searchable picker of Antigravity slash commands and skills
  advertised by `available_commands_update` (such as `/goal`, `/boost`,
  `/teamwork`, `/swarm`, `/grill-me`, `/learn`, and installed skills).
- `/agy-attach` attaches an existing saved Antigravity CLI conversation
  (`session/list` + `session/resume`) to the current OpenCode session.
- `/agy-auth` shows available authentication methods, SSH sign-in guidance
  (`agy acp --login`), and optional ACP logout.
- The next prompt picks up a side-chat result brought back by `better-sidechats`.
  On switching back from another provider, rewinding past a delivered prompt,
  or losing a native session (including `-32002` errors on active RPCs),
  Antigravity rebuilds automatically from OpenCode's retained history.
- OpenCode's `/compact` uses Antigravity's native command when the session
  advertises it. `/agy-clear` starts a new Antigravity conversation while
  leaving the visible OpenCode transcript intact.

## Delegate from another OpenCode session

Subagent support is opt-in. Replace the existing plugin entry with this object
and add the agent under `agents` in `opencode.jsonc`. Choose a model listed
under **Google Antigravity** in `/models`:

```jsonc
{
  "plugins": [
    { "package": "./antigravity-native", "options": { "allowSubagents": true } }
  ],
  "agents": {
    "antigravity": {
      "description": "Use Google Antigravity for an explicitly requested coding task.",
      "mode": "subagent",
      "model": "antigravity-acp/gemini-4-hydrogen"
    }
  }
}
```

In an OpenCode session running a different model, ask it to use the
`antigravity` subagent. OpenCode opens a child session and reports its result
back to the parent. Antigravity receives the delegated task, not the parent's
transcript, and uses the same `agy` sign-in. Google
[does not support agent-driven delegation on consumer plans](https://github.com/google-antigravity/antigravity-cli/issues/1493#issuecomment-6814901159).

## Test

```sh
python3 test-tui.py
python3 test-tui.py --full-access
python3 test-tui.py --subagent enabled
python3 test-tui.py --subagent disabled
python3 test-tui.py --subagent override
python3 test-tui.py --fork
python3 test-tui.py --features
python3 test-tui.py --variants
python3 test-tui.py --selection
python3 test-tui.py --reload
python3 test-tui.py --upgrades
```

The TUI tests need `tmux`, OpenCode, and Node.js and use mock agents in a temporary
workspace. `python3 test-tui.py --real-catalog` optionally checks real model
discovery with your existing local sign-in; it does not send a prompt.
