import assert from "node:assert/strict";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { readFlagState, saveFlags, validateFlags } from "../src/flags.mjs";
import { getIntegrationStatus, readGuardEvents } from "../src/integrations.mjs";

test("corrupted stored flags are normalized; valid saves cannot preserve unknown or invalid values", () => {
	const dir = mkdtempSync(join(tmpdir(), "tg-policy-"));
	const path = join(dir, "flags.json");
	try {
		writeFileSync(
			path,
			JSON.stringify({
				maxOutputTokens: true,
				blockTranscriptPulls: "false",
				secret: "private",
				maxA2aChars: 300,
			}),
		);
		assert.ok(readFlagState(path).warning);
		const saved = saveFlags({ blockTitleGeneration: false }, path);
		assert.doesNotThrow(() => validateFlags(saved));
		assert.equal(saved.maxA2aChars, 300);
		assert.equal(saved.blockTitleGeneration, false);
		assert.equal(saved.blockTranscriptPulls, true);
		assert.equal(Object.hasOwn(saved, "secret"), false);
		assert.equal(readFileSync(path, "utf8").includes("private"), false);
		assert.equal(readFlagState(path).warning, null);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("busy cross-process writer fails explicitly without changing flags or removing its lock", () => {
	const dir = mkdtempSync(join(tmpdir(), "tg-policy-"));
	const path = join(dir, "flags.json");
	try {
		saveFlags({ blockTitleGeneration: false }, path);
		const before = readFileSync(path, "utf8");
		writeFileSync(`${path}.lock`, "another-writer");
		assert.throws(() => saveFlags({ blockTranscriptPulls: false }, path), {
			code: "TOKEN_GUARD_BUSY",
		});
		assert.equal(readFileSync(path, "utf8"), before);
		assert.equal(existsSync(`${path}.lock`), true);
		rmSync(`${path}.lock`);
		const saved = saveFlags({ blockTranscriptPulls: false }, path);
		assert.equal(saved.blockTitleGeneration, false);
		assert.equal(saved.blockTranscriptPulls, false);
		assert.equal(existsSync(`${path}.lock`), false);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("telemetry projection excludes URLs, payloads and arbitrary fields; inert plugin is not configured", () => {
	const home = mkdtempSync(join(tmpdir(), "tg-events-"));
	try {
		mkdirSync(join(home, ".claude"), { recursive: true });
		mkdirSync(join(home, ".config/opencode/plugins/block-auxiliary"), {
			recursive: true,
		});
		writeFileSync(
			join(home, ".claude/token-guard-events.jsonl"),
			JSON.stringify({
				timestamp: "2026",
				event: "blocked",
				url: "https://user:pass@example.com?token=private",
				headers: { authorization: "private" },
				input: "private",
				reason: "policy",
				secret: "private",
			}),
		);
		writeFileSync(
			join(home, ".config/opencode/plugins/block-auxiliary/index.js"),
			"// inert",
		);
		const events = readGuardEvents({ home });
		assert.equal(events[0].reason, "policy");
		assert.equal(JSON.stringify(events).includes("private"), false);
		assert.equal(
			getIntegrationStatus({ home }).integrations.find(
				(i) => i.id === "opencode",
			).status,
			"not_installed",
		);
	} finally {
		rmSync(home, { recursive: true, force: true });
	}
});

test("malformed Claude hook groups do not crash status; limited matcher is partial coverage", () => {
	const home = mkdtempSync(join(tmpdir(), "tg-hook-status-"));
	try {
		mkdirSync(join(home, ".claude/hooks"), { recursive: true });
		const hook = join(home, ".claude/hooks/pre-tool-use.mjs");
		writeFileSync(hook, "// fixture");
		const status = () =>
			getIntegrationStatus({ home }).integrations.find(
				(i) => i.id === "claude",
			);
		const settings = (value) =>
			writeFileSync(join(home, ".claude/settings.json"), JSON.stringify(value));
		settings({ hooks: { PreToolUse: {} } });
		assert.equal(status().status, "not_installed");
		settings({ hooks: { PreToolUse: [null, { hooks: [null] }] } });
		assert.equal(status().status, "not_installed");
		settings({
			hooks: {
				PreToolUse: [
					{
						matcher: "Read",
						hooks: [
							{ type: "command", command: `${process.execPath} ${hook}` },
						],
					},
				],
			},
		});
		assert.equal(status().status, "partial");
		settings({
			hooks: {
				PreToolUse: [
					{
						matcher: ".*",
						hooks: [{ type: "command", command: `echo ${hook}` }],
					},
				],
			},
		});
		assert.equal(status().status, "not_installed");
		settings({
			hooks: {
				PreToolUse: [
					{
						matcher: ".*",
						hooks: [
							{ type: "command", command: `${process.execPath} ${hook}` },
						],
					},
				],
			},
		});
		assert.equal(status().status, "configured");
	} finally {
		rmSync(home, { recursive: true, force: true });
	}
});
