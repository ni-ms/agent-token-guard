# Agent Token Guard

Local controls and telemetry for coding-agent token policies, with a React +
shadcn/ui dashboard, OpenCode V2 plugin, Claude Code tool hook, and MCP control
bridge. Enforcement is harness-specific; the dashboard reports coverage and
limitations instead of claiming every chat is protected.

## Dashboard

Requires Node.js 20.19+ (or 22.12+) and npm.

```sh
npm ci
npm run build
npm run serve
```

Open <http://127.0.0.1:4319>, including in Traycer's browser tile. The server binds
only to loopback. Controls read and update
`~/.config/opencode/token-guard-flags.json`; adapters reread it on each hook.
Use `TOKEN_GUARD_FLAGS_PATH` to select another file.

The dashboard shows configured adapters, historical audit events, guard switches,
and thresholds. A successful save confirms the policy file was written, not that
an arbitrary active chat loaded the adapter. Static OpenCode startup options are
fallbacks: saved flag values take precedence.

## Traycer integration

See [integration setup and boundaries](docs/traycer-integration.md). The MCP
bridge lets compatible chats inspect coverage, read flags/events and update
validated policies through tools. It does not intercept other MCP servers.

```sh
npm run mcp
```

MCP uses stdin/stdout for protocol messages. Configure it as a subprocess in the
MCP client; do not type the protocol into a terminal.

`/token-guard` is registered in the OpenCode V2 command API only. It is **not a
universal Traycer slash command**, and registration does not establish Traycer
composer support. Use the dashboard, MCP tools, or terminal CLI.

## CLI

```sh
node bin/cli.mjs flags --json
node bin/cli.mjs flags disable blockTranscriptPulls
node bin/cli.mjs flags enable blockTranscriptPulls
node bin/cli.mjs integrations
node bin/cli.mjs events
node bin/cli.mjs status
node bin/cli.mjs audit
node bin/cli.mjs proxy --port 4318
```

`status` inspects installed configuration and historical runtime evidence; it
cannot prove enforcement in the current chat. `integrations` explains the
capabilities and gaps for each harness.

## Enforcement boundaries

- **OpenCode V2:** plugin hooks can intercept titles, compaction, context and tool
  input when the plugin is loaded. The OpenCode command requires client support.
- **Claude Code:** a configured `PreToolUse` hook can block selected tools and
  rewrite supported tool inputs. It does not impose a global output token ceiling.
- **Codex:** trace analysis and MCP controls are available. OpenCode/Claude adapters
  do not intercept Codex calls.
- **HTTP proxy:** payload controls apply only to requests explicitly routed through
  it. Starting the proxy does not reconfigure providers or establish coverage.
- **Traycer:** browser dashboard and compatible harness adapters/MCP controls are
  supported. This repository does not modify Traycer's application binaries or add
  a native Settings panel.

Flags that block tools, reduce model effort or skip compaction change agent
behavior and may affect task quality. No token-savings estimate is invented.

## Development and verification

```sh
npm test
npm run qlty:all
npm run typecheck
npm run test:ui
npm --prefix ui run build
npm run dev:ui
```

Run `npm run qlty:all` to run repository quality checks, `npm run qlty:fmt` to
format code, and `npm run qlty:smells` for complexity analysis.

The suite covers API validation and persistence, localhost restrictions, bounded
telemetry reads, adapter behavior, HTTP proxy fixtures and the MCP protocol.
Browser tests use a temporary policy file and Chrome at `CHROME_PATH` (default on
macOS: `/Applications/Google Chrome.app/Contents/MacOS/Google Chrome`). Build the
UI first.

Some original installation checks use this machine's existing adapters and logs;
they are labeled accordingly and are not portable runtime proof.
