# agent-token-guard UI

Polished React 19 + Vite + Tailwind CSS + Radix/shadcn/ui live dashboard for `agent-token-guard`.

## Features
- **Harness Coverage Overview**: Displays detected / configured / partial / not-enforced statuses for Traycer, OpenCode V2, Claude Code, Codex, and Firewall Proxy with concrete capabilities and limitations.
- **Grouped Guard Switches**: Hot-reloadable switches with optimistic toggling and error rollback across auxiliary calls, agent-to-agent messaging, and tool interception.
- **Numeric Limits & Thresholds**: Safe integer input controls (with boundaries) for `maxOutputTokens`, `maxA2aChars`, `maxA2aLines`, `maxSubagentTurns`, and model selection (`haiku`, `sonnet`, `opus`).
- **Activity & Audit Log**: Live filterable stream of intercepted events from `token-guard-events.jsonl` with status badges (Permitted / Blocked / Info).
- **Full Trace Audit Modal**: Visual inspection of historical traces and static override verification checks without blocking the main view.
- **Neutral Light / Dark Mode**: Built using shadcn/ui zinc neutral theme with automatic OS preference detection and toggle.

## Development

```bash
# In agent-token-guard/ui
npm install
npm run dev
```

The Vite dev server runs at `http://localhost:5173` and proxies `/api/*` to `http://127.0.0.1:4319` with origin header rewriting.

## Production Build

```bash
npm run build
```

The output bundle is generated in `ui/dist/`. When running `agent-token-guard serve` from the root package, the built static assets in `ui/dist` are served automatically at `http://127.0.0.1:4319`.
