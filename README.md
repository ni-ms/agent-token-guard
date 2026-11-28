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
   - Logs all blocked/dispatched requests by `kind` (`primary`, `title`, `compaction`, `generate`) to `~/.config/opencode/token-guard-events.jsonl` and exposes `/token-guard`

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
