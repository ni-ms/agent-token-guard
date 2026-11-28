import assert from "node:assert/strict";
import test from "node:test";
import {
	DEFAULT_PRICES,
	estimateEvent,
	summarizeSavings,
} from "../src/savings.mjs";

test("estimateEvent maps guard events and ignores non-saving events", () => {
	assert.equal(
		estimateEvent({ event: "pre_tool_use.allowed", tool: "Bash" }),
		null,
	);
	assert.equal(estimateEvent({ event: "plugin.loaded" }), null);
	const title = estimateEvent({
		event: "request.blocked",
		kind: "title",
		model: "claude-sonnet",
	});
	assert.equal(title.guard, "blockTitleGeneration");
	assert.equal(title.tokens, 600);
	assert.ok(Math.abs(title.usd - (600 * DEFAULT_PRICES.sonnet) / 1e6) < 1e-9);
	const logged = estimateEvent({
		event: "pre_tool_use.blocked",
		tool: "WebFetch",
		tokensSaved: 1234,
	});
	assert.equal(logged.tokens, 1234);
	const spill = estimateEvent({
		event: "tool.a2a_spilled",
		originalChars: 4400,
		newChars: 400,
	});
	assert.equal(spill.tokens, 1000);
	const downgrade = estimateEvent({
		event: "pre_tool_use.rewritten",
		originalModel: "default(inherited)",
		enforcedModel: "haiku",
	});
	assert.equal(downgrade.tokens, 0);
	assert.ok(downgrade.usd > 0);
});

test("summarizeSavings builds zero-filled cumulative series inside the range", () => {
	const now = Date.parse("2026-11-28T12:00:00Z");
	const events = [
		{
			timestamp: "2026-11-27T10:00:00Z",
			event: "request.blocked",
			kind: "title",
		},
		{
			timestamp: "2026-11-28T10:00:00Z",
			event: "request.blocked",
			kind: "compaction",
		},
		{
			timestamp: "2026-01-01T10:00:00Z",
			event: "request.blocked",
			kind: "title",
		},
		{ timestamp: "bad", event: "request.blocked", kind: "title" },
	];
	const s = summarizeSavings({
		events,
		range: "7d",
		now,
		home: "/nonexistent",
	});
	assert.equal(s.daily.length, 7);
	assert.equal(s.totals.tokens, 8600);
	assert.equal(s.totals.events, 2);
	assert.equal(s.daily.at(-1).cumulativeTokens, 8600);
	assert.equal(s.byGuard[0].guard, "skipCompactionLlm");
	assert.equal(s.recent[0].guard, "skipCompactionLlm");
	const all = summarizeSavings({
		events,
		range: "all",
		now,
		home: "/nonexistent",
	});
	assert.equal(all.totals.events, 3);
	assert.equal(all.daily[0].date, "2026-01-01");
	assert.equal(
		summarizeSavings({ events: [], range: "bogus", now, home: "/x" }).range,
		"30d",
	);
});
