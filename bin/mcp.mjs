#!/usr/bin/env node

// Standard MCP stdio entrypoint for agent-token-guard
// Speaks pure JSON-RPC over stdin/stdout. No extraneous logging on stdout.

import { runMcpServer } from "../src/traycer-bridge.mjs";

runMcpServer();
