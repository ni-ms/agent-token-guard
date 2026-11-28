import assert from "node:assert/strict";
import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { chromium } from "playwright";
import { createDashboardServer } from "../src/web-server.mjs";

test("built dashboard flows work in Chromium without touching user settings", {
	timeout: 60_000,
}, async (t) => {
	const root = mkdtempSync(join(tmpdir(), "token-guard-ui-"));
	const flagsPath = join(root, "flags.json");
	const home = join(root, "home");
	mkdirSync(join(home, ".claude"), { recursive: true });
	const now = Date.now();
	writeFileSync(
		join(home, ".claude", "token-guard-events.jsonl"),
		[
			{
				timestamp: new Date(now - 2 * 86400000).toISOString(),
				event: "pre_tool_use.blocked",
				tool: "WebFetch",
				tokensSaved: 3000,
				savingsModel: "haiku",
			},
			{
				timestamp: new Date(now - 3600000).toISOString(),
				event: "pre_tool_use.rewritten",
				tool: "Agent",
				originalModel: "default(inherited)",
				enforcedModel: "haiku",
			},
			{
				timestamp: new Date(now - 60000).toISOString(),
				event: "pre_tool_use.allowed",
				tool: "Bash",
			},
		]
			.map((e) => JSON.stringify(e))
			.join("\n") + "\n",
	);
	const server = createDashboardServer({ flagsPath, home });
	await new Promise((resolve, reject) => {
		server.once("error", reject);
		server.listen(0, "127.0.0.1", resolve);
	});
	const browser = await chromium.launch({
		headless: true,
		executablePath:
			process.env.CHROME_PATH ||
			"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
	});
	const page = await browser.newPage({
		viewport: { width: 1280, height: 900 },
	});
	const errors = [];
	let expectSaveFailure = false;
	page.on("pageerror", (error) => errors.push(error.message));
	page.on("console", (message) => {
		if (
			message.type() === "error" &&
			!(
				expectSaveFailure && /Failed to load resource.*500/.test(message.text())
			)
		)
			errors.push(message.text());
	});
	t.after(async () => {
		await browser.close();
		await new Promise((resolve) => server.close(resolve));
		rmSync(root, { recursive: true, force: true });
	});
	await page.goto(`http://127.0.0.1:${server.address().port}`);
	await page.getByRole("tab", { name: "Overview" }).waitFor();
	await page.getByText("Savings over time").waitFor();
	await page.locator(".recharts-area-curve").waitFor();
	await page.getByText("Blocked a WebFetch summarisation call").waitFor();
	await page.getByText("Ran subagent on haiku instead of opus").waitFor();
	const savings = await page.evaluate(() =>
		fetch("/api/savings?range=7d").then((r) => r.json()),
	);
	assert.equal(savings.totals.events, 2, "allowed calls are not savings");
	assert.equal(savings.totals.tokens, 3000);
	assert.equal(savings.daily.length, 7);
	await page.getByRole("radio", { name: "Tokens" }).click();
	await page.getByRole("radio", { name: "All" }).click();
	await page.getByText(/Money saved · all time/).waitFor();
	await page.getByRole("tab", { name: "Policies" }).click();
	const switches = page.getByRole("switch");
	await switches.first().waitFor();
	const toggle = switches.first();
	const prior = await toggle.isChecked();
	await toggle.setChecked(!prior);
	await page.waitForFunction(
		(target) =>
			fetch("/api/flags")
				.then((r) => r.json())
				.then((d) => d.flags.blockTitleGeneration === target),
		!prior,
	);
	await page.reload();
	await page.getByRole("tab", { name: "Policies" }).click();
	assert.equal(
		await switches.first().getAttribute("aria-checked"),
		String(!prior),
		"toggle persisted after reload",
	);

	const numericInputs = page.locator("input[type=number]");
	await numericInputs.first().fill("1");
	await page.getByRole("button", { name: /Apply/i }).click();
	await page.getByText(/Must be an integer/).waitFor();
	assert.notEqual(
		JSON.parse(readFileSync(flagsPath, "utf8")).maxOutputTokens,
		1,
		"invalid numeric value was rejected",
	);
	await numericInputs.first().fill("2048");
	await page.getByRole("button", { name: /Apply/i }).click();
	await page.waitForFunction(() =>
		fetch("/api/flags")
			.then((r) => r.json())
			.then((d) => d.flags.maxOutputTokens === 2048),
	);

	await page.getByRole("button", { name: "Toggle theme" }).click();
	assert.match(
		await page
			.getByRole("button", { name: "Toggle theme" })
			.getAttribute("title"),
		/dark mode/i,
	);
	await page.getByRole("button", { name: "Toggle theme" }).click();
	await page.getByRole("tab", { name: "Harnesses" }).click();
	await page.getByText("NOT ENFORCED").waitFor();
	await page.getByRole("button", { name: "View Codex coverage" }).click();
	await page.getByRole("dialog").waitFor();
	await page.getByRole("button", { name: "Close", exact: true }).click();
	await page.getByRole("tab", { name: "Activity" }).click();
	await page
		.getByText(/Audit Log/i)
		.first()
		.waitFor();

	await page.setViewportSize({ width: 390, height: 844 });
	const dimensions = await page.evaluate(() => ({
		scroll: document.documentElement.scrollWidth,
		client: document.documentElement.clientWidth,
	}));
	assert.ok(
		dimensions.scroll <= dimensions.client,
		`mobile horizontal overflow: ${JSON.stringify(dimensions)}`,
	);

	await page.route("**/api/flags", (route) =>
		route.request().method() === "POST"
			? route.fulfill({
					status: 500,
					contentType: "application/json",
					body: JSON.stringify({ error: "simulated failure" }),
				})
			: route.continue(),
	);
	await page.getByRole("tab", { name: "Policies" }).click();
	const rollbackToggle = switches.first();
	const rollbackPrior = await rollbackToggle.isChecked();
	expectSaveFailure = true;
	await rollbackToggle.setChecked(!rollbackPrior);
	await page.getByText(/failed|error|unable/i).waitFor({ timeout: 5000 });
	assert.equal(
		await rollbackToggle.isChecked(),
		rollbackPrior,
		"failed save restores checkbox",
	);
	await page.unroute("**/api/flags");
	expectSaveFailure = false;
	assert.deepEqual(errors, [], `browser errors: ${errors.join("; ")}`);
});
