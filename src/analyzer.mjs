// Multi-Harness Trace Analyzer for Claude Code, OpenCode V2, Codex, and Traycer
// Zero external npm dependencies; uses Node fs/child_process + sqlite3 CLI when available.

import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

function walkJsonlFiles(dir, results = []) {
  if (!existsSync(dir)) return results;
  let entries = [];
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return results;
  }
  for (const entry of entries) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      walkJsonlFiles(full, results);
    } else if (entry.isFile() && entry.name.endsWith(".jsonl")) {
      results.push(full);
    }
  }
  return results;
}

export function analyzeClaudeCodeTraces(home = homedir()) {
  const projectsDir = join(home, ".claude", "projects");
  const files = walkJsonlFiles(projectsDir);

  const summary = {
    fileCount: files.length,
    totalApiRequests: 0,
    querySources: {},
    models: {},
    inputTokens: 0,
    outputTokens: 0,
    thinkingTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    superfluousFindings: [],
    sessions: [],
  };

  for (const file of files) {
    const relPath = file.replace(projectsDir + "/", "");
    const seenMsgIds = new Set();
    const sessionStats = {
      file: relPath,
      isSubagent: relPath.includes("/subagents/"),
      launchedWithDefaults: null,
      agentType: null,
      querySources: {},
      models: {},
      turns: 0,
      inputTokens: 0,
      outputTokens: 0,
      thinkingTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      silentTurnReminders: 0,
      webFetchSummariesInjected: 0,
    };

    const metaPath = file.replace(/\.jsonl$/, ".meta.json");
    if (existsSync(metaPath)) {
      try {
        const meta = JSON.parse(readFileSync(metaPath, "utf8"));
        sessionStats.launchedWithDefaults = Boolean(meta.launchedWithDefaults);
        sessionStats.agentType = meta.agentType || null;
      } catch {
        // ignore malformed meta
      }
    }

    const lines = readFileSync(file, "utf8").split("\n");
    for (const line of lines) {
      if (!line.trim()) continue;
      let d;
      try {
        d = JSON.parse(line);
      } catch {
        continue;
      }

      if (d.type === "api-request") {
        summary.totalApiRequests += 1;
        const qs = d.querySource || "unknown";
        const model = d.params?.model || "unknown";
        summary.querySources[qs] = (summary.querySources[qs] || 0) + 1;
        summary.models[model] = (summary.models[model] || 0) + 1;
        sessionStats.querySources[qs] = (sessionStats.querySources[qs] || 0) + 1;
        sessionStats.models[model] = (sessionStats.models[model] || 0) + 1;
      }

      if (d.type === "attachment" && d.attachment?.type === "silent_turn_reminder") {
        sessionStats.silentTurnReminders += 1;
      }

      if (d.type === "user" && Array.isArray(d.message?.content)) {
        for (const item of d.message.content) {
          if (
            item?.type === "tool_result" &&
            typeof item.content === "string" &&
            item.content.includes("<tools-used-before-summary>")
          ) {
            sessionStats.webFetchSummariesInjected += 1;
          } else if (item?.type === "tool_result" && Array.isArray(item.content)) {
            const raw = JSON.stringify(item.content);
            if (raw.includes("<tools-used-before-summary>")) {
              sessionStats.webFetchSummariesInjected += 1;
            }
          }
        }
      }

      if (d.type === "assistant" && d.message?.usage) {
        const mid = d.message.id;
        if (mid && !seenMsgIds.has(mid)) {
          seenMsgIds.add(mid);
          const u = d.message.usage;
          const inp = u.input_tokens || 0;
          const out = u.output_tokens || 0;
          const think = u.output_tokens_details?.thinking_tokens || 0;
          const cread = u.cache_read_input_tokens || 0;
          const cwrite = u.cache_creation_input_tokens || 0;

          sessionStats.turns += 1;
          sessionStats.inputTokens += inp;
          sessionStats.outputTokens += out;
          sessionStats.thinkingTokens += think;
          sessionStats.cacheReadTokens += cread;
          sessionStats.cacheWriteTokens += cwrite;

          summary.inputTokens += inp;
          summary.outputTokens += out;
          summary.thinkingTokens += think;
          summary.cacheReadTokens += cread;
          summary.cacheWriteTokens += cwrite;
        }
      }
    }

    if (
      sessionStats.isSubagent &&
      sessionStats.launchedWithDefaults &&
      Object.keys(sessionStats.models).some((m) => m.includes("opus"))
    ) {
      summary.superfluousFindings.push({
        harness: "claude-code",
        category: "subagent_default_opus_inheritance",
        severity: "high",
        file: relPath,
        turns: sessionStats.turns,
        outputTokens: sessionStats.outputTokens,
        cacheReadTokens: sessionStats.cacheReadTokens,
        detail: `Subagent launchedWithDefaults=true inherited Opus for ${sessionStats.turns} turns (${sessionStats.outputTokens.toLocaleString()} output tokens).`,
      });
    }

    if (sessionStats.querySources["agent:builtin:web-fetch"]) {
      summary.superfluousFindings.push({
        harness: "claude-code",
        category: "webfetch_hidden_summarizer",
        severity: "medium",
        file: relPath,
        turns: sessionStats.turns,
        outputTokens: sessionStats.outputTokens,
        detail: `Built-in WebFetch spawned ${sessionStats.querySources["agent:builtin:web-fetch"]} hidden Haiku summarization calls (${sessionStats.outputTokens.toLocaleString()} output tokens).`,
      });
    }

    if (sessionStats.silentTurnReminders > 0) {
      summary.superfluousFindings.push({
        harness: "claude-code",
        category: "silent_turn_reminder_injection",
        severity: "low",
        file: relPath,
        count: sessionStats.silentTurnReminders,
        detail: `Claude Code injected ${sessionStats.silentTurnReminders} mid-turn silent_turn_reminder system prompts forcing chatty progress updates.`,
      });
    }

    summary.sessions.push(sessionStats);
  }

  return summary;
}

export function analyzeOpenCodeTraces(home = homedir()) {
  const candidateDbs = [
    join(home, ".traycer", "host", "opencode", "line-2", "db-81df8832", "opencode.db"),
    join(home, ".local", "share", "opencode", "opencode.db"),
  ].filter((p) => existsSync(p));

  const summary = {
    databasesScanned: candidateDbs,
    sessions: [],
    messageTypes: {},
    totalCostUsd: 0,
    inputTokens: 0,
    outputTokens: 0,
    reasoningTokens: 0,
    cacheReadTokens: 0,
    compactionCount: 0,
    superfluousFindings: [],
  };

  for (const dbPath of candidateDbs) {
    try {
      const sessionsJson = execFileSync(
        "sqlite3",
        [
          "-json",
          dbPath,
          "SELECT id, title, agent, model, cost, tokens_input, tokens_output, tokens_reasoning, tokens_cache_read, tokens_cache_write FROM session_v2;",
        ],
        { encoding: "utf8" }
      ).trim();

      const sessions = sessionsJson ? JSON.parse(sessionsJson) : [];
      for (const s of sessions) {
        let parsedModel = {};
        try {
          parsedModel = JSON.parse(s.model || "{}");
        } catch {
          // ignore
        }
        const entry = {
          id: s.id,
          title: s.title,
          agent: s.agent,
          model: parsedModel,
          cost: Number(s.cost || 0),
          inputTokens: Number(s.tokens_input || 0),
          outputTokens: Number(s.tokens_output || 0),
          reasoningTokens: Number(s.tokens_reasoning || 0),
          cacheReadTokens: Number(s.tokens_cache_read || 0),
          cacheWriteTokens: Number(s.tokens_cache_write || 0),
        };
        summary.sessions.push(entry);
        summary.totalCostUsd += entry.cost;
        summary.inputTokens += entry.inputTokens;
        summary.outputTokens += entry.outputTokens;
        summary.reasoningTokens += entry.reasoningTokens;
        summary.cacheReadTokens += entry.cacheReadTokens;

        if (
          parsedModel.variant === "max" &&
          entry.reasoningTokens > entry.outputTokens
        ) {
          summary.superfluousFindings.push({
            harness: "opencode-v2",
            category: "excessive_max_reasoning_effort",
            severity: "medium",
            sessionId: s.id,
            reasoningTokens: entry.reasoningTokens,
            outputTokens: entry.outputTokens,
            detail: `Session ${s.id} on ${parsedModel.id}#max spent ${entry.reasoningTokens.toLocaleString()} reasoning tokens vs ${entry.outputTokens.toLocaleString()} output tokens.`,
          });
        }
      }

      const msgTypesJson = execFileSync(
        "sqlite3",
        [
          "-json",
          dbPath,
          "SELECT type, count(*) as cnt FROM session_message GROUP BY type;",
        ],
        { encoding: "utf8" }
      ).trim();
      const msgTypes = msgTypesJson ? JSON.parse(msgTypesJson) : [];
      for (const row of msgTypes) {
        summary.messageTypes[row.type] =
          (summary.messageTypes[row.type] || 0) + Number(row.cnt || 0);
        if (row.type === "compaction") {
          summary.compactionCount += Number(row.cnt || 0);
        }
      }
    } catch {
      // table may not exist or sqlite3 unavailable
    }
  }

  if (summary.compactionCount > 0) {
    summary.superfluousFindings.push({
      harness: "opencode-v2",
      category: "automatic_and_background_compaction",
      severity: "medium",
      count: summary.compactionCount,
      detail: `Detected ${summary.compactionCount} full-context compaction summary messages across ${summary.messageTypes.user || 0} user prompts.`,
    });
  }

  return summary;
}

export function analyzeCodexTraces(home = homedir(), maxRecent = 15) {
  const sessionsDir = join(home, ".codex", "sessions");
  const allFiles = walkJsonlFiles(sessionsDir).sort();
  const recentFiles = allFiles.slice(-maxRecent);
  const configPath = join(home, ".codex", "config.toml");

  let conversationDetailMode = null;
  if (existsSync(configPath)) {
    const raw = readFileSync(configPath, "utf8");
    const m = raw.match(/conversationDetailMode\s*=\s*"([^"]+)"/);
    if (m) conversationDetailMode = m[1];
  }

  let inputTokens = 0;
  let cachedInputTokens = 0;
  let outputTokens = 0;
  let reasoningTokens = 0;
  let turnCount = 0;

  for (const file of recentFiles) {
    let lastUsage = null;
    const lines = readFileSync(file, "utf8").split("\n");
    for (const line of lines) {
      if (!line.trim()) continue;
      try {
        const d = JSON.parse(line);
        if (d.type === "event_msg" && d.payload?.type === "token_count") {
          turnCount += 1;
          const info = d.payload?.info?.total_token_usage;
          if (info) lastUsage = info;
        }
      } catch {
        // skip
      }
    }
    if (lastUsage) {
      inputTokens += lastUsage.input_tokens || 0;
      cachedInputTokens += lastUsage.cached_input_tokens || 0;
      outputTokens += lastUsage.output_tokens || 0;
      reasoningTokens += lastUsage.reasoning_output_tokens || 0;
    }
  }

  const findings = [];
  if (conversationDetailMode === "STEPS_PROSE") {
    findings.push({
      harness: "codex",
      category: "prose_step_narration",
      severity: "low",
      detail: `~/.codex/config.toml sets conversationDetailMode = "STEPS_PROSE", causing prose narration across ${turnCount} turns.`,
    });
  }

  return {
    totalSessionFiles: allFiles.length,
    recentSessionsAnalyzed: recentFiles.length,
    conversationDetailMode,
    turnCount,
    inputTokens,
    cachedInputTokens,
    outputTokens,
    reasoningTokens,
    superfluousFindings: findings,
  };
}

export function readLiveGuardEvents(home = homedir()) {
  const paths = [
    join(home, ".config", "opencode", "token-guard-events.jsonl"),
    join(home, ".claude", "token-guard-events.jsonl"),
  ];
  const events = [];
  for (const p of paths) {
    if (!existsSync(p)) continue;
    const lines = readFileSync(p, "utf8").split("\n");
    for (const line of lines) {
      if (!line.trim()) continue;
      try {
        events.push({ sourceFile: p, ...JSON.parse(line) });
      } catch {
        // ignore
      }
    }
  }
  return events;
}

export function runFullTraceAudit(home = homedir()) {
  const claudeCode = analyzeClaudeCodeTraces(home);
  const openCode = analyzeOpenCodeTraces(home);
  const codex = analyzeCodexTraces(home);
  const liveGuardEvents = readLiveGuardEvents(home);

  return {
    generatedAt: new Date().toISOString(),
    claudeCode,
    openCode,
    codex,
    liveGuardEvents,
    allFindings: [
      ...claudeCode.superfluousFindings,
      ...openCode.superfluousFindings,
      ...codex.superfluousFindings,
    ],
  };
}
