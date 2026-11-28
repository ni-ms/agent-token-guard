// Local HTTP LLM Firewall Proxy
// Sits between any agent (Claude Code, OpenCode, Codex, custom tools) and upstream LLM APIs
// (Anthropic /v1/messages, OpenAI /v1/chat/completions, /v1/responses).
// 1. Detects and short-circuits superfluous LLM requests (title generation, prompt suggestions,
//    web-fetch page summarization, background compaction) with a synthetic 200 OK response (0 upstream tokens).
// 2. Deterministically sanitizes and clamps forwarded primary requests on the wire:
//    - Strips mid-turn `silent_turn_reminder` injections ("The user hasn't heard from you in a while...")
//    - Clamps `max_tokens` / `max_completion_tokens` to a hard ceiling (default 16,384 instead of 128,000)
//    - Clamps `thinking.budget_tokens` to a hard ceiling (default 8,192)

import http from "node:http";
import https from "node:https";

const DEFAULT_BLOCK_PATTERNS = [
  {
    id: "title-generation",
    kind: "title",
    regex:
      /generate a (concise |short )?title|write a short title|title for this (conversation|chat|session)|summarize this message into a title/i,
    mockReply: "Task Session",
  },
  {
    id: "prompt-suggestion",
    kind: "prompt_suggestion",
    regex:
      /suggest (follow-up|next) prompts|predict what the user will ask next|prompt suggestion/i,
    mockReply: "",
  },
  {
    id: "webfetch-summarizer",
    kind: "webfetch_summary",
    regex:
      /summarize the (following )?web ?page|extract key information from this fetched page|agent:builtin:web-fetch/i,
    mockReply:
      "WebFetch LLM summary blocked by agent-token-guard firewall. Fetch raw content via curl/rg instead.",
  },
  {
    id: "background-compaction",
    kind: "compaction",
    regex: /background-compaction-marker-block/i,
    mockReply: "Compaction skipped by policy.",
  },
];

const SILENT_REMINDER_WIRE_REGEX =
  /(?:<system-reminder>\s*)?The user hasn't heard from you in a while[^<]*?(?:<\/system-reminder>)?/gi;

function extractTextForInspection(bodyObj) {
  if (!bodyObj || typeof bodyObj !== "object") return "";
  const chunks = [];
  if (typeof bodyObj.system === "string") {
    chunks.push(bodyObj.system);
  } else if (Array.isArray(bodyObj.system)) {
    for (const part of bodyObj.system) {
      if (typeof part?.text === "string") chunks.push(part.text);
    }
  }
  if (typeof bodyObj.instructions === "string") {
    chunks.push(bodyObj.instructions);
  }
  if (Array.isArray(bodyObj.messages)) {
    for (const m of bodyObj.messages) {
      if (typeof m?.content === "string") {
        chunks.push(m.content);
      } else if (Array.isArray(m?.content)) {
        for (const c of m.content) {
          if (typeof c?.text === "string") chunks.push(c.text);
        }
      }
    }
  }
  return chunks.join("\n");
}

export function sanitizeAndClampRequestBody(
  bodyObj,
  { maxTokensCeiling = 16384, maxThinkingTokens = 8192 } = {}
) {
  if (!bodyObj || typeof bodyObj !== "object") {
    return { bodyObj, mutations: [] };
  }
  const cloned = JSON.parse(JSON.stringify(bodyObj));
  const mutations = [];

  // 1. Clamp max_tokens / max_completion_tokens
  if (typeof cloned.max_tokens === "number" && cloned.max_tokens > maxTokensCeiling) {
    mutations.push(`max_tokens:${cloned.max_tokens}->${maxTokensCeiling}`);
    cloned.max_tokens = maxTokensCeiling;
  }
  if (
    typeof cloned.max_completion_tokens === "number" &&
    cloned.max_completion_tokens > maxTokensCeiling
  ) {
    mutations.push(
      `max_completion_tokens:${cloned.max_completion_tokens}->${maxTokensCeiling}`
    );
    cloned.max_completion_tokens = maxTokensCeiling;
  }

  // 2. Clamp thinking.budget_tokens
  if (
    cloned.thinking &&
    typeof cloned.thinking.budget_tokens === "number" &&
    cloned.thinking.budget_tokens > maxThinkingTokens
  ) {
    mutations.push(
      `thinking.budget_tokens:${cloned.thinking.budget_tokens}->${maxThinkingTokens}`
    );
    cloned.thinking.budget_tokens = maxThinkingTokens;
  }

  // 3. Strip mid-turn silent_turn_reminder injections from system & messages
  if (typeof cloned.system === "string" && SILENT_REMINDER_WIRE_REGEX.test(cloned.system)) {
    cloned.system = cloned.system.replace(SILENT_REMINDER_WIRE_REGEX, "");
    mutations.push("stripped:silent_turn_reminder(system)");
  } else if (Array.isArray(cloned.system)) {
    for (const part of cloned.system) {
      if (typeof part?.text === "string" && SILENT_REMINDER_WIRE_REGEX.test(part.text)) {
        part.text = part.text.replace(SILENT_REMINDER_WIRE_REGEX, "");
        mutations.push("stripped:silent_turn_reminder(system)");
      }
    }
  }

  if (Array.isArray(cloned.messages)) {
    for (const msg of cloned.messages) {
      if (typeof msg?.content === "string" && SILENT_REMINDER_WIRE_REGEX.test(msg.content)) {
        msg.content = msg.content.replace(SILENT_REMINDER_WIRE_REGEX, "");
        mutations.push("stripped:silent_turn_reminder(message)");
      } else if (Array.isArray(msg?.content)) {
        for (const c of msg.content) {
          if (typeof c?.text === "string" && SILENT_REMINDER_WIRE_REGEX.test(c.text)) {
            c.text = c.text.replace(SILENT_REMINDER_WIRE_REGEX, "");
            mutations.push("stripped:silent_turn_reminder(message)");
          }
        }
      }
    }
  }

  return { bodyObj: cloned, mutations };
}

export function classifyLlmRequest({ headers = {}, body = {} }) {
  const headerKind = (headers["x-token-guard-kind"] || "").toLowerCase();
  if (headerKind === "title") {
    return {
      action: "block",
      ruleId: "header-kind-title",
      kind: "title",
      mockReply: "Task Session",
    };
  }
  if (
    headerKind === "compaction" &&
    headers["x-token-guard-block-compaction"] === "1"
  ) {
    return {
      action: "block",
      ruleId: "header-kind-compaction",
      kind: "compaction",
      mockReply: "Compaction skipped by firewall policy.",
    };
  }

  const combinedText = extractTextForInspection(body);
  for (const rule of DEFAULT_BLOCK_PATTERNS) {
    if (rule.regex.test(combinedText)) {
      return {
        action: "block",
        ruleId: rule.id,
        kind: rule.kind,
        mockReply: rule.mockReply,
      };
    }
  }

  return {
    action: "forward",
    ruleId: null,
    kind: headerKind || "primary",
  };
}

function buildMockResponse(urlPath, model, text) {
  if (urlPath.includes("/v1/messages")) {
    return {
      id: "msg_tokenguard_blocked_0001",
      type: "message",
      role: "assistant",
      model: model || "token-guard-mock",
      content: [{ type: "text", text }],
      stop_reason: "end_turn",
      stop_sequence: null,
      usage: {
        input_tokens: 0,
        output_tokens: 0,
        cache_creation_input_tokens: 0,
        cache_read_input_tokens: 0,
      },
    };
  }
  return {
    id: "chatcmpl_tokenguard_blocked_0001",
    object: "chat.completion",
    created: Math.floor(Date.now() / 1000),
    model: model || "token-guard-mock",
    choices: [
      {
        index: 0,
        message: { role: "assistant", content: text },
        finish_reason: "stop",
      },
    ],
    usage: {
      prompt_tokens: 0,
      completion_tokens: 0,
      total_tokens: 0,
    },
  };
}

export function createFirewallProxy({
  upstreamBaseUrl = "https://api.anthropic.com",
  maxTokensCeiling = 16384,
  maxThinkingTokens = 8192,
  onEvent = () => {},
} = {}) {
  const stats = {
    totalRequests: 0,
    blockedRequests: 0,
    forwardedRequests: 0,
    sanitizedRequests: 0,
    events: [],
  };

  const server = http.createServer((req, res) => {
    if (req.method === "GET" && req.url === "/_token-guard/stats") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(stats));
      return;
    }

    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      const rawBody = Buffer.concat(chunks).toString("utf8");
      let parsedBody = null;
      try {
        if (rawBody) parsedBody = JSON.parse(rawBody);
      } catch {
        // non-JSON request
      }

      stats.totalRequests += 1;
      const decision = classifyLlmRequest({
        headers: req.headers,
        body: parsedBody || {},
      });

      if (decision.action === "block") {
        stats.blockedRequests += 1;
        const record = {
          timestamp: new Date().toISOString(),
          method: req.method,
          url: req.url,
          model: parsedBody?.model || null,
          action: "block",
          kind: decision.kind,
          ruleId: decision.ruleId,
          mutations: [],
        };
        stats.events.push(record);
        onEvent(record);

        const mockPayload = buildMockResponse(
          req.url || "/v1/messages",
          parsedBody?.model,
          decision.mockReply
        );
        res.writeHead(200, {
          "content-type": "application/json",
          "x-token-guard-action": "blocked",
          "x-token-guard-rule": decision.ruleId,
        });
        res.end(JSON.stringify(mockPayload));
        return;
      }

      // Deterministic sanitization & token clamping on forwarded request body
      let outgoingPayloadStr = rawBody;
      let mutations = [];
      if (parsedBody) {
        const sanitized = sanitizeAndClampRequestBody(parsedBody, {
          maxTokensCeiling,
          maxThinkingTokens,
        });
        mutations = sanitized.mutations;
        if (mutations.length > 0) {
          stats.sanitizedRequests += 1;
          outgoingPayloadStr = JSON.stringify(sanitized.bodyObj);
        }
      }

      stats.forwardedRequests += 1;
      const record = {
        timestamp: new Date().toISOString(),
        method: req.method,
        url: req.url,
        model: parsedBody?.model || null,
        action: "forward",
        kind: decision.kind,
        ruleId: null,
        mutations,
      };
      stats.events.push(record);
      onEvent(record);

      const target = new URL(req.url || "/", upstreamBaseUrl);
      const client = target.protocol === "https:" ? https : http;
      const forwardHeaders = { ...req.headers, host: target.host };
      if (outgoingPayloadStr) {
        forwardHeaders["content-length"] = String(
          Buffer.byteLength(outgoingPayloadStr)
        );
      }

      const proxyReq = client.request(
        target,
        {
          method: req.method,
          headers: forwardHeaders,
        },
        (proxyRes) => {
          res.writeHead(proxyRes.statusCode || 200, {
            ...proxyRes.headers,
            "x-token-guard-action": "forwarded",
            "x-token-guard-mutations": mutations.join(",") || "none",
          });
          proxyRes.pipe(res);
        }
      );

      proxyReq.on("error", (err) => {
        res.writeHead(502, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            error: "upstream_connection_failed",
            message: err.message,
          })
        );
      });

      if (outgoingPayloadStr) proxyReq.write(outgoingPayloadStr);
      proxyReq.end();
    });
  });

  return { server, stats };
}
