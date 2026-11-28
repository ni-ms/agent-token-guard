import {
	closeSync,
	existsSync,
	fstatSync,
	openSync,
	readFileSync,
	readSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { DEFAULT_FLAGS_PATH } from "./flags.mjs";

function readJson(path) {
	try {
		return JSON.parse(readFileSync(path, "utf8"));
	} catch {
		return null;
	}
}

// Bounded tail reads: telemetry grows continuously and may end in a partial write.
export function readGuardEvents({ home = homedir(), limit = 100 } = {}) {
	const events = [];
	for (const [source, path] of [
		["opencode", join(home, ".config/opencode/token-guard-events.jsonl")],
		["claude", join(home, ".claude/token-guard-events.jsonl")],
	]) {
		let fd;
		try {
			fd = openSync(path, "r");
			const size = fstatSync(fd).size;
			const start = Math.max(0, size - 262144);
			const buf = Buffer.alloc(size - start);
			const bytes = readSync(fd, buf, 0, buf.length, start);
			const lines = buf.subarray(0, bytes).toString("utf8").split("\n");
			if (start) lines.shift();
			for (const line of lines) {
				try {
					const event = JSON.parse(line);
					if (event && typeof event === "object") {
						const safe = { source };
						for (const key of [
							"timestamp",
							"event",
							"kind",
							"tool",
							"reason",
							"pid",
							"sessionID",
							"model",
							"agent",
							"originalChars",
							"originalLines",
							"newChars",
							"originalEffort",
							"enforcedEffort",
							"tokensSaved",
							"savingsModel",
							"originalModel",
							"enforcedModel",
						]) {
							const value = event[key];
							if (typeof value === "string") safe[key] = value.slice(0, 2000);
							else if (typeof value === "number" && Number.isFinite(value))
								safe[key] = value;
						}
						events.push(safe);
					}
				} catch {
					/* incomplete or malformed line */
				}
			}
		} catch {
			/* absence is reported as missing evidence */
		} finally {
			if (fd !== undefined) closeSync(fd);
		}
	}
	return events
		.sort((a, b) =>
			String(b.timestamp || "").localeCompare(String(a.timestamp || "")),
		)
		.slice(0, Math.min(500, Math.max(1, Number(limit) || 100)));
}

export function getIntegrationStatus({
	home = homedir(),
	flagsPath = process.env.TOKEN_GUARD_FLAGS_PATH || DEFAULT_FLAGS_PATH,
} = {}) {
	const opencodePath = join(
		home,
		".config/opencode/plugins/block-auxiliary/index.js",
	);
	const settingsPath = join(home, ".claude/settings.json");
	const claudeSettings = readJson(settingsPath);
	const claudeMcp = Boolean(
		readJson(join(home, ".claude.json"))?.mcpServers?.agent_token_guard,
	);
	const opencodeMcp = Boolean(
		readJson(join(home, ".config/opencode/opencode.json"))?.mcp
			?.agent_token_guard,
	);
	let codexMcp = false;
	try {
		codexMcp = /^\[mcp_servers\.agent_token_guard\]\s*$/m.test(
			readFileSync(join(home, ".codex/config.toml"), "utf8"),
		);
	} catch {}

	const expectedHook = join(home, ".claude/hooks/pre-tool-use.mjs");
	const groups = Array.isArray(claudeSettings?.hooks?.PreToolUse)
		? claudeSettings.hooks.PreToolUse
		: [];
	const matchingGroups = groups.filter(
		(group) =>
			group &&
			Array.isArray(group.hooks) &&
			group.hooks.some((h) => {
				if (h?.type !== "command" || typeof h.command !== "string")
					return false;
				const tokens = [
					...h.command.matchAll(/"([^"]*)"|'([^']*)'|(\S+)/g),
				].map((m) => m[1] ?? m[2] ?? m[3]);
				return (
					tokens.length === 2 &&
					/^node(?:\.exe)?$/.test(basename(tokens[0])) &&
					tokens[1] === expectedHook
				);
			}),
	);
	const requiredTools = [
		"WebFetch",
		"Agent",
		"Task",
		"traycer_send_message",
		"mcp__traycer_a2a__traycer_send_message",
		"traycer_get_transcript",
		"mcp__traycer_a2a__traycer_get_transcript",
	];
	const missingTools = requiredTools.filter(
		(tool) =>
			!matchingGroups.some((group) => {
				if (!group.matcher) return true;
				if (typeof group.matcher !== "string" || group.matcher.length > 2000)
					return false;
				try {
					return new RegExp(`^(?:${group.matcher})$`).test(tool);
				} catch {
					return false;
				}
			}),
	);
	const hookConfigured = matchingGroups.length > 0;
	const hookExists = existsSync(expectedHook);
	const hookComplete =
		hookConfigured && hookExists && missingTools.length === 0;
	const events = readGuardEvents({ home, limit: 500 });
	const evidence = (source) =>
		events
			.filter((e) => e.source === source)
			.slice(0, 3)
			.map((e) => `${e.timestamp || "Undated"}: ${e.event}`);
	let opencodeRegistered = false;
	try {
		const config = JSON.parse(
			readFileSync(
				join(home, ".config/opencode/opencode.jsonc"),
				"utf8",
			).replace(/^\s*\/\/.*$/gm, ""),
		);
		opencodeRegistered =
			Array.isArray(config.plugins) &&
			config.plugins.some((p) =>
				String(typeof p === "string" ? p : p?.package || "").includes(
					"block-auxiliary",
				),
			);
	} catch {
		/* no registered adapter */
	}
	const opencodeExists = existsSync(opencodePath) && opencodeRegistered;
	const traycerExists = existsSync(join(home, ".traycer/host/pid.json"));
	return {
		flagsPath,
		dashboardUrl: "http://127.0.0.1:4319",
		integrations: [
			{
				id: "traycer",
				name: "Traycer",
				status: traycerExists ? "detected" : "not_detected",
				detail: traycerExists
					? "Local Traycer host metadata detected. Dashboard and MCP bridge provide controls."
					: "No local Traycer host metadata found.",
				evidence: traycerExists
					? ["Local host metadata file exists; liveness not verified."]
					: [],
				capabilities: [
					"Dashboard in browser tile",
					"Standard MCP control bridge",
					"Shared hot-reloaded flags",
				],
				limitations: [
					"No native Traycer settings panel or universal slash-command integration.",
					"Enforcement depends on the harness adapter.",
				],
			},
			{
				id: "opencode",
				name: "OpenCode V2",
				status: opencodeExists ? "configured" : "not_installed",
				detail: opencodeExists
					? "Plugin file installed. Recent audit entries below are historical evidence."
					: "Plugin file or configuration registration missing.",
				evidence: [
					...(opencodeMcp
						? [
								"MCP controls registered in provider configuration; loading is session-dependent.",
							]
						: []),
					...evidence("opencode"),
				],
				capabilities: [
					"Title interception",
					"Tool guards",
					"Context and output controls",
				],
				limitations: [
					"File presence does not prove this chat loaded the plugin.",
					"Saved flags override startup defaults in the current Token Guard adapter.",
				],
			},
			{
				id: "claude",
				name: "Claude Code",
				status: hookComplete
					? "configured"
					: hookConfigured && hookExists
						? "partial"
						: "not_installed",
				detail: hookComplete
					? "PreToolUse command and required tool matchers configured; hook file exists."
					: hookConfigured && hookExists
						? `Hook configured with incomplete tool coverage. Missing: ${missingTools.join(", ")}`
						: "Expected Token Guard PreToolUse command missing or not configured.",
				evidence: [
					...(claudeMcp
						? [
								"MCP controls registered in provider configuration; loading is session-dependent.",
							]
						: []),
					...evidence("claude"),
				],
				capabilities: [
					"Tool blocking",
					"Subagent input rewriting",
					"A2A message spilling",
				],
				limitations: [
					"An active Claude session must load the settings.",
					"Output ceilings and title interception are not provided by this hook.",
				],
			},
			{
				id: "codex",
				name: "Codex",
				status: "not_enforced",
				detail: codexMcp
					? "MCP controls registered locally. Direct request interception is not installed."
					: "Trace analysis and MCP controls are available; request interception is not installed.",
				evidence: codexMcp
					? [
							"MCP provider configuration detected; this does not establish interception.",
						]
					: [],
				capabilities: [
					"Local trace analysis",
					codexMcp
						? "MCP controls registered"
						: "MCP controls after registration",
				],
				limitations: [
					"OpenCode plugins and Claude hooks do not enforce policy in Codex.",
					"A proxy requires explicit provider routing; it is not automatically active.",
				],
			},
			{
				id: "proxy",
				name: "HTTP firewall",
				status: "not_verified",
				detail:
					"Optional proxy adapter. No provider routing or process liveness verified.",
				evidence: [],
				capabilities: [
					"Request payload controls when routed through the proxy",
				],
				limitations: [
					"Starting a proxy does not route provider traffic through it.",
				],
			},
		],
	};
}
