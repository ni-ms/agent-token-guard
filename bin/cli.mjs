#!/usr/bin/env node
// CLI Entrypoint for agent-token-guard
// Commands:
//   agent-token-guard status                        Verify all installed overrides & live plugin hooks
//   agent-token-guard flags [enable|disable <flag>] View or toggle feature flags on the fly
//   agent-token-guard audit [--json]                Analyze local Claude Code, OpenCode V2, and Codex traces
//   agent-token-guard proxy [--port]                Start local HTTP LLM Firewall Proxy
//   agent-token-guard serve [--port]                Start local Web Dashboard app with live Feature Flag toggles

import { getIntegrationStatus, readGuardEvents } from "../src/integrations.mjs";
import { runFullTraceAudit } from "../src/analyzer.mjs";
import { createFirewallProxy } from "../src/firewall-proxy.mjs";
import { DEFAULT_FLAGS, FLAG_DESCRIPTIONS, loadFlags, saveFlags } from "../src/flags.mjs";
import { verifyInstalledOverrides } from "../src/installer.mjs";
import { createDashboardServer } from "../src/web-server.mjs";

const args = process.argv.slice(2);
const cmd = args[0] || "status";
const asJson = args.includes("--json");

function getFlagValue(flag, fallback) {
  const idx = args.indexOf(flag);
  if (idx !== -1 && args[idx + 1]) return args[idx + 1];
  return fallback;
}

if (cmd === "status") {
  const res = verifyInstalledOverrides();
  if (asJson) {
    console.log(JSON.stringify(res, null, 2));
  } else {
    console.log("=== agent-token-guard: Live Override Verification ===");
    for (const c of res.checks) {
      const tag = c.passed ? "[PASS]" : "[FAIL]";
      console.log(`${tag} ${c.id} (${c.path})\n       ${c.detail}`);
    }
    console.log(
      `\nOverall Status: ${res.allPassed ? "CONFIGURATION / EVIDENCE CHECKS PASSED" : "CHECKS FAILED"}`
    );
  }
  process.exit(res.allPassed ? 0 : 1);
} else if (cmd === "integrations") {
  console.log(JSON.stringify(getIntegrationStatus(), null, 2));
} else if (cmd === "events") {
  console.log(JSON.stringify({ events: readGuardEvents() }, null, 2));
} else if (cmd === "flags") {
  const sub = (args[1] || "list").toLowerCase();
  const target = args[2];
  let flags = loadFlags();

  if ((sub === "enable" || sub === "disable") && target) {
    const val = sub === "enable";
    if (target === "all") {
      const updates = {};
      for (const k of Object.keys(FLAG_DESCRIPTIONS)) updates[k] = val;
      flags = saveFlags(updates);
    } else if (Object.hasOwn(FLAG_DESCRIPTIONS, target)) {
      flags = saveFlags({ [target]: val });
    } else {
      console.error(`Unknown flag: ${target}`);
      process.exit(1);
    }
  }

  if (asJson) {
    console.log(JSON.stringify(flags, null, 2));
  } else {
    console.log("=== agent-token-guard: Live Feature Flags (~/.config/opencode/token-guard-flags.json) ===");
    for (const [k, desc] of Object.entries(FLAG_DESCRIPTIONS)) {
      const badge = flags[k] ? "[ON] " : "[OFF]";
      console.log(`  ${badge} ${k.padEnd(26)} — ${desc}`);
    }
    console.log(
      `\nThresholds: maxOutputTokens=${flags.maxOutputTokens} | maxA2aChars=${flags.maxA2aChars} | maxA2aLines=${flags.maxA2aLines} | maxSubagentTurns=${flags.maxSubagentTurns} | subagentModel=${flags.enforcedSubagentModel}`
    );
  }
} else if (cmd === "audit") {
  const audit = runFullTraceAudit();
  if (asJson) {
    console.log(JSON.stringify(audit, null, 2));
  } else {
    console.log("=== agent-token-guard: Local Trace Audit ===");
    console.log(
      `Claude Code: ${audit.claudeCode.fileCount} files, ${audit.claudeCode.totalApiRequests} API requests, ${audit.claudeCode.outputTokens.toLocaleString()} output tokens`
    );
    console.log("  querySources:", JSON.stringify(audit.claudeCode.querySources));
    console.log(
      `OpenCode V2: ${audit.openCode.sessions.length} sessions, ${audit.openCode.compactionCount} compactions, ${audit.openCode.outputTokens.toLocaleString()} output tokens (${audit.openCode.reasoningTokens.toLocaleString()} reasoning)`
    );
    console.log(
      `Codex (last ${audit.codex.recentSessionsAnalyzed} of ${audit.codex.totalSessionFiles}): ${audit.codex.turnCount} turns, ${audit.codex.outputTokens.toLocaleString()} output tokens (detailMode=${audit.codex.conversationDetailMode})`
    );
    console.log(`Live Plugin Audit Events: ${audit.liveGuardEvents.length}`);
    console.log("\nSuperfluous Token Findings:");
    for (const f of audit.allFindings) {
      console.log(`  - [${f.harness}] (${f.category}): ${f.detail}`);
    }
  }
} else if (cmd === "proxy") {
  const port = Number(getFlagValue("--port", "4318"));
  const upstream = getFlagValue("--upstream", "https://api.anthropic.com");
  const { server } = createFirewallProxy({
    upstreamBaseUrl: upstream,
    onEvent: (evt) => {
      console.log(
        `[firewall] ${evt.action.toUpperCase()} kind=${evt.kind} rule=${evt.ruleId || "none"} mutations=${(evt.mutations || []).join(",") || "none"} url=${evt.url}`
      );
    },
  });
  server.listen(port, "127.0.0.1", () => {
    console.log(
      `agent-token-guard LLM Firewall Proxy listening on http://127.0.0.1:${port} -> ${upstream}`
    );
  });
} else if (cmd === "serve") {
  const port = Number(getFlagValue("--port", "4319"));
  const server = createDashboardServer();
  server.listen(port, "127.0.0.1", () => {
    console.log(
      `agent-token-guard Dashboard running at http://127.0.0.1:${port}`
    );
  });
} else {
  console.log(
    "Usage: agent-token-guard <status|integrations|events|flags|audit|proxy|serve> [--json] [--port N]"
  );
  process.exit(1);
}
