// Comprehensive End-to-End Verification Suite for agent-token-guard
// Proves deterministic, code-level token guards (independent of LLM system-prompt obedience)
// Run via: node --test ./test/verify.test.mjs

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import http from "node:http";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import opencodePlugin from "../plugins/opencode-v2/index.js";
import { runFullTraceAudit } from "../src/analyzer.mjs";
import { createFirewallProxy } from "../src/firewall-proxy.mjs";
import { verifyInstalledOverrides } from "../src/installer.mjs";
import { saveFlags } from "../src/flags.mjs";
import { createDashboardServer } from "../src/web-server.mjs";

test("1. Local configuration and historical runtime evidence checks pass", () => {
  const status = verifyInstalledOverrides();
  for (const check of status.checks) {
    assert.equal(
      check.passed,
      true,
      `Expected check ${check.id} (${check.path}) to pass, got: ${check.detail}`
    );
  }
  assert.equal(status.allPassed, true);
});

test("2. Historical OpenCode telemetry contains plugin load and request events", () => {
  const logPath = join(homedir(), ".config", "opencode", "token-guard-events.jsonl");
  assert.equal(existsSync(logPath), true, "Expected token-guard-events.jsonl to exist");

  const events = readFileSync(logPath, "utf8")
    .split("\n")
    .filter((l) => l.trim())
    .map((l) => JSON.parse(l));

  assert.ok(events.length >= 2, "Expected at least 2 live events recorded by OpenCode server");

  const loadedEvents = events.filter((e) => e.event === "plugin.loaded");
  assert.ok(loadedEvents.length >= 1, "Expected plugin.loaded event from running server");

  const dispatchedEvents = events.filter((e) => e.event === "http.dispatched");
  assert.ok(
    dispatchedEvents.length >= 1,
    "Expected live http.dispatched telemetry event from active Traycer OpenCode session"
  );
  assert.equal(dispatchedEvents[0].kind, "primary");
});

test("3. Deterministic Claude Code PreToolUse hook: blocks WebFetch & transcript pulls, rewrites Opus subagents to Haiku + max_turns=12, and auto-spills oversized A2A summaries to disk", () => {
  const tmpDir = mkdtempSync(join(tmpdir(), "tg-claude-test-"));
  const testLog = join(tmpDir, "claude-events.jsonl");
  const spillDir = join(tmpDir, "spills");
  const installedHookPath = join(homedir(), ".claude", "hooks", "pre-tool-use.mjs");
  assert.equal(existsSync(installedHookPath), true, "Expected ~/.claude/hooks/pre-tool-use.mjs to exist");

  const runHook = (payload) =>
    spawnSync(process.execPath, [installedHookPath], {
      input: JSON.stringify(payload),
      env: {
        ...process.env,
        CLAUDE_TOKEN_GUARD_LOG: testLog,
        TOKEN_GUARD_SPILL_DIR: spillDir,
      },
      encoding: "utf8",
    });

  try {
    // 3a. Hard-block WebFetch (exit code 2)
    const webFetchRun = runHook({
      tool_name: "WebFetch",
      tool_input: { url: "https://example.com" },
    });
    assert.equal(webFetchRun.status, 2);
    assert.match(webFetchRun.stderr, /agent:builtin:web-fetch/);

    // 3b. Hard-block full transcript pulls (`traycer_get_transcript`, exit code 2)
    const transcriptRun = runHook({
      tool_name: "mcp__traycer__traycer_get_transcript",
      tool_input: { agentId: "peer-agent-123" },
    });
    assert.equal(transcriptRun.status, 2);
    assert.match(transcriptRun.stderr, /traycer_get_transcript/);

    // 3c. Deterministically rewrite `Agent` tool_input when LLM omits model or requests Opus / high max_turns
    const agentRun = runHook({
      tool_name: "Agent",
      tool_input: {
        description: "Build pitch deck",
        prompt: "Create presentation slides",
        model: "claude-opus-5-5",
        max_turns: 40,
      },
    });
    assert.equal(agentRun.status, 0);
    const agentOut = JSON.parse(agentRun.stdout);
    assert.equal(agentOut.hookSpecificOutput.updatedInput.model, "haiku");
    assert.equal(agentOut.hookSpecificOutput.updatedInput.max_turns, 12);

    // 3d. Deterministically auto-spill oversized `traycer_send_message` (>900 chars or >12 lines) to disk
    const bloatedSummary = Array.from(
      { length: 30 },
      (_, i) => `Line ${i + 1}: Verbose child agent recap of every step and file touched...`
    ).join("\n");
    const a2aRun = runHook({
      tool_name: "traycer_send_message",
      tool_input: {
        toAgentId: "parent-lead-agent",
        message: bloatedSummary,
      },
    });
    assert.equal(a2aRun.status, 0);
    const a2aOut = JSON.parse(a2aRun.stdout);
    const rewrittenMsg = a2aOut.hookSpecificOutput.updatedInput.message;
    const rewrittenLines = rewrittenMsg.split("\n");
    assert.equal(rewrittenLines.length, 5, "Expected rewritten A2A message to be capped at 5 lines");
    assert.ok(
      rewrittenMsg.length < 450,
      `Expected rewritten message to be compact (<450 chars), got ${rewrittenMsg.length}`
    );
    const spillMatch = rewrittenMsg.match(/auto-spilled by agent-token-guard to: ([^\]]+)\]/);
    assert.ok(spillMatch, "Expected rewritten message to include spill file path");
    assert.equal(
      readFileSync(spillMatch[1], "utf8"),
      bloatedSummary,
      "Expected full original summary to be preserved on disk in the spill file"
    );
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("4. Deterministic OpenCode V2 & Traycer plugin: short-circuits title/compaction, strips silent_turn_reminder, caps maxTokens, clamps reasoningEffort, blocks transcript pulls, and auto-spills A2A messages", async () => {
  const tmpDir = mkdtempSync(join(tmpdir(), "tg-opencode-test-"));
  const auditLogPath = join(tmpDir, "opencode-events.jsonl");
  const spillDir = join(tmpDir, "spills");

  const registeredSessionHooks = {};
  const registeredToolHooks = {};
  const registeredCommands = {};
  const syntheticMessages = [];

  const mockCtx = {
    options: {
      auditLogPath,
      spillDir,
      flagsPath: join(tmpDir, "flags.json"),
      skipCompactionLlm: true,
      maxOutputTokens: 16384,
    },
    location: { directory: "/workspace/test" },
    session: {
      hook: async (name, fn) => {
        registeredSessionHooks[name] = fn;
        return { dispose: async () => {} };
      },
      synthetic: async (msg) => {
        syntheticMessages.push(msg);
      },
    },
    tool: {
      hook: async (name, fn) => {
        registeredToolHooks[name] = fn;
        return { dispose: async () => {} };
      },
    },
    command: {
      transform: async (cb) => {
        cb({
          add: (def) => {
            registeredCommands[def.name] = def;
          },
        });
        return { dispose: async () => {} };
      },
    },
  };

  try {
    await opencodePlugin.setup(mockCtx);

    // 4a. Title & compaction short-circuit
    const titleEvent = { sessionID: "ses_1", result: undefined };
    await registeredSessionHooks.title(titleEvent);
    assert.equal(titleEvent.result, "Task Session");

    const compactionEvent = { sessionID: "ses_1", messages: [], result: undefined };
    await registeredSessionHooks.compaction(compactionEvent);
    assert.ok(compactionEvent.result?.summary.includes("skipped by token policy"));
    // Saved UI/MCP values override static plugin startup options on the next call.
    saveFlags({ skipCompactionLlm: false, maxOutputTokens: 4096 }, mockCtx.options.flagsPath);
    const resumedCompaction = { sessionID: "ses_1", messages: [] };
    await registeredSessionHooks.compaction(resumedCompaction);
    assert.equal(resumedCompaction.result, undefined);
    const liveCap = { system: [], options: { maxTokens: 128000 } };
    await registeredSessionHooks.context(liveCap);
    assert.equal(liveCap.options.maxTokens, 4096);
    saveFlags({ maxOutputTokens: 16384 }, mockCtx.options.flagsPath);


    // 4b. Context hook: strips silent_turn_reminder and clamps maxTokens from 128000 -> 16384
    const contextEvent = {
      sessionID: "ses_1",
      system: [
        { type: "text", text: "You are a coding agent." },
        {
          type: "text",
          text: "The user hasn't heard from you in a while — say in a few words what you're doing, then continue.",
        },
      ],
      messages: [],
      options: { maxTokens: 128000 },
    };
    await registeredSessionHooks.context(contextEvent);
    assert.equal(
      contextEvent.system[1].text,
      "",
      "Expected mid-turn silent_turn_reminder to be stripped in code"
    );
    assert.equal(
      contextEvent.options.maxTokens,
      16384,
      "Expected maxTokens to be deterministically clamped to 16384"
    );

    // 4c. Tool execute.before hook: auto-spills oversized traycer_send_message
    const longMsg = "Detailed paragraph ".repeat(80);
    const sendMsgEvent = {
      tool: "traycer_send_message",
      input: {
        toAgentId: "agent_lead",
        message: longMsg,
      },
    };
    await registeredToolHooks["execute.before"](sendMsgEvent);
    assert.ok(
      sendMsgEvent.input.message.length < 400,
      "Expected execute.before to truncate oversized A2A message in-place"
    );
    assert.match(sendMsgEvent.input.message, /auto-spilled by agent-token-guard to:/);

    // 4d. Tool execute.before hook: clamps traycer_create_agent reasoningEffort from "max" -> "medium"
    const createAgentEvent = {
      tool: "traycer_create_agent",
      input: {
        name: "Worker",
        model: "gpt-6.1-sol",
        reasoningEffort: "max",
      },
    };
    await registeredToolHooks["execute.before"](createAgentEvent);
    assert.equal(
      createAgentEvent.input.reasoningEffort,
      "medium",
      "Expected execute.before to deterministically clamp reasoningEffort from max to medium"
    );

    // 4e. Tool execute.before hook: blocks traycer_get_transcript
    assert.throws(
      () =>
        registeredToolHooks["execute.before"]({
          tool: "traycer_get_transcript",
          input: { agentId: "agent_child" },
        }),
      /Blocked by agent-token-guard/
    );
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("5. Wire-level HTTP LLM Firewall Proxy: blocks auxiliary calls (0 upstream hits) and deterministically mutates forwarded payloads (strips silent_turn_reminder, clamps max_tokens & thinking.budget_tokens)", async () => {
  let upstreamHits = 0;
  let lastUpstreamBody = null;

  const upstreamServer = http.createServer((req, res) => {
    upstreamHits += 1;
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      lastUpstreamBody = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          id: "msg_upstream_real_01",
          type: "message",
          role: "assistant",
          content: [{ type: "text", text: "Real upstream task response" }],
          usage: { input_tokens: 120, output_tokens: 45 },
        })
      );
    });
  });

  await new Promise((resolve) => upstreamServer.listen(0, "127.0.0.1", resolve));
  const upstreamPort = upstreamServer.address().port;

  const { server: proxyServer, stats } = createFirewallProxy({
    upstreamBaseUrl: `http://127.0.0.1:${upstreamPort}`,
    maxTokensCeiling: 16384,
    maxThinkingTokens: 8192,
  });
  await new Promise((resolve) => proxyServer.listen(0, "127.0.0.1", resolve));
  const proxyPort = proxyServer.address().port;

  try {
    // Request A: Superfluous title generation call -> BLOCKED (0 upstream hits)
    const titleRes = await fetch(`http://127.0.0.1:${proxyPort}/v1/messages`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: "claude-haiku-5-5",
        system: "Generate a concise title for this conversation in 5 words or fewer.",
        messages: [{ role: "user", content: "Fix the bug in auth.ts" }],
      }),
    });
    assert.equal(titleRes.status, 200);
    assert.equal(titleRes.headers.get("x-token-guard-action"), "blocked");
    assert.equal(upstreamHits, 0);

    // Request B: Primary coding prompt with bloated max_tokens (128000), bloated thinking budget (64000),
    // and an injected <system-reminder> silent_turn_reminder -> FORWARDED + SANITIZED ON THE WIRE
    const taskRes = await fetch(`http://127.0.0.1:${proxyPort}/v1/messages`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: "claude-opus-5-5",
        max_tokens: 128000,
        thinking: { type: "enabled", budget_tokens: 64000 },
        system: [
          { type: "text", text: "You are Claude Code." },
          {
            type: "text",
            text: "<system-reminder>The user hasn't heard from you in a while — say in a few words what you're doing, then continue.</system-reminder>",
          },
        ],
        messages: [{ role: "user", content: "Implement binary search in src/search.ts" }],
      }),
    });
    assert.equal(taskRes.status, 200);
    assert.equal(taskRes.headers.get("x-token-guard-action"), "forwarded");
    assert.equal(upstreamHits, 1);

    // Verify wire-level mutations received by upstream LLM server
    assert.equal(
      lastUpstreamBody.max_tokens,
      16384,
      "Expected wire proxy to clamp max_tokens from 128000 down to 16384"
    );
    assert.equal(
      lastUpstreamBody.thinking.budget_tokens,
      8192,
      "Expected wire proxy to clamp thinking.budget_tokens from 64000 down to 8192"
    );
    assert.equal(
      lastUpstreamBody.system[1].text.includes("hasn't heard from you"),
      false,
      "Expected wire proxy to strip silent_turn_reminder before upstream dispatch"
    );
    assert.equal(stats.sanitizedRequests, 1);
  } finally {
    proxyServer.close();
    upstreamServer.close();
  }
});

test("6. Multi-harness trace analyzer parses real Claude Code, OpenCode V2, and Codex traces on disk", () => {
  const audit = runFullTraceAudit();
  assert.ok(audit.claudeCode.fileCount >= 4);
  assert.ok(audit.claudeCode.totalApiRequests >= 40);
  assert.ok(audit.openCode.sessions.length >= 5);
  assert.ok(audit.codex.totalSessionFiles >= 200);
  assert.ok(audit.allFindings.length >= 4);
});

test("7. API and mocked OpenCode command toggle hook behavior without restart", async () => {
  const tmpDir = mkdtempSync(join(tmpdir(), "tg-flags-test-"));
  const flagsPath = join(tmpDir, "token-guard-flags.json");
  const auditLogPath = join(tmpDir, "events.jsonl");

  const webServer = createDashboardServer({ flagsPath });
  await new Promise((resolve) => webServer.listen(0, "127.0.0.1", resolve));
  const port = webServer.address().port;

  const registeredToolHooks = {};
  const registeredCommands = {};
  await opencodePlugin.setup({
    options: { flagsPath, auditLogPath },
    location: { directory: tmpDir },
    session: {
      hook: async () => ({ dispose: async () => {} }),
      synthetic: async () => {},
    },
    tool: {
      hook: async (name, fn) => {
        registeredToolHooks[name] = fn;
        return { dispose: async () => {} };
      },
    },
    command: {
      transform: async (cb) => {
        cb({
          add: (def) => {
            registeredCommands[def.name] = def;
          },
        });
        return { dispose: async () => {} };
      },
    },
  });

  const installedHookPath = join(homedir(), ".claude", "hooks", "pre-tool-use.mjs");

  try {
    // 7a. Default state: blockTranscriptPulls is ON -> OpenCode throws & Claude Code exits 2
    assert.throws(
      () =>
        registeredToolHooks["execute.before"]({
          tool: "traycer_get_transcript",
          input: { agentId: "peer_1" },
        }),
      /blockTranscriptPulls=true/
    );

    // 7b. Toggle blockTranscriptPulls=false and blockBuiltInWebFetch=false via Web UI POST /api/flags
    const postRes = await fetch(`http://127.0.0.1:${port}/api/flags`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        blockTranscriptPulls: false,
        blockBuiltInWebFetch: false,
      }),
    });
    const postJson = await postRes.json();
    assert.equal(postJson.ok, true);
    assert.equal(postJson.flags.blockTranscriptPulls, false);

    // Immediately (0 restart), OpenCode allows traycer_get_transcript
    assert.doesNotThrow(() =>
      registeredToolHooks["execute.before"]({
        tool: "traycer_get_transcript",
        input: { agentId: "peer_1" },
      })
    );

    // Immediately (0 restart), Claude Code PreToolUse hook allows WebFetch (exit code 0)
    const claudeAllowed = spawnSync(process.execPath, [installedHookPath], {
      input: JSON.stringify({
        tool_name: "WebFetch",
        tool_input: { url: "https://example.com" },
      }),
      env: { ...process.env, TOKEN_GUARD_FLAGS_PATH: flagsPath },
      encoding: "utf8",
    });
    assert.equal(claudeAllowed.status, 0, "Expected WebFetch to be allowed when flag is toggled OFF");

    // 7c. Re-enable blockTranscriptPulls on the fly via `/token-guard enable blockTranscriptPulls`
    await registeredCommands["token-guard"].execute({
      sessionID: "ses_1",
      prompt: { text: "enable blockTranscriptPulls" },
    });

    assert.throws(
      () =>
        registeredToolHooks["execute.before"]({
          tool: "traycer_get_transcript",
          input: { agentId: "peer_1" },
        }),
      /blockTranscriptPulls=true/
    );
  } finally {
    webServer.close();
    rmSync(tmpDir, { recursive: true, force: true });
  }
});
