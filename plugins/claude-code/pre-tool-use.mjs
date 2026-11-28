#!/usr/bin/env node
// Deterministic Claude Code PreToolUse Hook for agent-token-guard
// Reads live feature flags from ~/.config/opencode/token-guard-flags.json on every call
// so flags can be toggled on the fly without restarting Claude Code or Traycer.

import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

const LOG_PATH =
  process.env.CLAUDE_TOKEN_GUARD_LOG ||
  join(homedir(), ".claude", "token-guard-events.jsonl");

const SPILL_DIR =
  process.env.TOKEN_GUARD_SPILL_DIR ||
  join(homedir(), ".claude", "token-guard-spills");

const FLAGS_PATH =
  process.env.TOKEN_GUARD_FLAGS_PATH ||
  join(homedir(), ".config", "opencode", "token-guard-flags.json");

const DEFAULT_FLAGS = {
  autoSpillA2aMessages: true,
  maxA2aChars: 900,
  maxA2aLines: 12,
  clampReasoningEffort: true,
  enforcedSubagentModel: "haiku",
  maxSubagentTurns: 12,
  blockTranscriptPulls: true,
  blockBuiltInWebFetch: true,
};

function loadFlags() {
  if (!existsSync(FLAGS_PATH)) return { ...DEFAULT_FLAGS };
  try {
    const stored = JSON.parse(readFileSync(FLAGS_PATH, "utf8"));
    const flags = { ...DEFAULT_FLAGS };
    if (stored && typeof stored === "object" && !Array.isArray(stored)) {
      const ranges = { maxA2aChars: [100, 100000], maxA2aLines: [1, 1000], maxSubagentTurns: [1, 1000] };
      for (const [key, value] of Object.entries(stored)) {
        if (!Object.hasOwn(DEFAULT_FLAGS, key) || typeof value !== typeof DEFAULT_FLAGS[key]) continue;
        if (ranges[key] && (!Number.isInteger(value) || value < ranges[key][0] || value > ranges[key][1])) continue;
        if (key === "enforcedSubagentModel" && !["haiku", "sonnet", "opus"].includes(value)) continue;
        flags[key] = value;
      }
    }
    return flags;
  } catch {
    return { ...DEFAULT_FLAGS };
  }
}

function logEvent(entry) {
  try {
    mkdirSync(dirname(LOG_PATH), { recursive: true });
    appendFileSync(
      LOG_PATH,
      JSON.stringify({ timestamp: new Date().toISOString(), ...entry }) + "\n"
    );
  } catch {
    // ignore logging error
  }
}

let payload = {};
try {
  const raw = readFileSync(0, "utf8").trim();
  if (raw) payload = JSON.parse(raw);
} catch {
  // empty or non-JSON stdin
}

const flags = loadFlags();
const toolName =
  payload.tool_name || payload.tool || process.env.CLAUDE_TOOL_NAME || "";
const toolInput = payload.tool_input || payload.input || {};

// 1. Hard-block WebFetch (when blockBuiltInWebFetch === true)
if (flags.blockBuiltInWebFetch && toolName === "WebFetch") {
  logEvent({
    event: "pre_tool_use.blocked",
    tool: "WebFetch",
    url: toolInput.url || null,
    reason: "Blocked hidden agent:builtin:web-fetch LLM summarization call",
  });
  process.stderr.write(
    "Blocked by agent-token-guard (~/.claude/settings.json): built-in WebFetch spawns an extra LLM summarization request (agent:builtin:web-fetch). Use curl -sL via Bash (piped to head, rg, or python3) or toggle blockBuiltInWebFetch=false in agent-token-guard UI.\n"
  );
  process.exit(2);
}

// 2. Hard-block full transcript pulls (`traycer_get_transcript`)
if (
  flags.blockTranscriptPulls &&
  (toolName === "traycer_get_transcript" ||
    toolName.endsWith("__traycer_get_transcript")) &&
  process.env.TOKEN_GUARD_ALLOW_TRANSCRIPT !== "1"
) {
  logEvent({
    event: "pre_tool_use.blocked",
    tool: toolName,
    agentId: toolInput.agentId || null,
    reason: "Blocked full peer transcript pull into parent context window",
  });
  process.stderr.write(
    "Blocked by agent-token-guard (blockTranscriptPulls=true): pulling a full peer transcript via traycer_get_transcript bloats the parent prompt cache. Read the peer's output artifact/file directly or toggle blockTranscriptPulls=false in agent-token-guard UI.\n"
  );
  process.exit(2);
}

// 3. Deterministic rewrite of `Agent` / `Task` subagent calls (when clampReasoningEffort === true)
if (flags.clampReasoningEffort && (toolName === "Agent" || toolName === "Task")) {
  const updatedInput = { ...toolInput };
  let modified = false;
  const promptText = String(toolInput.prompt || "");
  const allowOpus = promptText.includes("[ALLOW_OPUS]");
  const requestedModel = String(toolInput.model || "").toLowerCase();
  const maxTurns = Number(
    process.env.TOKEN_GUARD_MAX_SUBAGENT_TURNS || flags.maxSubagentTurns || 12
  );

  if (!allowOpus && (!requestedModel || requestedModel.includes("opus"))) {
    updatedInput.model = flags.enforcedSubagentModel || "haiku";
    modified = true;
  }

  if (!updatedInput.max_turns || Number(updatedInput.max_turns) > maxTurns) {
    updatedInput.max_turns = maxTurns;
    modified = true;
  }

  if (modified) {
    logEvent({
      event: "pre_tool_use.rewritten",
      tool: toolName,
      originalModel: toolInput.model || "default(inherited)",
      enforcedModel: updatedInput.model,
      enforcedMaxTurns: updatedInput.max_turns,
    });
    process.stdout.write(
      JSON.stringify({
        hookSpecificOutput: {
          hookEventName: "PreToolUse",
          permissionDecision: "allow",
          permissionDecisionReason:
            "agent-token-guard deterministically enforced subagent model and max_turns cap",
          updatedInput,
        },
      })
    );
    process.exit(0);
  }
}

// 4. Deterministic auto-spill & truncation of oversized A2A messages (`traycer_send_message`)
if (
  flags.autoSpillA2aMessages &&
  (toolName === "traycer_send_message" ||
    toolName.endsWith("__traycer_send_message"))
) {
  const msg = String(toolInput.message || "");
  const lines = msg.split("\n");
  const maxChars = Number(
    process.env.TOKEN_GUARD_MAX_A2A_CHARS || flags.maxA2aChars || 900
  );
  const maxLines = Number(
    process.env.TOKEN_GUARD_MAX_A2A_LINES || flags.maxA2aLines || 12
  );

  if (msg.length > maxChars || lines.length > maxLines) {
    mkdirSync(SPILL_DIR, { recursive: true });
    const spillFile = join(
      SPILL_DIR,
      `a2a-message-${Date.now()}-${Math.random().toString(36).slice(2, 7)}.md`
    );
    writeFileSync(spillFile, msg, "utf8");

    const previewLines = lines
      .map((l) => l.trim())
      .filter(Boolean)
      .slice(0, 4)
      .map((l) => (l.length > 60 ? l.slice(0, 57) + "..." : l));
    const compactMessage = [
      ...previewLines,
      `[Full message (${msg.length} chars, ${lines.length} lines) auto-spilled by agent-token-guard to: ${spillFile}]`,
    ].join("\n");

    const updatedInput = {
      ...toolInput,
      message: compactMessage,
    };

    logEvent({
      event: "pre_tool_use.a2a_spilled",
      tool: toolName,
      originalChars: msg.length,
      originalLines: lines.length,
      newChars: compactMessage.length,
      spillFile,
    });

    process.stdout.write(
      JSON.stringify({
        hookSpecificOutput: {
          hookEventName: "PreToolUse",
          permissionDecision: "allow",
          permissionDecisionReason:
            "agent-token-guard auto-spilled oversized A2A message to disk and truncated inline payload to <=5 lines",
          updatedInput,
        },
      })
    );
    process.exit(0);
  }
}

logEvent({
  event: "pre_tool_use.allowed",
  tool: toolName || "unknown",
});
process.exit(0);
