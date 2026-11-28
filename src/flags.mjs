// Shared Hot-Reloaded Feature Flag Store for agent-token-guard
// Read on every hook/proxy invocation from ~/.config/opencode/token-guard-flags.json
// so changes take effect immediately across Traycer, OpenCode V2, Claude Code, and the Firewall Proxy
// with zero process restarts.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

export const DEFAULT_FLAGS_PATH = join(
  homedir(),
  ".config",
  "opencode",
  "token-guard-flags.json"
);

export const DEFAULT_FLAGS = {
  blockTitleGeneration: true,
  skipCompactionLlm: false,
  stripSilentTurnReminders: true,
  clampMaxOutputTokens: true,
  maxOutputTokens: 16384,
  autoSpillA2aMessages: true,
  maxA2aChars: 900,
  maxA2aLines: 12,
  clampReasoningEffort: true,
  enforcedSubagentModel: "haiku",
  maxSubagentTurns: 12,
  blockTranscriptPulls: true,
  blockBuiltInWebFetch: true,
};

export const FLAG_DESCRIPTIONS = {
  blockTitleGeneration:
    "Short-circuit session title generation LLM calls (0 tokens sent)",
  skipCompactionLlm:
    "Short-circuit automatic LLM compaction summaries with a static checkpoint note",
  stripSilentTurnReminders:
    "Strip mid-turn 'The user hasn't heard from you in a while...' system reminders",
  clampMaxOutputTokens:
    "Enforce per-turn output token ceiling (maxOutputTokens: 16,384 instead of 128,000)",
  autoSpillA2aMessages:
    "Auto-spill oversized traycer_send_message (>900 chars or >12 lines) to disk and rewrite inline reply to <=5 lines",
  clampReasoningEffort:
    "Clamp child agent reasoningEffort (max/high -> medium) and rewrite default/Opus Claude Code subagents to Haiku",
  blockTranscriptPulls:
    "Block full peer transcript dumps via traycer_get_transcript",
  blockBuiltInWebFetch:
    "Block Claude Code built-in WebFetch (which spawns a hidden Haiku summarization call)",
};

export function loadFlags(flagsPath = process.env.TOKEN_GUARD_FLAGS_PATH || DEFAULT_FLAGS_PATH) {
  if (!existsSync(flagsPath)) {
    return { ...DEFAULT_FLAGS };
  }
  try {
    const raw = JSON.parse(readFileSync(flagsPath, "utf8"));
    return { ...DEFAULT_FLAGS, ...raw };
  } catch {
    return { ...DEFAULT_FLAGS };
  }
}

export function saveFlags(
  partialFlags,
  flagsPath = process.env.TOKEN_GUARD_FLAGS_PATH || DEFAULT_FLAGS_PATH
) {
  const current = loadFlags(flagsPath);
  const updated = { ...current, ...partialFlags };
  mkdirSync(dirname(flagsPath), { recursive: true });
  writeFileSync(flagsPath, JSON.stringify(updated, null, 2) + "\n", "utf8");
  return updated;
}
