// OpenCode V2 & Traycer Server Plugin: block-auxiliary-llm-calls
// Reads live feature flags on every hook invocation from ~/.config/opencode/token-guard-flags.json
// so any flag can be toggled on the fly via the Web UI, CLI, or `/token-guard` slash command
// with zero restart required.

import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  renameSync,
  rmSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

const DEFAULT_AUDIT_LOG = join(
  homedir(),
  ".config",
  "opencode",
  "token-guard-events.jsonl"
);

const DEFAULT_SPILL_DIR = join(
  homedir(),
  ".config",
  "opencode",
  "token-guard-spills"
);

const DEFAULT_FLAGS_PATH = join(
  homedir(),
  ".config",
  "opencode",
  "token-guard-flags.json"
);

const DEFAULT_FLAGS = {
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

const SILENT_REMINDER_REGEX =
  /The user hasn't heard from you in a while[^<\n]*/gi;

function loadLiveFlags(flagsPath, pluginOptions = {}) {
  let fileFlags = {};
  if (flagsPath && existsSync(flagsPath)) {
    try {
      const stored = JSON.parse(readFileSync(flagsPath, "utf8"));
      if (stored && typeof stored === "object" && !Array.isArray(stored)) {
        for (const [key, value] of Object.entries(stored)) {
          if (!Object.hasOwn(DEFAULT_FLAGS, key) || typeof value !== typeof DEFAULT_FLAGS[key]) continue;
          const ranges = { maxOutputTokens: [256, 262144], maxA2aChars: [100, 100000], maxA2aLines: [1, 1000], maxSubagentTurns: [1, 1000] };
          if (ranges[key] && (!Number.isInteger(value) || value < ranges[key][0] || value > ranges[key][1])) continue;
          if (key === "enforcedSubagentModel" && !["haiku", "sonnet", "opus"].includes(value)) continue;
          fileFlags[key] = value;
        }
      }
    } catch {
      // ignore parse errors
    }
  }
  return {
    ...DEFAULT_FLAGS,
    ...(pluginOptions.skipCompactionLlm !== undefined
      ? { skipCompactionLlm: Boolean(pluginOptions.skipCompactionLlm) }
      : {}),
    ...(pluginOptions.maxOutputTokens !== undefined
      ? { maxOutputTokens: Number(pluginOptions.maxOutputTokens) }
      : {}),
    ...fileFlags,
  };
}

function saveLiveFlags(flagsPath, updates) {
  mkdirSync(dirname(flagsPath), { recursive: true });
  const lockPath = `${flagsPath}.lock`;
  try { writeFileSync(lockPath, String(process.pid), { flag: "wx", mode: 0o600 }); }
  catch (err) {
    if (err.code === "EEXIST") throw new Error("Token Guard policy is busy; retry the update.");
    throw err;
  }
  const temporary = `${flagsPath}.${process.pid}.${Date.now()}.tmp`;
  try {
    const next = { ...loadLiveFlags(flagsPath), ...updates };
    writeFileSync(temporary, JSON.stringify(next, null, 2) + "\n", { mode: 0o600 });
    renameSync(temporary, flagsPath);
    return next;
  } finally { rmSync(temporary, { force: true }); rmSync(lockPath, { force: true }); }
}

function recordAuditEvent(logPath, entry) {
  try {
    mkdirSync(dirname(logPath), { recursive: true });
    appendFileSync(
      logPath,
      JSON.stringify({
        timestamp: new Date().toISOString(),
        pid: process.pid,
        ...entry,
      }) + "\n"
    );
  } catch {
    // Non-fatal
  }
}

export default {
  id: "block-auxiliary-llm-calls",
  async setup(ctx) {
    const logPath =
      ctx?.options?.auditLogPath ||
      process.env.OPENCODE_TOKEN_GUARD_LOG ||
      DEFAULT_AUDIT_LOG;

    const spillDir =
      ctx?.options?.spillDir ||
      process.env.TOKEN_GUARD_SPILL_DIR ||
      DEFAULT_SPILL_DIR;

    const flagsPath =
      ctx?.options?.flagsPath ||
      process.env.TOKEN_GUARD_FLAGS_PATH ||
      DEFAULT_FLAGS_PATH;

    let blockedTitleCount = 0;
    let blockedCompactionCount = 0;
    let spilledA2aCount = 0;
    let strippedRemindersCount = 0;
    let dispatchedPrimaryCount = 0;

    const initialFlags = loadLiveFlags(flagsPath, ctx?.options);
    recordAuditEvent(logPath, {
      event: "plugin.loaded",
      pluginId: "block-auxiliary-llm-calls",
      directory: ctx?.location?.directory ?? null,
      flagsPath,
      flags: initialFlags,
    });

    // 1. Short-circuit title-generation LLM calls (when blockTitleGeneration === true)
    await ctx.session.hook("title", (event) => {
      const flags = loadLiveFlags(flagsPath, ctx?.options);
      if (!flags.blockTitleGeneration) return;
      if (!event.result) {
        event.result = "Task Session";
      }
      blockedTitleCount += 1;
      recordAuditEvent(logPath, {
        event: "request.blocked",
        kind: "title",
        sessionID: event.sessionID,
        model: event.model ?? null,
        reason: "Short-circuited by blockTitleGeneration flag",
      });
    });

    // 2. Intercept compaction calls (when skipCompactionLlm === true)
    await ctx.session.hook("compaction", (event) => {
      const flags = loadLiveFlags(flagsPath, ctx?.options);
      if (flags.skipCompactionLlm && !event.result) {
        event.result = {
          summary:
            "Automatic LLM compaction summary skipped by token policy. Refer to retained recent messages and on-disk artifacts.",
        };
        blockedCompactionCount += 1;
        recordAuditEvent(logPath, {
          event: "request.blocked",
          kind: "compaction",
          sessionID: event.sessionID,
          model: event.model ?? null,
          reason: "Short-circuited by skipCompactionLlm flag",
        });
      } else {
        recordAuditEvent(logPath, {
          event: "request.compaction_observed",
          kind: "compaction",
          sessionID: event.sessionID,
          model: event.model ?? null,
          messageCount: Array.isArray(event.messages) ? event.messages.length : 0,
        });
      }
    });

    // 3. Deterministic Context Sanitizer & Output Token Ceiling
    await ctx.session.hook("context", (event) => {
      const flags = loadLiveFlags(flagsPath, ctx?.options);

      if (flags.stripSilentTurnReminders && Array.isArray(event.system)) {
        for (const part of event.system) {
          if (
            typeof part?.text === "string" &&
            SILENT_REMINDER_REGEX.test(part.text)
          ) {
            part.text = part.text.replace(SILENT_REMINDER_REGEX, "");
            strippedRemindersCount += 1;
          }
        }
      }

      if (
        flags.clampMaxOutputTokens &&
        event.options &&
        typeof event.options === "object"
      ) {
        const cap = Number(flags.maxOutputTokens || 16384);
        if (!event.options.maxTokens || event.options.maxTokens > cap) {
          event.options.maxTokens = cap;
        }
      }
    });

    // 4. Deterministic Tool Call Enforcement (execute.before)
    if (ctx?.tool?.hook) {
      await ctx.tool.hook("execute.before", (event) => {
        const flags = loadLiveFlags(flagsPath, ctx?.options);
        const toolName = String(event.tool || "");
        const input = event.input;
        if (!input || typeof input !== "object") return;

        // 4a. Auto-spill oversized A2A messages (`traycer_send_message`) to disk
        if (
          flags.autoSpillA2aMessages &&
          (toolName === "traycer_send_message" ||
            toolName.endsWith("_traycer_send_message"))
        ) {
          const msg = String(input.message || "");
          const lines = msg.split("\n");
          const maxChars = Number(flags.maxA2aChars || 900);
          const maxLines = Number(flags.maxA2aLines || 12);
          if (msg.length > maxChars || lines.length > maxLines) {
            mkdirSync(spillDir, { recursive: true });
            const spillFile = join(
              spillDir,
              `a2a-msg-${Date.now()}-${Math.random().toString(36).slice(2, 7)}.md`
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

            input.message = compactMessage;
            spilledA2aCount += 1;
            recordAuditEvent(logPath, {
              event: "tool.a2a_spilled",
              tool: toolName,
              originalChars: msg.length,
              originalLines: lines.length,
              newChars: compactMessage.length,
              spillFile,
            });
          }
        }

        // 4b. Deterministically clamp reasoningEffort on child agents
        if (
          flags.clampReasoningEffort &&
          (toolName === "traycer_create_agent" ||
            toolName === "traycer_configure_agent" ||
            toolName.endsWith("_traycer_create_agent") ||
            toolName.endsWith("_traycer_configure_agent"))
        ) {
          const effort = String(input.reasoningEffort || "").toLowerCase();
          const allowHigh = String(input.name || "").includes("[ALLOW_HIGH]");
          if (!allowHigh && (effort === "max" || effort === "high")) {
            const originalEffort = input.reasoningEffort;
            input.reasoningEffort = "medium";
            recordAuditEvent(logPath, {
              event: "tool.effort_clamped",
              tool: toolName,
              originalEffort,
              enforcedEffort: "medium",
            });
          }
        }

        // 4c. Hard-block raw full-transcript pulls (`traycer_get_transcript`)
        if (
          flags.blockTranscriptPulls &&
          (toolName === "traycer_get_transcript" ||
            toolName.endsWith("_traycer_get_transcript")) &&
          process.env.TOKEN_GUARD_ALLOW_TRANSCRIPT !== "1"
        ) {
          recordAuditEvent(logPath, {
            event: "tool.blocked",
            tool: toolName,
            agentId: input.agentId || null,
            reason: "Blocked full transcript context dump",
          });
          throw new Error(
            "Blocked by agent-token-guard (blockTranscriptPulls=true): pulling a full peer transcript via traycer_get_transcript bloats the parent prompt cache. Run `node bin/cli.mjs flags disable blockTranscriptPulls` from the agent-token-guard repository, or toggle it in the dashboard at http://127.0.0.1:4319 to allow."
          );
        }
      });
    }

    // 5. Observe outgoing HTTP model requests
    await ctx.session.hook("http.request", (event) => {
      if (event.kind === "primary") {
        dispatchedPrimaryCount += 1;
      }
      if (event.request?.headers?.set) {
        event.request.headers.set("x-token-guard-kind", event.kind || "unknown");
      }
      recordAuditEvent(logPath, {
        event: "http.dispatched",
        kind: event.kind,
        sessionID: event.sessionID,
        agent: event.agent ?? null,
        model: event.model ?? null,
      });
    });

    // 6. Register in the OpenCode V2 command API; clients must support routing it.
    if (ctx?.command?.transform) {
      await ctx.command.transform((editor) => {
        editor.add({
          name: "token-guard",
          description:
            "Inspect or toggle agent-token-guard feature flags on the fly (e.g. /token-guard enable|disable <flag>)",
          execute: async ({ sessionID, prompt }) => {
            const raw = (prompt?.text || "").trim();
            const parts = raw.split(/\s+/).filter(Boolean);
            const action = (parts[0] || "status").toLowerCase();
            const target = parts[1];

            let currentFlags = loadLiveFlags(flagsPath, ctx?.options);

            if (action === "enable" && target) {
              if (target === "all") {
                currentFlags = saveLiveFlags(flagsPath, {
                  blockTitleGeneration: true,
                  stripSilentTurnReminders: true,
                  clampMaxOutputTokens: true,
                  autoSpillA2aMessages: true,
                  clampReasoningEffort: true,
                  blockTranscriptPulls: true,
                  blockBuiltInWebFetch: true,
                });
              } else if (Object.hasOwn(DEFAULT_FLAGS, target) && typeof DEFAULT_FLAGS[target] === "boolean") {
                currentFlags = saveLiveFlags(flagsPath, { [target]: true });
              }
            } else if (action === "disable" && target) {
              if (target === "all") {
                currentFlags = saveLiveFlags(flagsPath, {
                  blockTitleGeneration: false,
                  skipCompactionLlm: false,
                  stripSilentTurnReminders: false,
                  clampMaxOutputTokens: false,
                  autoSpillA2aMessages: false,
                  clampReasoningEffort: false,
                  blockTranscriptPulls: false,
                  blockBuiltInWebFetch: false,
                });
              } else if (Object.hasOwn(DEFAULT_FLAGS, target) && typeof DEFAULT_FLAGS[target] === "boolean") {
                currentFlags = saveLiveFlags(flagsPath, { [target]: false });
              }
            } else if (action === "skip-compaction") {
              currentFlags = saveLiveFlags(flagsPath, {
                skipCompactionLlm: target === "on",
              });
            }

            if (ctx?.session?.synthetic) {
              await ctx.session.synthetic({
                sessionID,
                text: `[agent-token-guard] status: active | blocked_titles=${blockedTitleCount} | blocked_compactions=${blockedCompactionCount} | spilled_a2a=${spilledA2aCount} | stripped_reminders=${strippedRemindersCount} | primary_requests=${dispatchedPrimaryCount} | flags=${JSON.stringify(currentFlags)}`,
              });
            }
          },
        });
      });
    }
  },
};
