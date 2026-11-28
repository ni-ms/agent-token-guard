# Traycer Integration Architecture & MCP Bridge Findings

## Discovery findings

### 1. Actual Traycer MCP Registration Mechanism

An investigation was performed into the installed Traycer CLI
(`/Users/nikms/.traycer/cli/bin/traycer`) and the running host runtime code
(`/Users/nikms/.traycer/host/install/host-runtime/host-main.cjs`).

**Findings:**

- **No Direct Native CLI Command for MCP Registration:** The CLI (`traycer config`,
  `traycer host`, `traycer agent`) does not provide a `traycer mcp add` or native
  MCP server management subcommand.
- **Provider-Based Contract Discovery:** Traycer's host runtime inspects and inherits
  MCP server configurations dynamically from known underlying provider configuration
  files via the internal path contract mapping function (`buildContracts` / `m5y`).
  - For **OpenCode / Traycer workspace**, the host inspects
    `~/.config/opencode/opencode.json` (global) or `opencode.json` (project) under
    the `"mcp"` key.
  - For **Claude Code**, the host inspects `~/.claude.json` (global) or `.mcp.json`
    (project) under the `"mcpServers"` key.
  - For **Codex**, the host inspects `~/.codex/config.toml` (global) or
    `.codex/config.toml` (project) under the `"mcp_servers"` key.
  - For **Cursor**, `~/.cursor/mcp.json` or `.cursor/mcp.json` under `"mcpServers"`.
- **Traycer-Injected Built-ins:** Traycer automatically injects its own synthetic
  internal MCP servers into agent sessions:
  - `traycer_a2a`: Inter-agent messaging, task management, shell controls, and preview.
  - `traycer-browser`: In-app browser REPL control.
- **Custom MCP Registration Reality:** Custom MCP servers (such as `agent-token-guard`)
  must be registered in the **provider's configuration** corresponding to the agent's
  harness (or workspace-level `.mcp.json`), which Traycer then reads and attaches to
  harness sessions.

### 2. Supported Harness MCP Snippets

Below are configuration snippets for discovered provider formats to register
`agent-token-guard`:

#### A. OpenCode / Traycer Native Harness (`opencode.json` or `~/.config/opencode/opencode.json`)

```json
{
  "mcp": {
    "agent_token_guard": {
      "type": "local",
      "command": ["node", "/Users/nikms/.traycer/epics/28215794-bc24-40b3-8aed-243cd014d029/agent-token-guard/bin/mcp.mjs"],
      "environment": {
        "TOKEN_GUARD_FLAGS_PATH": "/Users/nikms/.config/opencode/token-guard-flags.json"
      }
    }
  }
}
```

#### B. Claude Code (`.mcp.json` or `~/.claude.json`)

```json
{
  "mcpServers": {
    "agent_token_guard": {
      "command": "node",
      "args": [
        "/Users/nikms/.traycer/epics/28215794-bc24-40b3-8aed-243cd014d029/agent-token-guard/bin/mcp.mjs"
      ],
      "env": {
        "TOKEN_GUARD_FLAGS_PATH": "/Users/nikms/.config/opencode/token-guard-flags.json"
      }
    }
  }
}
```

#### C. Codex (`~/.codex/config.toml` or `.codex/config.toml`)

```toml
[mcp_servers.agent_token_guard]
command = "node"
args = ["/Users/nikms/.traycer/epics/28215794-bc24-40b3-8aed-243cd014d029/agent-token-guard/bin/mcp.mjs"]

[mcp_servers.agent_token_guard.env]
TOKEN_GUARD_FLAGS_PATH = "/Users/nikms/.config/opencode/token-guard-flags.json"
```

---

## Technical Architecture: MCP Stdio Bridge

The bridge is implemented in `src/traycer-bridge.mjs` and executable entrypoint
`bin/mcp.mjs`.

### 1. Protocol Conformance & Stdio Discipline

- **Protocol:** Standard JSON-RPC 2.0 complying with the Model Context Protocol
  (MCP) specification (protocol version `2024-11-05`).
- **Clean Stdio:** The process writes strictly valid JSON-RPC responses followed
  by a single newline `\n` to `process.stdout`.
- **Zero Runtime Dependencies:** Built using standard Node.js built-ins
  (`node:readline`, `node:fs`, `node:path`), with interoperability checked using
  the official `@modelcontextprotocol/sdk` client.

### 2. Available Tools & Annotations

1. `get_status`
   - Description: Returns integration status across Traycer, OpenCode, Claude Code,
     Codex, and HTTP firewall.
   - Annotations: `readOnlyHint: true`
   - Schema: `{ type: "object", properties: {}, additionalProperties: false }`

2. `get_flags`
   - Description: Reads hot-reloaded feature flags, descriptions, and reports any
     warning when corrupted or unreadable values exist on disk.
   - Annotations: `readOnlyHint: true`
   - Schema: `{ type: "object", properties: {}, additionalProperties: false }`

3. `get_events`
   - Description: Reads recent audit and policy enforcement events.
   - Arguments: `limit` (optional integer between 1 and 500, default 50).
   - Annotations: `readOnlyHint: true`
   - Schema:

     ```json
     { "type": "object", "properties": { "limit": { "type": "integer", "minimum": 1, "maximum": 500 } }, "additionalProperties": false }
     ```

4. `update_flags`
   - Description: Atomically updates and validates policy flags without restarting
     running services.
   - Arguments: `flags` (object containing partial flag key-value pairs).
   - Annotations: `readOnlyHint: false`, `destructiveHint: false`,
     `idempotentHint: true`, `openWorldHint: false`
   - Concurrency & Safety: Uses atomic file write via temp files, checks lock
     contention (`TOKEN_GUARD_BUSY`), and runs validation before saving.

---

## Limitations & Honest Boundary Reporting

1. **No Universal Slash Command in Traycer or Codex:**
   - The `/token-guard` slash command is only native to OpenCode V2 plugins.
   - Traycer chat does not feature a universal slash command interceptor.
   - In Traycer, agents and users interact with `agent-token-guard` either via the
     Web Dashboard tile or through the MCP tools (`get_status`, `get_flags`,
     `get_events`, `update_flags`).

2. **No Native Request Interception in Codex:**
   - Codex runs via its native backend and does not load OpenCode V2 plugins or
     Claude Code `PreToolUse` hooks.
   - Policy enforcement for Codex is limited to trace analysis and explicit firewall
     proxy routing if configured. MCP tools allow Codex agents to inspect and
     update policy flags, but Codex turns are not intercepted by the plugin hooks directly.

## Installed and verified on this machine

The `agent_token_guard` MCP entry is registered in the global OpenCode, Claude
Code and Codex provider configurations. Existing files were backed up before
changes. The OpenCode adapter and Claude hook files were updated with backups.

Verification on 2026-11-28:

- OpenCode `/api/mcp` returned `agent_token_guard` with status `connected`.
- A Traycer Codex subagent discovered all four tools and called the real
  `mcp__agent_token_guard__get_flags` tool successfully, without a shell substitute.
- An independent official MCP SDK client initialized the real stdio subprocess,
  discovered tools and exercised valid and invalid policy updates against a
  temporary file.

Tool availability can differ by profile and session. If an existing chat does
not list the tools, reload its MCP connections or start a new chat under the
configured provider profile. MCP control access does not provide Codex request
interception.

The native Codex registration command used here is:

```sh
codex mcp add agent_token_guard --env TOKEN_GUARD_FLAGS_PATH=/absolute/path/to/token-guard-flags.json -- node /absolute/path/to/agent-token-guard/bin/mcp.mjs
```

Policy writers share an exclusive `.lock` file. A competing save fails explicitly
and can be retried; it never silently overwrites an independent update. If a
writer crashes and leaves a stale lock, confirm it stopped before removing the
lock file. Do not remove a lock belonging to a running writer.
