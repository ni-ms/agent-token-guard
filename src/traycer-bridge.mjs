// Traycer Bridge & Standard MCP Stdio Server Implementation
// Provides direct MCP protocol handling over stdio for agent-token-guard.
// Zero runtime external dependencies (no @modelcontextprotocol/sdk required).
// Exposes tools: get_status, get_flags, get_events, update_flags.

import readline from "node:readline";
import {
  loadFlags,
  readFlagState,
  saveFlags,
  DEFAULT_FLAGS,
  FLAG_DESCRIPTIONS,
} from "./flags.mjs";
import { getIntegrationStatus, readGuardEvents } from "./integrations.mjs";

export const MCP_TOOLS = [
  {
    name: "get_status",
    description: "Get current agent-token-guard integration status and configuration state across harnesses.",
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: true,
    },
  },
  {
    name: "get_flags",
    description: "Read hot-reloaded agent-token-guard feature flags, descriptions, and warnings for corrupted or unreadable stored values.",
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: true,
    },
  },
  {
    name: "get_events",
    description: "Read recent agent-token-guard audit and enforcement events.",
    inputSchema: {
      type: "object",
      properties: {
        limit: {
          type: "integer",
          description: "Maximum number of recent events to return (default: 50, min: 1, max: 500)",
          minimum: 1,
          maximum: 500,
        },
      },
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: true,
    },
  },
  {
    name: "update_flags",
    description: "Atomically update and validate one or more agent-token-guard feature flags without restarting any process.",
    inputSchema: {
      type: "object",
      properties: {
        flags: {
          type: "object",
          description: "Partial flag map to validate and save (e.g. { blockTitleGeneration: false, maxOutputTokens: 8192 })",
        },
      },
      required: ["flags"],
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
];

export function validateToolArguments(name, args) {
  if (args === null || typeof args !== "object" || Array.isArray(args)) {
    throw new TypeError("Arguments must be a JSON object");
  }

  const allowedKeys = {
    get_status: new Set(),
    get_flags: new Set(),
    get_events: new Set(["limit"]),
    update_flags: new Set(["flags"]),
  };

  const allowed = allowedKeys[name];
  if (!allowed) {
    throw new TypeError(`Unknown tool: ${name}`);
  }

  for (const key of Object.keys(args)) {
    if (!allowed.has(key)) {
      throw new TypeError(`Unexpected argument '${key}' for tool ${name}`);
    }
  }

  if (name === "get_events") {
    if ("limit" in args) {
      const limit = args.limit;
      if (!Number.isInteger(limit) || limit < 1 || limit > 500) {
        throw new TypeError("limit must be an integer from 1 to 500");
      }
    }
  }

  if (name === "update_flags") {
    if (!("flags" in args)) {
      throw new TypeError("Missing required argument 'flags'");
    }
    if (args.flags === null || typeof args.flags !== "object" || Array.isArray(args.flags)) {
      throw new TypeError("'flags' must be a JSON object");
    }
  }
}

export function handleToolCall(name, args = {}, options = {}) {
  const flagsPath = options.flagsPath || process.env.TOKEN_GUARD_FLAGS_PATH;
  const home = options.home;

  try {
    validateToolArguments(name, args);
  } catch (err) {
    return {
      isError: true,
      content: [
        {
          type: "text",
          text: `Invalid arguments: ${err.message}`,
        },
      ],
    };
  }

  switch (name) {
    case "get_status": {
      const status = getIntegrationStatus({ home, flagsPath });
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(status, null, 2),
          },
        ],
      };
    }

    case "get_flags": {
      const state = readFlagState(flagsPath);
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(
              {
                flags: state.flags,
                descriptions: FLAG_DESCRIPTIONS,
                warning: state.warning ?? null,
              },
              null,
              2
            ),
          },
        ],
      };
    }

    case "get_events": {
      const limit = typeof args.limit === "number" ? args.limit : 50;
      const events = readGuardEvents({ home, limit });
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify({ events, count: events.length }, null, 2),
          },
        ],
      };
    }

    case "update_flags": {
      try {
        const saved = saveFlags(args.flags, flagsPath);
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify({ ok: true, flags: saved }, null, 2),
            },
          ],
        };
      } catch (err) {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: `Validation failed: ${err.message}`,
            },
          ],
        };
      }
    }

    default:
      return {
        isError: true,
        content: [
          {
            type: "text",
            text: `Unknown tool: ${name}`,
          },
        ],
      };
  }
}

export function handleJsonRpcMessage(message, options = {}) {
  if (!message || typeof message !== "object") {
    return {
      jsonrpc: "2.0",
      id: null,
      error: { code: -32700, message: "Parse error" },
    };
  }

  const { id, method, params } = message;

  // Notifications (no id)
  if (id === undefined || id === null) {
    if (method === "notifications/initialized") {
      // client initialized notification, ignore
      return null;
    }
    return null;
  }

  switch (method) {
    case "initialize": {
      return {
        jsonrpc: "2.0",
        id,
        result: {
          protocolVersion: "2024-11-05",
          serverInfo: {
            name: "agent-token-guard",
            version: "1.0.0",
          },
          capabilities: {
            tools: {},
          },
        },
      };
    }

    case "ping": {
      return {
        jsonrpc: "2.0",
        id,
        result: {},
      };
    }

    case "tools/list": {
      return {
        jsonrpc: "2.0",
        id,
        result: {
          tools: MCP_TOOLS,
        },
      };
    }

    case "tools/call": {
      const toolName = params?.name;
      const toolArgs = params ? params.arguments : undefined;
      try {
        const res = handleToolCall(toolName, toolArgs, options);
        return {
          jsonrpc: "2.0",
          id,
          result: res,
        };
      } catch (err) {
        return {
          jsonrpc: "2.0",
          id,
          error: {
            code: -32603,
            message: `Internal tool execution error: ${err.message}`,
          },
        };
      }
    }

    default:
      return {
        jsonrpc: "2.0",
        id,
        error: {
          code: -32601,
          message: `Method not found: ${method}`,
        },
      };
  }
}

export function runMcpServer(options = {}) {
  const stdin = options.stdin || process.stdin;
  const stdout = options.stdout || process.stdout;
  const stderr = options.stderr || process.stderr;

  const rl = readline.createInterface({
    input: stdin,
    terminal: false,
  });

  rl.on("line", (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    try {
      const msg = JSON.parse(trimmed);
      const resp = handleJsonRpcMessage(msg, options);
      if (resp !== null) {
        stdout.write(JSON.stringify(resp) + "\n");
      }
    } catch (err) {
      const errResp = {
        jsonrpc: "2.0",
        id: null,
        error: { code: -32700, message: `Parse error: ${err.message}` },
      };
      stdout.write(JSON.stringify(errResp) + "\n");
    }
  });

  return rl;
}
