import assert from "node:assert/strict";
import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { DEFAULT_FLAGS } from "../src/flags.mjs";
import { createDashboardServer } from "../src/web-server.mjs";

async function setup(t) {
	const root = mkdtempSync(join(tmpdir(), "token-guard-dashboard-"));
	const home = join(root, "home");
	const uiRoot = join(root, "ui");
	const flagsPath = join(root, "config", "flags.json");
	mkdirSync(home, { recursive: true });
	mkdirSync(uiRoot, { recursive: true });
	const server = createDashboardServer({ flagsPath, home, uiRoot });
	await new Promise((resolve, reject) => {
		server.once("error", reject);
		server.listen(0, "127.0.0.1", resolve);
	});
	t.after(async () => {
		await new Promise((resolve) => server.close(resolve));
		rmSync(root, { recursive: true, force: true });
	});
	const base = `http://127.0.0.1:${server.address().port}`;
	return { root, home, uiRoot, flagsPath, server, base };
}
async function request(
	base,
	path,
	{ method = "GET", headers = {}, body } = {},
) {
	const response = await fetch(base + path, { method, headers, body });
	const text = await response.text();
	let data;
	try {
		data = JSON.parse(text);
	} catch {
		data = text;
	}
	return { response, data, text };
}
async function rawRequest(port, path, headers = {}) {
	return new Promise((resolve, reject) => {
		const req = http.request(
			{ host: "127.0.0.1", port, path, headers },
			(res) => {
				let text = "";
				res.setEncoding("utf8");
				res.on("data", (chunk) => (text += chunk));
				res.on("end", () => resolve({ status: res.statusCode, text }));
			},
		);
		req.on("error", reject);
		req.end();
	});
}

test("flags API rejects invalid updates without changing disk and persists valid updates", async (t) => {
	const { base, flagsPath } = await setup(t);
	const initial = await request(base, "/api/flags");
	assert.equal(initial.response.status, 200);
	assert.deepEqual(initial.data.flags, DEFAULT_FLAGS);
	const invalids = [
		{ unexpected: true },
		{ blockTitleGeneration: "false" },
		{ maxOutputTokens: 255 },
		{ maxOutputTokens: 262145 },
		{ maxOutputTokens: 12.5 },
		{ maxA2aChars: 999999999 },
		{ maxA2aLines: 0 },
		{ maxSubagentTurns: 1001 },
		{ enforcedSubagentModel: "unsafe" },
	];
	for (const update of invalids) {
		const before = await import("node:fs").then((fs) =>
			fs.existsSync(flagsPath) ? readFileSync(flagsPath, "utf8") : null,
		);
		const { response, data } = await request(base, "/api/flags", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify(update),
		});
		assert.equal(response.status, 400, JSON.stringify(update));
		assert.equal(
			await import("node:fs").then((fs) =>
				fs.existsSync(flagsPath) ? readFileSync(flagsPath, "utf8") : null,
			),
			before,
		);
		assert.equal(data.ok, false);
	}
	const saved = await request(base, "/api/flags", {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ blockTitleGeneration: false, maxA2aLines: 20 }),
	});
	assert.equal(saved.response.status, 200);
	assert.equal(saved.data.flags.blockTitleGeneration, false);
	assert.equal(JSON.parse(readFileSync(flagsPath, "utf8")).maxA2aLines, 20);
	assert.equal(
		(await request(base, "/api/flags")).data.flags.blockTitleGeneration,
		false,
	);
});

test("API rejects hostile Host and Origin, non-JSON and oversized POST bodies; limits methods", async (t) => {
	const { base, flagsPath } = await setup(t);
	assert.equal(
		(
			await rawRequest(new URL(base).port, "/api/flags", {
				host: "evil.example",
			})
		).status,
		403,
	);
	assert.equal(
		(
			await request(base, "/api/flags", {
				headers: { origin: "https://evil.example" },
			})
		).response.status,
		403,
	);
	assert.equal(
		(
			await request(base, "/api/flags", {
				method: "POST",
				headers: { "content-type": "text/plain" },
				body: "{}",
			})
		).response.status,
		415,
	);
	const oversized = await request(base, "/api/flags", {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: " ".repeat(16385),
	});
	assert.equal(oversized.response.status, 413);
	assert.equal(oversized.data.ok, false);
	assert.equal(
		await import("node:fs").then((fs) => fs.existsSync(flagsPath)),
		false,
	);
	for (const path of ["/api/flags", "/api/integrations", "/api/events"]) {
		assert.equal(
			(await request(base, path, { method: "PUT" })).response.status,
			405,
		);
	}
	assert.equal(
		(await request(base, "/missing.js", { method: "POST" })).response.status,
		405,
	);
});

test("integrations report Codex as not enforced and absent adapters honestly", async (t) => {
	const { base } = await setup(t);
	const { response, data } = await request(base, "/api/integrations");
	assert.equal(response.status, 200);
	assert.equal(
		data.integrations.find((x) => x.id === "codex").status,
		"not_enforced",
	);
	assert.equal(
		data.integrations.find((x) => x.id === "opencode").status,
		"not_installed",
	);
	assert.equal(
		data.integrations.find((x) => x.id === "claude").status,
		"not_installed",
	);
});

test("events tolerate partial and malformed JSONL lines and enforce bounded tail limit", async (t) => {
	const { base, home } = await setup(t);
	const opencode = join(home, ".config/opencode/token-guard-events.jsonl");
	const claude = join(home, ".claude/token-guard-events.jsonl");
	mkdirSync(join(home, ".config/opencode"), { recursive: true });
	mkdirSync(join(home, ".claude"), { recursive: true });
	writeFileSync(
		opencode,
		'{"timestamp":"2025-01-01","event":"old"}\nnope\n{"timestamp":"2026-01-01","event":"new"}\n{"partial":',
	);
	writeFileSync(
		claude,
		Array.from({ length: 520 }, (_, i) =>
			JSON.stringify({ timestamp: String(i).padStart(4, "0"), event: `e${i}` }),
		).join("\n"),
	);
	const { data } = await request(base, "/api/events");
	assert.equal(data.events.length, 100);
	assert.ok(data.events.some((e) => e.event === "new"));
	assert.ok(!data.events.some((e) => e.partial));
	const all = await (await import("../src/integrations.mjs")).readGuardEvents({
		home,
		limit: 9999,
	});
	assert.equal(all.length, 500);
	assert.ok(all.some((e) => e.event === "new"));
	assert.ok(!all.some((e) => e.partial));
});

test("static UI serves only the supplied fixture; GET endpoints do not mutate flags", async (t) => {
	const { base, uiRoot, flagsPath } = await setup(t);
	writeFileSync(join(uiRoot, "index.html"), "<h1>fixture UI</h1>");
	writeFileSync(join(uiRoot, "app.js"), "window.fixture = true;");
	for (const path of ["/", "/app.js"]) {
		const { response, text } = await request(base, path);
		assert.equal(response.status, 200);
		assert.match(text, /fixture/);
	}
	for (const path of ["/api/flags", "/api/integrations", "/api/events"])
		await request(base, path);
	const fs = await import("node:fs");
	assert.equal(fs.existsSync(flagsPath), false);
	assert.notEqual(
		(await request(base, "/../../etc/passwd")).response.status,
		200,
	);
});
