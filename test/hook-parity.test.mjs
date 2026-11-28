import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, "..");
const MJS_HOOK = join(REPO_ROOT, "plugins", "claude-code", "pre-tool-use.mjs");

const targetDir = process.env.CARGO_TARGET_DIR || "/Volumes/SanDisk/cargo-target/token-guard";
const RUST_BINARY_CANDIDATES = [
	join(targetDir, "release", "token-guard-hook"),
	join(REPO_ROOT, "desktop", "target", "release", "token-guard-hook"),
	join(targetDir, "debug", "token-guard-hook"),
	join(REPO_ROOT, "desktop", "target", "debug", "token-guard-hook"),
];

const RUST_BINARY = RUST_BINARY_CANDIDATES.find((p) => existsSync(p)) || null;

test("hook-parity: Rust binary matches Node .mjs hook behavior exactly", (t) => {
	if (!RUST_BINARY) {
		t.skip(`token-guard-hook binary not built yet (checked ${RUST_BINARY_CANDIDATES.join(", ")})`);
		return;
	}

	const fixtures = [
		{
			name: "WebFetch blocked",
			stdin: JSON.stringify({
				tool_name: "WebFetch",
				tool_input: { url: "https://example.com/api" },
			}),
			env: {},
		},
		{
			name: "WebFetch allowed when flag disabled",
			stdin: JSON.stringify({
				tool_name: "WebFetch",
				tool_input: { url: "https://example.com/api" },
			}),
			flags: { blockBuiltInWebFetch: false },
			env: {},
		},
		{
			name: "traycer_get_transcript blocked",
			stdin: JSON.stringify({
				tool_name: "traycer_get_transcript",
				tool_input: { agentId: "peer-agent-123" },
			}),
			env: {},
		},
		{
			name: "traycer_get_transcript allowed via env override",
			stdin: JSON.stringify({
				tool_name: "traycer_get_transcript",
				tool_input: { agentId: "peer-agent-123" },
			}),
			env: { TOKEN_GUARD_ALLOW_TRANSCRIPT: "1" },
		},
		{
			name: "Agent subagent rewritten from default/none to haiku and max_turns capped",
			stdin: JSON.stringify({
				tool_name: "Agent",
				tool_input: {
					prompt: "Please analyze this file",
					max_turns: 50,
				},
			}),
			env: {},
		},
		{
			name: "Agent subagent opus rewritten to haiku",
			stdin: JSON.stringify({
				tool_name: "Agent",
				tool_input: {
					prompt: "Solve complex issue",
					model: "claude-3-opus",
					max_turns: 20,
				},
			}),
			env: {},
		},
		{
			name: "Agent subagent with [ALLOW_OPUS] kept intact",
			stdin: JSON.stringify({
				tool_name: "Agent",
				tool_input: {
					prompt: "Important task [ALLOW_OPUS]",
					model: "claude-3-opus",
					max_turns: 10,
				},
			}),
			env: {},
		},
		{
			name: "traycer_send_message oversized auto-spilled and truncated",
			stdin: JSON.stringify({
				tool_name: "traycer_send_message",
				tool_input: {
					recipient: "lead-agent",
					message: Array.from({ length: 20 }, (_, i) => `line ${i + 1}: ${"word ".repeat(10)}`).join("\n"),
				},
			}),
			env: {},
		},
		{
			name: "traycer_send_message short allowed normally",
			stdin: JSON.stringify({
				tool_name: "traycer_send_message",
				tool_input: {
					recipient: "lead-agent",
					message: "Short status update",
				},
			}),
			env: {},
		},
		{
			name: "Normal allowed tool (Bash)",
			stdin: JSON.stringify({
				tool_name: "Bash",
				tool_input: { command: "git status" },
			}),
			env: {},
		},
		{
			name: "Empty stdin handled gracefully",
			stdin: "",
			env: {},
		},
	];

	for (const fixture of fixtures) {
		const tempDir = mkdtempSync(join(tmpdir(), "tg-parity-"));
		const flagsPath = join(tempDir, "flags.json");
		const logMjs = join(tempDir, "events-mjs.jsonl");
		const logRust = join(tempDir, "events-rust.jsonl");
		const spillMjs = join(tempDir, "spills-mjs");
		const spillRust = join(tempDir, "spills-rust");

		try {
			if (fixture.flags) {
				writeFileSync(flagsPath, JSON.stringify(fixture.flags));
			}

			const run = (cmd, args, logPath, spillDir) => {
				return spawnSync(cmd, args, {
					input: fixture.stdin,
					encoding: "utf8",
					env: {
						...process.env,
						...fixture.env,
						HOME: tempDir,
						TOKEN_GUARD_FLAGS_PATH: flagsPath,
						CLAUDE_TOKEN_GUARD_LOG: logPath,
						TOKEN_GUARD_SPILL_DIR: spillDir,
					},
				});
			};

			const mjsRes = run(process.execPath, [MJS_HOOK], logMjs, spillMjs);
			const rustRes = run(RUST_BINARY, [], logRust, spillRust);

			assert.equal(
				rustRes.status,
				mjsRes.status,
				`[${fixture.name}] Exit code mismatch: rust=${rustRes.status}, mjs=${mjsRes.status}`,
			);

			if (mjsRes.stdout.trim() || rustRes.stdout.trim()) {
				const mjsOut = JSON.parse(mjsRes.stdout.trim());
				const rustOut = JSON.parse(rustRes.stdout.trim());

				// Normalize spill file path in message if any
				if (mjsOut.hookSpecificOutput?.updatedInput?.message) {
					mjsOut.hookSpecificOutput.updatedInput.message =
						mjsOut.hookSpecificOutput.updatedInput.message.replace(/auto-spilled by agent-token-guard to: .*\]/, "auto-spilled");
				}
				if (rustOut.hookSpecificOutput?.updatedInput?.message) {
					rustOut.hookSpecificOutput.updatedInput.message =
						rustOut.hookSpecificOutput.updatedInput.message.replace(/auto-spilled by agent-token-guard to: .*\]/, "auto-spilled");
				}

				assert.deepEqual(
					rustOut,
					mjsOut,
					`[${fixture.name}] stdout JSON output mismatch`,
				);
			}

			assert.equal(
				rustRes.stderr,
				mjsRes.stderr,
				`[${fixture.name}] stderr output mismatch`,
			);

			if (existsSync(logMjs) && existsSync(logRust)) {
				const mjsEvent = JSON.parse(readFileSync(logMjs, "utf8").trim());
				const rustEvent = JSON.parse(readFileSync(logRust, "utf8").trim());

				delete mjsEvent.timestamp;
				delete rustEvent.timestamp;
				delete mjsEvent.spillFile;
				delete rustEvent.spillFile;

				assert.deepEqual(
					rustEvent,
					mjsEvent,
					`[${fixture.name}] logged event fields mismatch`,
				);
			}
		} finally {
			rmSync(tempDir, { recursive: true, force: true });
		}
	}
});
