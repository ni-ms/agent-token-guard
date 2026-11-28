// Local Web Dashboard Server for agent-token-guard
// Exposes:
//   GET  /api/flags   -> Read live feature flags (~/.config/opencode/token-guard-flags.json)
//   POST /api/flags   -> Toggle feature flags on the fly (0 restart required)
//   GET  /api/report  -> Full trace audit + verification checks + live flags
//   GET  /            -> Interactive Feature Flag & Trace Audit Web UI

import http from "node:http";
import { runFullTraceAudit } from "./analyzer.mjs";
import { FLAG_DESCRIPTIONS, loadFlags, saveFlags } from "./flags.mjs";
import { verifyInstalledOverrides } from "./installer.mjs";

const CORS_HEADERS = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, POST, OPTIONS",
  "access-control-allow-headers": "content-type",
};

export function createDashboardServer({ flagsPath } = {}) {
  const server = http.createServer((req, res) => {
    if (req.method === "OPTIONS") {
      res.writeHead(204, CORS_HEADERS);
      res.end();
      return;
    }

    if (req.method === "GET" && req.url === "/api/flags") {
      const flags = loadFlags(flagsPath);
      res.writeHead(200, {
        ...CORS_HEADERS,
        "content-type": "application/json",
      });
      res.end(JSON.stringify({ flags, descriptions: FLAG_DESCRIPTIONS }, null, 2));
      return;
    }

    if (req.method === "POST" && req.url === "/api/flags") {
      const chunks = [];
      req.on("data", (c) => chunks.push(c));
      req.on("end", () => {
        try {
          const body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
          const updated = saveFlags(body, flagsPath);
          res.writeHead(200, {
            ...CORS_HEADERS,
            "content-type": "application/json",
          });
          res.end(JSON.stringify({ ok: true, flags: updated }, null, 2));
        } catch (err) {
          res.writeHead(400, {
            ...CORS_HEADERS,
            "content-type": "application/json",
          });
          res.end(JSON.stringify({ ok: false, error: err.message }));
        }
      });
      return;
    }

    if (req.url === "/api/report") {
      const audit = runFullTraceAudit();
      const verification = verifyInstalledOverrides();
      const flags = loadFlags(flagsPath);
      res.writeHead(200, {
        ...CORS_HEADERS,
        "content-type": "application/json",
      });
      res.end(JSON.stringify({ flags, verification, audit }, null, 2));
      return;
    }

    if (req.url === "/" || req.url === "/index.html") {
      const audit = runFullTraceAudit();
      const verification = verifyInstalledOverrides();
      const flags = loadFlags(flagsPath);
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end(renderDashboardHtml({ flags, verification, audit }));
      return;
    }

    res.writeHead(404, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: "not_found" }));
  });

  return server;
}

function renderDashboardHtml({ flags, verification, audit }) {
  const boolKeys = Object.keys(FLAG_DESCRIPTIONS);
  const togglesHtml = boolKeys
    .map(
      (k) => `
      <div class="flag-row">
        <div>
          <strong><code>${k}</code></strong>
          <div class="desc">${FLAG_DESCRIPTIONS[k]}</div>
        </div>
        <label class="switch">
          <input type="checkbox" data-flag="${k}" ${flags[k] ? "checked" : ""} />
          <span>${flags[k] ? "ENABLED" : "DISABLED"}</span>
        </label>
      </div>`
    )
    .join("");

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <title>agent-token-guard Live Control Panel</title>
  <style>
    body { margin: 0; padding: 20px; font-family: -apple-system, BlinkMacSystemFont, sans-serif; background: #111318; color: #f0f2f5; }
    h1, h2 { margin: 0 0 10px 0; }
    .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(200px, 1fr)); gap: 12px; margin-bottom: 20px; }
    .card { background: #181b22; border: 1px solid #2a2f3a; border-radius: 8px; padding: 12px; }
    .flag-list { display: flex; flex-direction: column; gap: 8px; margin-bottom: 20px; }
    .flag-row { display: flex; align-items: center; justify-content: space-between; gap: 12px; background: #181b22; border: 1px solid #2a2f3a; border-radius: 8px; padding: 10px 14px; }
    .desc { font-size: 12px; color: #b0b7c3; margin-top: 2px; }
    pre { background: #20242d; padding: 12px; border-radius: 6px; overflow-x: auto; font-size: 12px; }
    code { font-family: ui-monospace, SFMono-Regular, monospace; }
  </style>
</head>
<body>
  <h1>agent-token-guard Live Control Panel</h1>
  <div class="grid">
    <div class="card"><strong>Guards Verified:</strong> ${verification.checks.filter((c) => c.passed).length}/${verification.checks.length}</div>
    <div class="card"><strong>Claude Code API Calls:</strong> ${audit.claudeCode.totalApiRequests}</div>
    <div class="card"><strong>OpenCode Sessions:</strong> ${audit.openCode.sessions.length}</div>
    <div class="card"><strong>Live Intercept Events:</strong> ${audit.liveGuardEvents.length}</div>
  </div>
  <h2>On-the-Fly Feature Flags (Hot-Reloaded in <code>~/.config/opencode/token-guard-flags.json</code>)</h2>
  <div class="flag-list">${togglesHtml}</div>
  <h2>Live State</h2>
  <pre id="state-box">${JSON.stringify(flags, null, 2)}</pre>
  <script>
    document.querySelectorAll('input[data-flag]').forEach((cb) => {
      cb.addEventListener('change', async () => {
        const key = cb.getAttribute('data-flag');
        const val = cb.checked;
        cb.nextElementSibling.textContent = val ? 'ENABLED' : 'DISABLED';
        const res = await fetch('/api/flags', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ [key]: val })
        });
        const data = await res.json();
        document.getElementById('state-box').textContent = JSON.stringify(data.flags, null, 2);
      });
    });
  </script>
</body>
</html>`;
}
