# agent-token-guard

Zero-dependency trace analyzer, auxiliary LLM request blocker plugin, and local HTTP LLM Firewall Proxy for **Traycer**, **Claude Code**, **OpenCode V2**, and **Codex**.

## What It Blocks & Optimizes

1. **Claude Code (`~/.claude/settings.json` + `PreToolUse` Hook)**
   - Blocks non-essential background model calls (`CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1`, `DISABLE_NON_ESSENTIAL_MODEL_CALLS=1`)
   - Disables post-turn prompt-suggestion LLM calls (`CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION=false`)
   - Disables Haiku terminal title generation (`CLAUDE_CODE_DISABLE_TERMINAL_TITLE=1`)
   - Prevents default-launched subagents (`launchedWithDefaults: true`) from inheriting Opus (`CLAUDE_CODE_SUBAGENT_MODEL=claude-haiku-5-5`)
   - Blocks built-in `WebFetch` (`agent:builtin:web-fetch` hidden summarization LLM calls) via a `PreToolUse` hook

2. **OpenCode V2 & Traycer (`~/.config/opencode/opencode.jsonc` + Server Plugin)**
   - Disables predictive background compaction (`compaction.background: false`, which otherwise starts summarizing 60,000 tokens before the context limit)
   - Routes maintenance agents (`title`, `compaction`, `summary`) to a free model (`opencode/big-pickle`)
   - Short-circuits `title` (and optionally `compaction`) hooks inside the OpenCode V2 server so **0 network tokens** are dispatched
   - Logs all blocked/dispatched requests by `kind` (`primary`, `title`, `compaction`, `generate`) to `~/.config/opencode/token-guard-events.jsonl` and registers `/token-guard` in the OpenCode V2 command API

3. **Traycer Multi-Agent (A2A) & Global Instruction Discipline**
   - Caps child handoff replies at `<=5` lines (status, file/artifact paths, check pass/fail, blockers) so verbose summaries never enter and compound inside the parent agent's prompt cache

4. **Local HTTP LLM Firewall Proxy (`agent-token-guard proxy`)**
   - Wire-level proxy for `ANTHROPIC_BASE_URL` / OpenAI-compatible `baseURL` that pattern-matches title generation, prompt suggestion, and web-fetch summarization prompts and returns an instant synthetic `200 OK` (`0` upstream tokens billed).

## CLI Usage

```bash
# Verify all installed overrides & live server plugins
npm run status

# Run full trace audit across ~/.claude/projects, OpenCode SQLite DBs, and ~/.codex/sessions
npm run audit

# Run the automated end-to-end verification test suite
npm test

# Start the local Web Dashboard on http://127.0.0.1:4319
npm run serve

# Start the local HTTP LLM Firewall Proxy on http://127.0.0.1:4318
npm run proxy
```

## Traycer chat command availability

`/token-guard` is registered by the **OpenCode V2 server plugin**. It is not
installed as a universal Traycer slash command. Registration in OpenCode's
`/api/command` response does not establish that Traycer's chat composer routes
that command. Claude Code and Codex chats do not inherit OpenCode commands.
If a chat says the command is unavailable, use the terminal CLI or dashboard.
Sending the same slash text to the model again does not install a command.

From this repository, run these in a terminal (or ask an agent with shell access
to run them):

```bash
# Read the shared flag values without changing them
node bin/cli.mjs flags --json

# Check installed configuration and OpenCode runtime evidence
# This does not prove interception is active in the current Traycer chat.
node bin/cli.mjs status

# Change a shared flag; consumers that read this file see it on their next hook
node bin/cli.mjs flags disable blockTranscriptPulls
node bin/cli.mjs flags enable blockTranscriptPulls

# Open http://127.0.0.1:4319 after starting the control panel
npm run serve
```

The dashboard and CLI edit the shared flag file. They do not install interception
into harnesses that have no token-guard integration. In particular, the OpenCode
plugin does not intercept Codex requests merely because Codex is run in Traycer.
