import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

test("official MCP SDK client connects, discovers and updates policy through the real subprocess", {
	timeout: 15000,
}, async () => {
	const dir = mkdtempSync(join(tmpdir(), "tg-sdk-"));
	const flagsPath = join(dir, "flags.json");
	const client = new Client({
		name: "token-guard-interop-test",
		version: "1.0.0",
	});
	const transport = new StdioClientTransport({
		command: process.execPath,
		args: [fileURLToPath(new URL("../bin/mcp.mjs", import.meta.url))],
		env: { ...process.env, TOKEN_GUARD_FLAGS_PATH: flagsPath },
		stderr: "pipe",
	});
	try {
		await client.connect(transport);
		const list = await client.listTools();
		assert.equal(list.tools.length, 4);
		const status = await client.callTool({ name: "get_status", arguments: {} });
		assert.ok(
			JSON.parse(status.content[0].text).integrations.some(
				(i) => i.id === "codex" && i.status === "not_enforced",
			),
		);
		const saved = await client.callTool({
			name: "update_flags",
			arguments: { flags: { blockTitleGeneration: false } },
		});
		assert.equal(saved.isError, undefined);
		assert.equal(
			JSON.parse(readFileSync(flagsPath, "utf8")).blockTitleGeneration,
			false,
		);
		const invalid = await client.callTool({
			name: "update_flags",
			arguments: { flags: { maxOutputTokens: true } },
		});
		assert.equal(invalid.isError, true);
		const flags = await client.callTool({ name: "get_flags", arguments: {} });
		assert.equal(
			JSON.parse(flags.content[0].text).flags.blockTitleGeneration,
			false,
		);
	} finally {
		await client.close();
		rmSync(dir, { recursive: true, force: true });
	}
});
