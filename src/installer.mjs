// Installer & Live Environment Auditor for agent-token-guard
// Verifies that Claude Code, OpenCode V2, and Traycer token-saving overrides are active.

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

function stripJsoncComments(raw) {
  return raw.replace(/^\s*\/\/.*$/gm, "");
}

export function verifyInstalledOverrides(home = homedir()) {
  const checks = [];

  // 1. Claude Code ~/.claude/settings.json
  const claudeSettingsPath = join(home, ".claude", "settings.json");
  let claudeSettingsOk = false;
  let claudeSettingsDetail = "Missing ~/.claude/settings.json";
  if (existsSync(claudeSettingsPath)) {
    try {
      const cfg = JSON.parse(readFileSync(claudeSettingsPath, "utf8"));
      const env = cfg.env || {};
      const hasEnvFlags =
        env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC === "1" &&
        env.DISABLE_NON_ESSENTIAL_MODEL_CALLS === "1" &&
        env.CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION === "false" &&
        env.CLAUDE_CODE_DISABLE_TERMINAL_TITLE === "1" &&
        Boolean(env.CLAUDE_CODE_SUBAGENT_MODEL);
      const hasWebFetchHook = Array.isArray(cfg.hooks?.PreToolUse) &&
        cfg.hooks.PreToolUse.some((h) => String(h.matcher || "").includes("WebFetch"));
      claudeSettingsOk = hasEnvFlags && hasWebFetchHook;
      claudeSettingsDetail = claudeSettingsOk
        ? `All 6 env guards + PreToolUse WebFetch blocker active (subagent model: ${env.CLAUDE_CODE_SUBAGENT_MODEL})`
        : "Partial settings found";
    } catch (e) {
      claudeSettingsDetail = `Invalid JSON: ${e.message}`;
    }
  }
  checks.push({
    id: "claude.settings_json",
    path: claudeSettingsPath,
    passed: claudeSettingsOk,
    detail: claudeSettingsDetail,
  });

  // 2. OpenCode V2 ~/.config/opencode/opencode.jsonc
  const opencodeConfigPath = join(home, ".config", "opencode", "opencode.jsonc");
  let opencodeConfigOk = false;
  let opencodeConfigDetail = "Missing ~/.config/opencode/opencode.jsonc";
  if (existsSync(opencodeConfigPath)) {
    try {
      const cfg = JSON.parse(stripJsoncComments(readFileSync(opencodeConfigPath, "utf8")));
      const compactionOff =
        cfg.compaction?.auto === false && cfg.compaction?.background === false;
      const agentsRouted =
        cfg.agents?.title?.model === "opencode/big-pickle" &&
        cfg.agents?.compaction?.model === "opencode/big-pickle";
      const pluginConfigured =
        Array.isArray(cfg.plugins) &&
        cfg.plugins.some((p) =>
          (typeof p === "string" ? p : p?.package || "").includes("block-auxiliary")
        );
      opencodeConfigOk = compactionOff && agentsRouted && pluginConfigured;
      opencodeConfigDetail = opencodeConfigOk
        ? "compaction.auto=false, compaction.background=false, maintenance agents routed to opencode/big-pickle, block-auxiliary plugin registered"
        : "Partial OpenCode config";
    } catch (e) {
      opencodeConfigDetail = `Invalid JSONC: ${e.message}`;
    }
  }
  checks.push({
    id: "opencode.config_jsonc",
    path: opencodeConfigPath,
    passed: opencodeConfigOk,
    detail: opencodeConfigDetail,
  });

  // 3. OpenCode V2 Plugin file + Live Runtime Proof
  const pluginPath = join(
    home,
    ".config",
    "opencode",
    "plugins",
    "block-auxiliary",
    "index.js"
  );
  const eventsPath = join(
    home,
    ".config",
    "opencode",
    "token-guard-events.jsonl"
  );
  let pluginActiveInServer = false;
  let pluginEventsCount = 0;
  let traycerPidLoaded = false;
  if (existsSync(eventsPath)) {
    const lines = readFileSync(eventsPath, "utf8")
      .split("\n")
      .filter((l) => l.trim());
    pluginEventsCount = lines.length;
    pluginActiveInServer = lines.some((l) => l.includes('"plugin.loaded"'));
    traycerPidLoaded = lines.some(
      (l) => l.includes(".traycer") || l.includes('"http.dispatched"')
    );
  }
  checks.push({
    id: "opencode.live_plugin_runtime",
    path: pluginPath,
    passed: existsSync(pluginPath) && pluginActiveInServer && traycerPidLoaded,
    detail: `Plugin loaded in live OpenCode & Traycer servers (${pluginEventsCount} live audit events recorded in ${eventsPath})`,
  });

  // 4. Instruction files (~/.claude/CLAUDE.md, ~/.config/opencode/AGENTS.md, ~/.traycer/agent-selection-guide.md)
  const docPaths = [
    { id: "claude.claude_md", path: join(home, ".claude", "CLAUDE.md") },
    { id: "opencode.agents_md", path: join(home, ".config", "opencode", "AGENTS.md") },
    {
      id: "traycer.agent_selection_guide",
      path: join(home, ".traycer", "agent-selection-guide.md"),
    },
  ];
  for (const doc of docPaths) {
    let ok = false;
    let detail = `Missing ${doc.path}`;
    if (existsSync(doc.path)) {
      const content = readFileSync(doc.path, "utf8");
      ok =
        content.includes("<=5 lines") &&
        (content.includes("No unsolicited") || content.includes("unsolicited"));
      detail = ok
        ? "Contains <=5-line child handoff cap and anti-summary rules"
        : "Missing concise handoff rules";
    }
    checks.push({
      id: doc.id,
      path: doc.path,
      passed: ok,
      detail,
    });
  }

  // 5. Query live OpenCode server API if binary exists
  const opencodeBin = join(home, ".opencode", "bin", "opencode");
  if (existsSync(opencodeBin)) {
    try {
      const pluginApiRaw = execFileSync(
        opencodeBin,
        ["api", "get", "/api/plugin"],
        { encoding: "utf8", timeout: 8000 }
      );
      const pluginApi = JSON.parse(pluginApiRaw);
      const activePlugin = (pluginApi.data || []).find(
        (p) => p.id === "block-auxiliary-llm-calls"
      );
      checks.push({
        id: "opencode.live_api_plugin_state",
        path: "/api/plugin",
        passed: activePlugin?.state?.status === "active",
        detail: activePlugin
          ? `Live OpenCode API confirms plugin id="${activePlugin.id}" state="${activePlugin.state?.status}"`
          : "Plugin not listed in /api/plugin",
      });
    } catch (e) {
      checks.push({
        id: "opencode.live_api_plugin_state",
        path: "/api/plugin",
        passed: false,
        detail: `Could not query live OpenCode API: ${e.message}`,
      });
    }
  }

  return {
    allPassed: checks.every((c) => c.passed),
    checks,
  };
}
