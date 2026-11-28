# Ticket B: Rust Claude Code PreToolUse hook (crate desktop/hook)

Repo root: /Users/nikms/.traycer/worktrees/ni-ms__agent-token-guard/traycer-witty-rabbit-b0c10b384fe4
Always: export CARGO_TARGET_DIR=/Volumes/SanDisk/cargo-target/token-guard  (internal disk is nearly full)
Build/test only your crate: cargo test -p token-guard-hook  (run from desktop/)

## Goal
A native binary `token-guard-hook` that is a byte-for-byte behavioural replacement for
plugins/claude-code/pre-tool-use.mjs. Claude Code runs this hook on EVERY tool call; Node costs
~20 ms per call to start. Target: < 3 ms per call.

## You own (only edit these)
desktop/hook/**. Do not add heavy deps: serde + serde_json only (already in Cargo.toml). No tokio.

## Behaviour to replicate exactly (read the .mjs; it is ~250 lines)
- Read JSON payload from stdin (tool_name/tool, tool_input/input); tolerate empty/invalid stdin.
- Load flags from TOKEN_GUARD_FLAGS_PATH or ~/.config/opencode/token-guard-flags.json, with the same per-key validation/defaults as the .mjs loadFlags.
- Same four rules, same order, same env overrides (TOKEN_GUARD_ALLOW_TRANSCRIPT, TOKEN_GUARD_MAX_SUBAGENT_TURNS, TOKEN_GUARD_MAX_A2A_CHARS/LINES, spill dir), same stderr messages, same exit codes (2 = block, 0 = allow), same stdout hookSpecificOutput JSON.
- Same JSONL event lines appended to the same log path, including the tokensSaved/savingsModel fields.

## Acceptance
- cargo test -p token-guard-hook passes with tests for each rule (run the binary with stdin fixtures and a temp HOME / flags path)
- Add test/hook-parity.test.mjs (node --test) that runs BOTH the .mjs hook and the release binary on the same fixtures and asserts identical exit code, stdout JSON and logged event (ignoring timestamp/spill filename). It should skip if the binary isn't built.
- Write per-call timing (Node vs Rust, 50 runs each) to desktop/briefs/B-results.md

Reply to the lead in <=5 lines: done/blocked, changed paths, checks pass/fail, blockers.
