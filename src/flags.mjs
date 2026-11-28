// Shared Hot-Reloaded Feature Flag Store for agent-token-guard
// Read on every hook/proxy invocation from ~/.config/opencode/token-guard-flags.json
// so changes take effect immediately across Traycer, OpenCode V2, Claude Code, and the Firewall Proxy
// with zero process restarts.

import { existsSync, mkdirSync, readFileSync, writeFileSync, renameSync, rmSync } from "node:fs";
import { randomUUID } from "node:crypto";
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

export function readFlagState(flagsPath = process.env.TOKEN_GUARD_FLAGS_PATH || DEFAULT_FLAGS_PATH) {
  const flags = { ...DEFAULT_FLAGS };
  if (!existsSync(flagsPath)) return { flags, warning: null };
  try {
    const raw = JSON.parse(readFileSync(flagsPath, "utf8"));
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new TypeError("Expected a JSON object");
    const rejected = [];
    for (const [key, value] of Object.entries(raw)) {
      try { validateFlags({ [key]: value }); flags[key] = value; }
      catch { rejected.push(key); }
    }
    return { flags, warning: rejected.length ? "Invalid or unknown stored policy values were ignored; defaults are shown for invalid values." : null };
  } catch {
    return { flags, warning: "Policy file could not be read. Default values are shown." };
  }
}

export function loadFlags(flagsPath) { return readFlagState(flagsPath).flags; }

export function validateFlags(partial) {
  if (!partial || typeof partial !== "object" || Array.isArray(partial)) {
    throw new TypeError("Flags must be a JSON object");
  }
  const ranges = {
    maxOutputTokens: [256, 262144], maxA2aChars: [100, 100000],
    maxA2aLines: [1, 1000], maxSubagentTurns: [1, 1000],
  };
  for (const [key, value] of Object.entries(partial)) {
    if (!Object.hasOwn(DEFAULT_FLAGS, key)) throw new TypeError(`Unknown flag: ${key}`);
    if (typeof DEFAULT_FLAGS[key] === "boolean" && typeof value !== "boolean") {
      throw new TypeError(`${key} must be a boolean`);
    }
    if (ranges[key]) {
      const [min, max] = ranges[key];
      if (!Number.isInteger(value) || value < min || value > max) {
        throw new TypeError(`${key} must be an integer from ${min} to ${max}`);
      }
    }
    if (key === "enforcedSubagentModel" && !["haiku", "sonnet", "opus"].includes(value)) {
      throw new TypeError("enforcedSubagentModel must be haiku, sonnet, or opus");
    }
  }
  return partial;
}

export function saveFlags(
  partialFlags,
  flagsPath = process.env.TOKEN_GUARD_FLAGS_PATH || DEFAULT_FLAGS_PATH
) {
  validateFlags(partialFlags);
  mkdirSync(dirname(flagsPath), { recursive: true });
  const lockPath = `${flagsPath}.lock`;
  try {
    writeFileSync(lockPath, String(process.pid), { flag: "wx", mode: 0o600 });
  } catch (cause) {
    if (cause.code !== "EEXIST") throw cause;
    // Never silently overwrite another process's independent policy update.
    const error = new Error("Policy is being updated by another process. Retry the save; remove a stale .lock file only after confirming its writer stopped.");
    error.code = "TOKEN_GUARD_BUSY";
    throw error;
  }
  const temporary = `${flagsPath}.${randomUUID()}.tmp`;
  try {
    const updated = { ...loadFlags(flagsPath), ...partialFlags };
    validateFlags(updated);
    writeFileSync(temporary, JSON.stringify(updated, null, 2) + "\n", { mode: 0o600 });
    renameSync(temporary, flagsPath);
    return updated;
  } finally {
    rmSync(temporary, { force: true });
    rmSync(lockPath, { force: true });
  }
}
