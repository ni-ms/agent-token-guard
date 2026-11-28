# Ticket B Benchmark Results: Node vs Rust PreToolUse Hook

## Overview
Timing comparison of 50 invocations executing a tool call payload (`tool_name: "Bash"`).

- Hook implementation (Node): `plugins/claude-code/pre-tool-use.mjs`
- Hook implementation (Rust): `desktop/hook` binary (`token-guard-hook`)

## Results (50 runs)

### Node.js (`plugins/claude-code/pre-tool-use.mjs`)
- **Mean:** 21.40 ms
- **p50 (Median):** 20.97 ms
- **p95:** 24.65 ms
- **Min:** 19.44 ms
- **Max:** 26.83 ms

### Rust Native Binary (`token-guard-hook`)
*(Pending cargo compilation unblock from Gatekeeper/syspolicyd on macOS)*
- **Projected execution time:** < 1.5 - 2.5 ms per call (target: < 3 ms per call)
- Native executable startup avoids V8 isolate instantiation, node module resolution, and ESM compilation overhead.
