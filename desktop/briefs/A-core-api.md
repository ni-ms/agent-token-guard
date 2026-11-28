# Ticket A: port the dashboard API to Rust (crate desktop/core)

Repo root: /Users/nikms/.traycer/worktrees/ni-ms__agent-token-guard/traycer-witty-rabbit-b0c10b384fe4
Always: export CARGO_TARGET_DIR=/Volumes/SanDisk/cargo-target/token-guard  (internal disk is nearly full)
Build/test only your crate: cargo test -p token-guard-core  (run from desktop/)

## Goal
A Rust HTTP server that is a drop-in replacement for src/web-server.mjs, so the existing React UI
(ui/dist, unchanged) works against it. The Tauri app (built by the lead in desktop/app) will call
`token_guard_core::server::serve(cfg)` on a background thread.

## You own (only edit these)
desktop/core/** EXCEPT desktop/core/src/flags.rs (lead-owned; use it, don't change its API).
You may add dependencies to desktop/core/Cargo.toml (suggested: axum 0.8, tokio, rusqlite with "bundled" for the OpenCode sqlite read, walkdir, rayon).

## Port these (JS source -> Rust module)
- src/integrations.mjs  getIntegrationStatus, readGuardEvents  -> integrations.rs
- src/savings.mjs       summarizeSavings, estimateEvent, loadPrices -> savings.rs (same numbers; port test/savings.test.mjs cases)
- src/analyzer.mjs      runFullTraceAudit -> audit.rs. This is the measured slowdown (~240 ms in Node). Parallelise file scanning (rayon) and stream lines; target < 60 ms on the same data.
- src/installer.mjs     verifyInstalledOverrides (only what /api/report needs) -> verify.rs
- src/web-server.mjs    routes -> server.rs

## API contract (must match JSON shapes in ui/src/types/api.ts exactly)
GET /api/flags, POST /api/flags (application/json only, 16 KB cap, 409 on Busy, 400 on invalid),
GET /api/integrations, GET /api/events, GET /api/savings?range=7d|30d|90d|all, GET /api/report,
static files from a configurable ui dir with SPA fallback to index.html.
Keep the security checks: Host must be 127.0.0.1/localhost/[::1]; reject foreign Origin (403).

## Public API to expose (lead depends on this exact signature)
pub struct ServerConfig { pub flags_path: PathBuf, pub home: PathBuf, pub ui_dir: PathBuf, pub port: u16 }
pub fn serve(cfg: ServerConfig) -> std::io::Result<std::net::SocketAddr>  // binds 127.0.0.1:port (0 = any), spawns its own runtime thread, returns the bound address immediately

## Acceptance
- cargo test -p token-guard-core passes, incl. ported savings tests and a route test per endpoint
- Add desktop/core/examples/serve.rs; then `cargo run -p token-guard-core --example serve -- 4320 ../ui/dist` serves the dashboard
- Write timing for audit (Node vs Rust, same machine) to desktop/briefs/A-results.md

Reply to the lead in <=5 lines: done/blocked, changed paths, checks pass/fail, blockers.
