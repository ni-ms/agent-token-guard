// Token & cost savings estimator for agent-token-guard.
//
// Every guard event is mapped to the guard that produced it and an estimate of
// the tokens it avoided. Hooks write `tokensSaved` directly when they log an
// event; older events without it fall back to the same heuristics here, so the
// history stays continuous. All figures are ESTIMATES, not billing data.

import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

// Blended USD per 1M tokens by model tier. These defaults are rough
// placeholders - override them with TOKEN_GUARD_PRICES='{"opus":..,"sonnet":..,"haiku":..}'
// or a JSON file at ~/.config/opencode/token-guard-prices.json.
export const DEFAULT_PRICES = { opus: 15, sonnet: 3, haiku: 1, other: 3 };

// Heuristic token costs of the call each guard avoids.
export const ESTIMATES = {
	title: 600,
	compaction: 8000,
	webFetch: 3000,
	transcriptPull: 15000,
	effortClamp: 6000,
	subagentRun: 40000,
};

export const GUARDS = {
	blockTitleGeneration: "Skip chat title generation",
	skipCompactionLlm: "Skip AI compaction summaries",
	blockBuiltInWebFetch: "Block built-in WebFetch",
	blockTranscriptPulls: "Block full transcript pulls",
	autoSpillA2aMessages: "Shrink long agent messages",
	clampReasoningEffort: "Cap reasoning effort",
	enforcedSubagentModel: "Cheaper subagent model",
};

export function loadPrices(home = homedir()) {
	const prices = { ...DEFAULT_PRICES };
	const file = join(home, ".config", "opencode", "token-guard-prices.json");
	for (const raw of [
		existsSync(file) ? readFileSync(file, "utf8") : null,
		process.env.TOKEN_GUARD_PRICES,
	]) {
		if (!raw) continue;
		try {
			const parsed = JSON.parse(raw);
			for (const [k, v] of Object.entries(parsed))
				if (typeof v === "number" && v >= 0) prices[k] = v;
		} catch {
			// ignore malformed price overrides
		}
	}
	return prices;
}

export function modelTier(model) {
	const m = String(model || "").toLowerCase();
	if (m.includes("opus")) return "opus";
	if (m.includes("haiku")) return "haiku";
	if (m.includes("sonnet")) return "sonnet";
	return "other";
}

const perToken = (prices, tier) => (prices[tier] ?? prices.other) / 1e6;

/**
 * Classify one event. Returns null for events that saved nothing
 * (allowed calls, plugin loads, observations).
 */
export function estimateEvent(event, prices = DEFAULT_PRICES) {
	const name = String(event?.event || "");
	const tool = String(event?.tool || "");
	const given = Number(event?.tokensSaved);
	const has = Number.isFinite(given) && given >= 0;
	let guard = null;
	let tokens = 0;
	let usd = null;
	let summary = "";

	if (name === "request.blocked" && event.kind === "title") {
		guard = "blockTitleGeneration";
		tokens = ESTIMATES.title;
		summary = "Skipped session title generation";
	} else if (name === "request.blocked" && event.kind === "compaction") {
		guard = "skipCompactionLlm";
		tokens = ESTIMATES.compaction;
		summary = "Skipped AI compaction summary";
	} else if (name.endsWith(".blocked") && tool === "WebFetch") {
		guard = "blockBuiltInWebFetch";
		tokens = ESTIMATES.webFetch;
		summary = "Blocked a WebFetch summarisation call";
		usd = (has ? given : tokens) * perToken(prices, "haiku");
	} else if (name.endsWith(".blocked") && tool.includes("get_transcript")) {
		guard = "blockTranscriptPulls";
		tokens = ESTIMATES.transcriptPull;
		summary = "Blocked a full transcript pull";
	} else if (name.endsWith("a2a_spilled")) {
		guard = "autoSpillA2aMessages";
		const diff = Number(event.originalChars || 0) - Number(event.newChars || 0);
		tokens = Math.max(0, Math.round(diff / 4));
		summary = `Shrank an agent message (${Number(event.originalChars || 0).toLocaleString()} chars spilled to disk)`;
	} else if (name.endsWith("effort_clamped")) {
		guard = "clampReasoningEffort";
		tokens = ESTIMATES.effortClamp;
		summary = `Capped reasoning effort ${event.originalEffort || "high"} → ${event.enforcedEffort || "medium"}`;
	} else if (name === "pre_tool_use.rewritten") {
		// The work still happens, on a cheaper model: savings are price deltas.
		guard = "enforcedSubagentModel";
		const from = modelTier(
			String(event.originalModel || "").startsWith("default")
				? "opus"
				: event.originalModel,
		);
		const to = modelTier(event.enforcedModel);
		tokens = 0;
		const runTokens = has ? given : ESTIMATES.subagentRun;
		usd = Math.max(
			0,
			runTokens * (perToken(prices, from) - perToken(prices, to)),
		);
		summary = `Ran subagent on ${event.enforcedModel || to} instead of ${from}`;
		return { guard, tokens, usd, summary };
	} else {
		return null;
	}
	if (has) tokens = given;
	if (usd === null)
		usd =
			tokens * perToken(prices, modelTier(event.savingsModel || event.model));
	return { guard, tokens, usd, summary };
}

export function readAllEvents(home = homedir()) {
	const events = [];
	for (const [source, path] of [
		["opencode", join(home, ".config/opencode/token-guard-events.jsonl")],
		["claude", join(home, ".claude/token-guard-events.jsonl")],
	]) {
		if (!existsSync(path)) continue;
		for (const line of readFileSync(path, "utf8").split("\n")) {
			if (!line.trim()) continue;
			try {
				const e = JSON.parse(line);
				if (e && typeof e === "object") events.push({ source, ...e });
			} catch {
				// skip malformed lines
			}
		}
	}
	return events;
}

const RANGES = { "7d": 7, "30d": 30, "90d": 90 };
const DAY = 86400000;
const dayKey = (ms) => new Date(ms).toISOString().slice(0, 10);

/** Aggregate savings for the dashboard. range: 7d | 30d | 90d | all */
export function summarizeSavings({
	home = homedir(),
	range = "30d",
	now = Date.now(),
	events,
} = {}) {
	if (range !== "all" && !RANGES[range]) range = "30d";
	const prices = loadPrices(home);
	const all = events ?? readAllEvents(home);
	const since = range === "all" ? null : now - (RANGES[range] - 1) * DAY;
	const sinceDay = since === null ? null : dayKey(since);

	const daily = new Map();
	const byGuard = new Map();
	const recent = [];
	let tokens = 0;
	let usd = 0;
	let count = 0;
	let first = null;

	for (const e of all) {
		const ts = Date.parse(e.timestamp);
		if (!Number.isFinite(ts)) continue;
		const est = estimateEvent(e, prices);
		if (!est) continue;
		const day = dayKey(ts);
		if (sinceDay && day < sinceDay) continue;
		if (ts > now) continue;
		tokens += est.tokens;
		usd += est.usd;
		count += 1;
		if (first === null || day < first) first = day;
		const d = daily.get(day) || { tokens: 0, usd: 0, count: 0 };
		d.tokens += est.tokens;
		d.usd += est.usd;
		d.count += 1;
		daily.set(day, d);
		const g = byGuard.get(est.guard) || { tokens: 0, usd: 0, count: 0 };
		g.tokens += est.tokens;
		g.usd += est.usd;
		g.count += 1;
		byGuard.set(est.guard, g);
		recent.push({
			timestamp: e.timestamp,
			source: e.source,
			guard: est.guard,
			summary: est.summary,
			tokens: est.tokens,
			usd: est.usd,
		});
	}

	// Continuous day series (zero-filled) so the chart has no gaps.
	const series = [];
	const startDay = sinceDay ?? first;
	if (startDay) {
		let cumTokens = 0;
		let cumUsd = 0;
		for (
			let t = Date.parse(`${startDay}T00:00:00Z`);
			dayKey(t) <= dayKey(now);
			t += DAY
		) {
			const key = dayKey(t);
			const d = daily.get(key) || { tokens: 0, usd: 0, count: 0 };
			cumTokens += d.tokens;
			cumUsd += d.usd;
			series.push({
				date: key,
				tokens: d.tokens,
				usd: round(d.usd),
				count: d.count,
				cumulativeTokens: cumTokens,
				cumulativeUsd: round(cumUsd),
			});
		}
	}

	recent.sort((a, b) => Date.parse(b.timestamp) - Date.parse(a.timestamp));
	return {
		range,
		estimated: true,
		prices,
		totals: { tokens, usd: round(usd), events: count },
		daily: series,
		byGuard: [...byGuard.entries()]
			.map(([guard, v]) => ({
				guard,
				label: GUARDS[guard] || guard,
				tokens: v.tokens,
				usd: round(v.usd),
				count: v.count,
			}))
			.sort((a, b) => b.usd - a.usd || b.tokens - a.tokens),
		recent: recent.slice(0, 20).map((r) => ({ ...r, usd: round(r.usd) })),
	};
}

const round = (n) => Math.round(n * 10000) / 10000;
