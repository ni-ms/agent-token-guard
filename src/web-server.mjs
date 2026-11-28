// Local Web Dashboard Server for agent-token-guard
// Exposes:
//   GET  /api/flags   -> Read live feature flags (~/.config/opencode/token-guard-flags.json)
//   POST /api/flags   -> Toggle feature flags on the fly (0 restart required)
//   GET  /api/savings -> Estimated tokens/USD saved (?range=7d|30d|90d|all)
//   GET  /api/report  -> Full trace audit + verification checks + live flags
//   GET  /            -> Interactive Feature Flag & Trace Audit Web UI

import { existsSync, readFileSync } from "node:fs";
import http from "node:http";
import { extname, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { runFullTraceAudit } from "./analyzer.mjs";
import {
	FLAG_DESCRIPTIONS,
	loadFlags,
	readFlagState,
	saveFlags,
} from "./flags.mjs";
import { verifyInstalledOverrides } from "./installer.mjs";
import { getIntegrationStatus, readGuardEvents } from "./integrations.mjs";
import { summarizeSavings } from "./savings.mjs";

const UI_ROOT = fileURLToPath(new URL("../ui/dist/", import.meta.url));

export function createDashboardServer({
	flagsPath,
	home,
	uiRoot = UI_ROOT,
} = {}) {
	return http.createServer(async (req, res) => {
		const json = (status, data) => {
			res.writeHead(status, {
				"content-type": "application/json",
				"cache-control": "no-store",
			});
			res.end(JSON.stringify(data));
		};
		// Host and Origin checks prevent foreign web pages from changing local guards.
		const host = req.headers.host || "";
		if (!/^(127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/.test(host)) {
			json(403, { ok: false, error: "Localhost Host header required" });
			return;
		}
		if (req.headers.origin && req.headers.origin !== `http://${host}`) {
			json(403, { ok: false, error: "Cross-origin requests are not allowed" });
			return;
		}
		let pathname;
		try {
			pathname = decodeURIComponent(
				new URL(req.url, `http://${host}`).pathname,
			);
		} catch {
			json(400, { error: "Invalid URL" });
			return;
		}
		try {
			if (pathname === "/api/flags" && req.method === "GET") {
				json(200, {
					...readFlagState(flagsPath),
					descriptions: FLAG_DESCRIPTIONS,
				});
				return;
			}
			if (pathname === "/api/flags" && req.method === "POST") {
				if (
					!String(req.headers["content-type"] || "").startsWith(
						"application/json",
					)
				) {
					json(415, { ok: false, error: "application/json required" });
					return;
				}
				const chunks = [];
				let bytes = 0;
				for await (const chunk of req) {
					bytes += chunk.length;
					if (bytes > 16384) {
						json(413, { ok: false, error: "Request body too large" });
						return;
					}
					chunks.push(chunk);
				}
				const body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
				json(200, { ok: true, flags: saveFlags(body, flagsPath) });
				return;
			}
			if (pathname === "/api/integrations" && req.method === "GET") {
				json(200, getIntegrationStatus({ home, flagsPath }));
				return;
			}
			if (pathname === "/api/events" && req.method === "GET") {
				json(200, { events: readGuardEvents({ home }) });
				return;
			}
			if (pathname === "/api/savings" && req.method === "GET") {
				const range =
					new URL(req.url, `http://${host}`).searchParams.get("range") || "30d";
				json(200, summarizeSavings({ home, range }));
				return;
			}
			if (pathname === "/api/report" && req.method === "GET") {
				json(200, {
					flags: loadFlags(flagsPath),
					verification: verifyInstalledOverrides(home),
					audit: runFullTraceAudit(),
				});
				return;
			}
			if (pathname.startsWith("/api/")) {
				json(405, { error: "Unsupported API method or route" });
				return;
			}
			if (req.method !== "GET" && req.method !== "HEAD") {
				json(405, { error: "Method not allowed" });
				return;
			}
			const root = resolve(uiRoot);
			const target = resolve(
				root,
				`.${pathname === "/" ? "/index.html" : pathname}`,
			);
			if (target !== root && !target.startsWith(`${root}${sep}`)) {
				json(403, { error: "Invalid path" });
				return;
			}
			if (existsSync(target)) {
				const types = {
					".html": "text/html; charset=utf-8",
					".js": "text/javascript",
					".css": "text/css",
					".svg": "image/svg+xml",
					".woff2": "font/woff2",
				};
				res.writeHead(200, {
					"content-type": types[extname(target)] || "application/octet-stream",
					"cache-control": "no-cache",
					"x-content-type-options": "nosniff",
				});
				res.end(req.method === "HEAD" ? undefined : readFileSync(target));
				return;
			}
			if (pathname === "/" || pathname === "/index.html") {
				res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
				res.end(
					"<!doctype html><html><head><title>Token Guard setup</title></head><body><h1>Build the dashboard</h1><p>Run <code>npm run build</code> from the agent-token-guard repository, then reload this page.</p></body></html>",
				);
				return;
			}
			json(404, { error: "not_found" });
		} catch (err) {
			json(
				err.code === "TOKEN_GUARD_BUSY"
					? 409
					: err instanceof SyntaxError || err instanceof TypeError
						? 400
						: 500,
				{ ok: false, error: err.message },
			);
		}
	});
}
