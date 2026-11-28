import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, existsSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import readline from "node:readline";
import { handleJsonRpcMessage, handleToolCall, MCP_TOOLS } from "../src/traycer-bridge.mjs";
import { DEFAULT_FLAGS } from "../src/flags.mjs";

test("MCP server: unit tests for tool calls, validation, and JSON-RPC dispatch", () => {
  const tmpDir = mkdtempSync(join(tmpdir(), "tg-bridge-unit-"));
  const flagsPath = join(tmpDir, "flags.json");

  // 1. Tool listing
  const listResp = handleJsonRpcMessage({ jsonrpc: "2.0", id: 1, method: "tools/list" });
  assert.equal(listResp.id, 1);
  assert.ok(Array.isArray(listResp.result.tools));
  assert.equal(listResp.result.tools.length, 4);

  // 2. Initialize
  const initResp = handleJsonRpcMessage({ jsonrpc: "2.0", id: 2, method: "initialize", params: {} });
  assert.equal(initResp.id, 2);
  assert.equal(initResp.result.serverInfo.name, "agent-token-guard");

  // 3. get_flags (clean state)
  const flagsResp = handleJsonRpcMessage({
    jsonrpc: "2.0",
    id: 3,
    method: "tools/call",
    params: { name: "get_flags", arguments: {} },
  }, { flagsPath });
  assert.equal(flagsResp.id, 3);
  const parsedFlags = JSON.parse(flagsResp.result.content[0].text);
  assert.deepEqual(parsedFlags.flags, DEFAULT_FLAGS);
  assert.equal(parsedFlags.warning, null);

  // 3b. get_flags with corrupted values reports warning
  writeFileSync(flagsPath, JSON.stringify({ blockTitleGeneration: "not-a-bool", maxOutputTokens: 999999 }));
  const warnedFlagsResp = handleJsonRpcMessage({
    jsonrpc: "2.0",
    id: 31,
    method: "tools/call",
    params: { name: "get_flags", arguments: {} },
  }, { flagsPath });
  const parsedWarned = JSON.parse(warnedFlagsResp.result.content[0].text);
  assert.ok(parsedWarned.warning !== null);
  assert.match(parsedWarned.warning, /Invalid or unknown stored policy values/);
  // defaults returned for invalid keys
  assert.equal(parsedWarned.flags.blockTitleGeneration, DEFAULT_FLAGS.blockTitleGeneration);
  assert.equal(parsedWarned.flags.maxOutputTokens, DEFAULT_FLAGS.maxOutputTokens);
  rmSync(flagsPath, { force: true });

  // 4. Argument validation: unknown arguments reject
  const unknownArgResp = handleJsonRpcMessage({
    jsonrpc: "2.0",
    id: 40,
    method: "tools/call",
    params: { name: "get_status", arguments: { unexpected: true } },
  }, { flagsPath });
  assert.equal(unknownArgResp.result.isError, true);
  assert.match(unknownArgResp.result.content[0].text, /Unexpected argument 'unexpected'/);

  // 4b. Argument validation: null / array arguments reject
  const nullArgResp = handleJsonRpcMessage({
    jsonrpc: "2.0",
    id: 41,
    method: "tools/call",
    params: { name: "get_status", arguments: null },
  }, { flagsPath });
  assert.equal(nullArgResp.result.isError, true);
  assert.match(nullArgResp.result.content[0].text, /Arguments must be a JSON object/);

  // 4c. get_events argument validation (integer 1..500)
  const badLimitLow = handleJsonRpcMessage({
    jsonrpc: "2.0",
    id: 42,
    method: "tools/call",
    params: { name: "get_events", arguments: { limit: 0 } },
  }, { flagsPath });
  assert.equal(badLimitLow.result.isError, true);
  assert.match(badLimitLow.result.content[0].text, /limit must be an integer from 1 to 500/);

  const badLimitHigh = handleJsonRpcMessage({
    jsonrpc: "2.0",
    id: 43,
    method: "tools/call",
    params: { name: "get_events", arguments: { limit: 501 } },
  }, { flagsPath });
  assert.equal(badLimitHigh.result.isError, true);
  assert.match(badLimitHigh.result.content[0].text, /limit must be an integer from 1 to 500/);

  const badLimitFloat = handleJsonRpcMessage({
    jsonrpc: "2.0",
    id: 44,
    method: "tools/call",
    params: { name: "get_events", arguments: { limit: 10.5 } },
  }, { flagsPath });
  assert.equal(badLimitFloat.result.isError, true);
  assert.match(badLimitFloat.result.content[0].text, /limit must be an integer from 1 to 500/);

  // 5. update_flags with invalid value throws/fails cleanly without corrupting disk
  const invalidResp = handleJsonRpcMessage({
    jsonrpc: "2.0",
    id: 50,
    method: "tools/call",
    params: { name: "update_flags", arguments: { flags: { maxOutputTokens: 999999 } } },
  }, { flagsPath });
  assert.equal(invalidResp.result.isError, true);
  assert.match(invalidResp.result.content[0].text, /Validation failed/);
  assert.equal(existsSync(flagsPath), false);

  // 6. update_flags with valid values persists to disk
  const validResp = handleJsonRpcMessage({
    jsonrpc: "2.0",
    id: 60,
    method: "tools/call",
    params: { name: "update_flags", arguments: { flags: { blockTitleGeneration: false, maxOutputTokens: 8192 } } },
  }, { flagsPath });
  assert.equal(validResp.result.isError, undefined);
  const savedDisk = JSON.parse(readFileSync(flagsPath, "utf8"));
  assert.equal(savedDisk.blockTitleGeneration, false);
  assert.equal(savedDisk.maxOutputTokens, 8192);

  // 7. get_status
  const statusResp = handleJsonRpcMessage({
    jsonrpc: "2.0",
    id: 70,
    method: "tools/call",
    params: { name: "get_status", arguments: {} },
  }, { flagsPath });
  const parsedStatus = JSON.parse(statusResp.result.content[0].text);
  assert.ok(Array.isArray(parsedStatus.integrations));

  // 8. get_events with valid limit
  const eventsResp = handleJsonRpcMessage({
    jsonrpc: "2.0",
    id: 80,
    method: "tools/call",
    params: { name: "get_events", arguments: { limit: 10 } },
  }, { flagsPath });
  const parsedEvents = JSON.parse(eventsResp.result.content[0].text);
  assert.ok(Array.isArray(parsedEvents.events));

  rmSync(tmpDir, { recursive: true, force: true });
});

test("MCP stdio client integration: spawns bin/mcp.mjs, initializes, lists tools, calls get_status, update invalid and valid", async () => {
  const tmpDir = mkdtempSync(join(tmpdir(), "tg-bridge-stdio-"));
  const flagsPath = join(tmpDir, "token-guard-flags.json");

  const child = spawn(process.execPath, [join(process.cwd(), "bin/mcp.mjs")], {
    env: {
      ...process.env,
      TOKEN_GUARD_FLAGS_PATH: flagsPath,
    },
    stdio: ["pipe", "pipe", "pipe"],
  });

  const responses = new Map();
  const rl = readline.createInterface({ input: child.stdout, terminal: false });
  rl.on("line", (line) => {
    try {
      const msg = JSON.parse(line);
      if (msg.id !== undefined) {
        responses.set(msg.id, msg);
      }
    } catch (e) {
      // should not happen since stdout must only contain valid json lines
    }
  });

  const send = (msg) => {
    child.stdin.write(JSON.stringify(msg) + "\n");
  };

  const waitResponse = (id, timeoutMs = 3000) => {
    const start = Date.now();
    return new Promise((resolve, reject) => {
      const check = () => {
        if (responses.has(id)) {
          resolve(responses.get(id));
        } else if (Date.now() - start > timeoutMs) {
          reject(new Error(`Timeout waiting for response id ${id}`));
        } else {
          setTimeout(check, 20);
        }
      };
      check();
    });
  };

  try {
    // 1. Initialize
    send({
      jsonrpc: "2.0",
      id: 101,
      method: "initialize",
      params: {
        protocolVersion: "2024-11-05",
        capabilities: {},
        clientInfo: { name: "test-client", version: "1.0.0" },
      },
    });
    const initRes = await waitResponse(101);
    assert.equal(initRes.id, 101);
    assert.equal(initRes.result.serverInfo.name, "agent-token-guard");

    // 2. Initialized notification
    send({
      jsonrpc: "2.0",
      method: "notifications/initialized",
    });

    // 3. List tools
    send({
      jsonrpc: "2.0",
      id: 102,
      method: "tools/list",
      params: {},
    });
    const listRes = await waitResponse(102);
    assert.equal(listRes.id, 102);
    const toolNames = listRes.result.tools.map((t) => t.name);
    assert.ok(toolNames.includes("get_status"));
    assert.ok(toolNames.includes("get_flags"));
    assert.ok(toolNames.includes("get_events"));
    assert.ok(toolNames.includes("update_flags"));

    // 4. Call get_status
    send({
      jsonrpc: "2.0",
      id: 103,
      method: "tools/call",
      params: {
        name: "get_status",
        arguments: {},
      },
    });
    const statusRes = await waitResponse(103);
    assert.equal(statusRes.id, 103);
    const statusPayload = JSON.parse(statusRes.result.content[0].text);
    assert.equal(statusPayload.flagsPath, flagsPath);

    // 5. Call update_flags with invalid value (should return error payload, not corrupt file)
    send({
      jsonrpc: "2.0",
      id: 104,
      method: "tools/call",
      params: {
        name: "update_flags",
        arguments: {
          flags: {
            maxOutputTokens: 10, // too small, min is 256
          },
        },
      },
    });
    const invalidRes = await waitResponse(104);
    assert.equal(invalidRes.id, 104);
    assert.equal(invalidRes.result.isError, true);
    assert.match(invalidRes.result.content[0].text, /Validation failed/);
    assert.equal(existsSync(flagsPath), false, "Invalid update must not create or modify flags file");

    // 6. Call update_flags with valid values
    send({
      jsonrpc: "2.0",
      id: 105,
      method: "tools/call",
      params: {
        name: "update_flags",
        arguments: {
          flags: {
            blockTitleGeneration: false,
            maxOutputTokens: 8192,
          },
        },
      },
    });
    const validRes = await waitResponse(105);
    assert.equal(validRes.id, 105);
    assert.equal(validRes.result.isError, undefined);
    const updated = JSON.parse(validRes.result.content[0].text);
    assert.equal(updated.ok, true);
    assert.equal(updated.flags.blockTitleGeneration, false);
    assert.equal(updated.flags.maxOutputTokens, 8192);

    // Verify written to disk
    assert.equal(existsSync(flagsPath), true);
    const disk = JSON.parse(readFileSync(flagsPath, "utf8"));
    assert.equal(disk.blockTitleGeneration, false);
    assert.equal(disk.maxOutputTokens, 8192);

  } finally {
    child.kill("SIGTERM");
    rmSync(tmpDir, { recursive: true, force: true });
  }
});
