//! Integration status and event log reader for agent-token-guard.
//! Port of src/integrations.mjs.

use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use std::fs::{self, File};
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Integration {
    pub id: String,
    pub name: String,
    pub status: String,
    pub detail: String,
    pub evidence: Vec<String>,
    pub capabilities: Vec<String>,
    pub limitations: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IntegrationsResponse {
    pub flags_path: String,
    pub dashboard_url: String,
    pub integrations: Vec<Integration>,
}

pub fn read_json(path: &Path) -> Option<Value> {
    let s = fs::read_to_string(path).ok()?;
    serde_json::from_str(&s).ok()
}

pub fn strip_jsonc_comments(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    for line in raw.lines() {
        let trimmed = line.trim_start();
        if trimmed.starts_with("//") {
            continue;
        }
        out.push_str(line);
        out.push('\n');
    }
    out
}

pub fn read_guard_events(home: &Path, limit: Option<usize>) -> Vec<Value> {
    let mut events = Vec::new();
    let sources = [
        ("opencode", home.join(".config/opencode/token-guard-events.jsonl")),
        ("claude", home.join(".claude/token-guard-events.jsonl")),
    ];

    let safe_keys = [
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
    ];

    for (source, path) in sources {
        let Ok(mut file) = File::open(&path) else {
            continue;
        };
        let Ok(metadata) = file.metadata() else {
            continue;
        };
        let size = metadata.len();
        let start = size.saturating_sub(262144);
        if file.seek(SeekFrom::Start(start)).is_err() {
            continue;
        }
        let mut buf = Vec::new();
        if file.read_to_end(&mut buf).is_err() {
            continue;
        }
        let s = String::from_utf8_lossy(&buf);
        let mut lines: Vec<&str> = s.split('\n').collect();
        if start > 0 && !lines.is_empty() {
            lines.remove(0); // discard partial line
        }

        for line in lines {
            let trimmed = line.trim();
            if trimmed.is_empty() {
                continue;
            }
            if let Ok(Value::Object(obj)) = serde_json::from_str::<Value>(trimmed) {
                let mut safe = Map::new();
                safe.insert("source".into(), Value::String(source.into()));
                for &k in &safe_keys {
                    if let Some(val) = obj.get(k) {
                        if let Some(s) = val.as_str() {
                            let truncated = if s.len() > 2000 {
                                &s[..2000]
                            } else {
                                s
                            };
                            safe.insert(k.into(), Value::String(truncated.into()));
                        } else if let Some(n) = val.as_f64() {
                            if n.is_finite() {
                                if let Some(i) = val.as_i64() {
                                    safe.insert(k.into(), Value::Number(i.into()));
                                } else {
                                    if let Some(num) = serde_json::Number::from_f64(n) {
                                        safe.insert(k.into(), Value::Number(num));
                                    }
                                }
                            }
                        }
                    }
                }
                events.push(Value::Object(safe));
            }
        }
    }

    events.sort_by(|a, b| {
        let ts_a = a.get("timestamp").and_then(|v| v.as_str()).unwrap_or("");
        let ts_b = b.get("timestamp").and_then(|v| v.as_str()).unwrap_or("");
        ts_b.cmp(ts_a)
    });

    let lim = limit.unwrap_or(100).clamp(1, 500);
    if events.len() > lim {
        events.truncate(lim);
    }
    events
}

fn tokenize_command(cmd: &str) -> Vec<String> {
    let re = Regex::new(r#""([^"]*)"|'([^']*)'|(\S+)"#).unwrap();
    let mut tokens = Vec::new();
    for cap in re.captures_iter(cmd) {
        if let Some(m) = cap.get(1) {
            tokens.push(m.as_str().to_string());
        } else if let Some(m) = cap.get(2) {
            tokens.push(m.as_str().to_string());
        } else if let Some(m) = cap.get(3) {
            tokens.push(m.as_str().to_string());
        }
    }
    tokens
}

pub fn get_integration_status(home: &Path, flags_path: &Path) -> IntegrationsResponse {
    let opencode_path = home.join(".config/opencode/plugins/block-auxiliary/index.js");
    let settings_path = home.join(".claude/settings.json");
    let claude_settings = read_json(&settings_path);

    let claude_mcp = read_json(&home.join(".claude.json"))
        .and_then(|v| v.get("mcpServers").cloned())
        .and_then(|v| v.get("agent_token_guard").cloned())
        .is_some();

    let opencode_mcp = read_json(&home.join(".config/opencode/opencode.json"))
        .and_then(|v| v.get("mcp").cloned())
        .and_then(|v| v.get("agent_token_guard").cloned())
        .is_some();

    let codex_mcp = fs::read_to_string(home.join(".codex/config.toml"))
        .map(|content| {
            let re = Regex::new(r#"(?m)^\[mcp_servers\.agent_token_guard\]\s*$"#).unwrap();
            re.is_match(&content)
        })
        .unwrap_or(false);

    let expected_hook = home.join(".claude/hooks/pre-tool-use.mjs");
    let expected_hook_str = expected_hook.to_string_lossy().to_string();

    let groups: Vec<Value> = claude_settings
        .as_ref()
        .and_then(|v| v.get("hooks"))
        .and_then(|v| v.get("PreToolUse"))
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();

    let matching_groups: Vec<&Value> = groups
        .iter()
        .filter(|group| {
            let Some(hooks) = group.get("hooks").and_then(|v| v.as_array()) else {
                return false;
            };
            hooks.iter().any(|h| {
                let is_cmd = h.get("type").and_then(|v| v.as_str()) == Some("command");
                let cmd_str = h.get("command").and_then(|v| v.as_str()).unwrap_or("");
                if !is_cmd || cmd_str.is_empty() {
                    return false;
                }
                let tokens = tokenize_command(cmd_str);
                if tokens.len() != 2 {
                    return false;
                }
                let bin_name = Path::new(&tokens[0])
                    .file_name()
                    .and_then(|s| s.to_str())
                    .unwrap_or("");
                let is_node = bin_name == "node" || bin_name == "node.exe";
                is_node && tokens[1] == expected_hook_str
            })
        })
        .collect();

    let required_tools = [
        "WebFetch",
        "Agent",
        "Task",
        "traycer_send_message",
        "mcp__traycer_a2a__traycer_send_message",
        "traycer_get_transcript",
        "mcp__traycer_a2a__traycer_get_transcript",
    ];

    let missing_tools: Vec<&str> = required_tools
        .iter()
        .copied()
        .filter(|tool| {
            !matching_groups.iter().any(|group| {
                let Some(matcher_val) = group.get("matcher") else {
                    return true;
                };
                let Some(matcher_str) = matcher_val.as_str() else {
                    return false;
                };
                if matcher_str.len() > 2000 {
                    return false;
                }
                let pattern = format!("^(?:{matcher_str})$");
                Regex::new(&pattern)
                    .map(|re| re.is_match(tool))
                    .unwrap_or(false)
            })
        })
        .collect();

    let hook_configured = !matching_groups.is_empty();
    let hook_exists = expected_hook.exists();
    let hook_complete = hook_configured && hook_exists && missing_tools.is_empty();

    let events = read_guard_events(home, Some(500));
    let get_evidence = |src: &str| -> Vec<String> {
        events
            .iter()
            .filter(|e| e.get("source").and_then(|v| v.as_str()) == Some(src))
            .take(3)
            .map(|e| {
                let ts = e.get("timestamp").and_then(|v| v.as_str()).unwrap_or("Undated");
                let ev = e.get("event").and_then(|v| v.as_str()).unwrap_or("");
                format!("{ts}: {ev}")
            })
            .collect()
    };

    let opencode_registered = fs::read_to_string(home.join(".config/opencode/opencode.jsonc"))
        .ok()
        .and_then(|content| {
            let cleaned = strip_jsonc_comments(&content);
            serde_json::from_str::<Value>(&cleaned).ok()
        })
        .and_then(|val| val.get("plugins").and_then(|p| p.as_array()).cloned())
        .map(|plugins| {
            plugins.iter().any(|p| {
                if let Some(s) = p.as_str() {
                    s.contains("block-auxiliary")
                } else if let Some(pkg) = p.get("package").and_then(|v| v.as_str()) {
                    pkg.contains("block-auxiliary")
                } else {
                    false
                }
            })
        })
        .unwrap_or(false);

    let opencode_exists = opencode_path.exists() && opencode_registered;
    let traycer_exists = home.join(".traycer/host/pid.json").exists();

    let mut opencode_ev = Vec::new();
    if opencode_mcp {
        opencode_ev.push(
            "MCP controls registered in provider configuration; loading is session-dependent."
                .into(),
        );
    }
    opencode_ev.extend(get_evidence("opencode"));

    let mut claude_ev = Vec::new();
    if claude_mcp {
        claude_ev.push(
            "MCP controls registered in provider configuration; loading is session-dependent."
                .into(),
        );
    }
    claude_ev.extend(get_evidence("claude"));

    let mut codex_ev = Vec::new();
    if codex_mcp {
        codex_ev.push(
            "MCP provider configuration detected; this does not establish interception.".into(),
        );
    }

    let claude_detail = if hook_complete {
        "PreToolUse command and required tool matchers configured; hook file exists.".into()
    } else if hook_configured && hook_exists {
        format!(
            "Hook configured with incomplete tool coverage. Missing: {}",
            missing_tools.join(", ")
        )
    } else {
        "Expected Token Guard PreToolUse command missing or not configured.".into()
    };

    let claude_status = if hook_complete {
        "configured"
    } else if hook_configured && hook_exists {
        "partial"
    } else {
        "not_installed"
    };

    let integrations = vec![
        Integration {
            id: "traycer".into(),
            name: "Traycer".into(),
            status: if traycer_exists {
                "detected".into()
            } else {
                "not_detected".into()
            },
            detail: if traycer_exists {
                "Local Traycer host metadata detected. Dashboard and MCP bridge provide controls.".into()
            } else {
                "No local Traycer host metadata found.".into()
            },
            evidence: if traycer_exists {
                vec!["Local host metadata file exists; liveness not verified.".into()]
            } else {
                vec![]
            },
            capabilities: vec![
                "Dashboard in browser tile".into(),
                "Standard MCP control bridge".into(),
                "Shared hot-reloaded flags".into(),
            ],
            limitations: vec![
                "No native Traycer settings panel or universal slash-command integration.".into(),
                "Enforcement depends on the harness adapter.".into(),
            ],
        },
        Integration {
            id: "opencode".into(),
            name: "OpenCode V2".into(),
            status: if opencode_exists {
                "configured".into()
            } else {
                "not_installed".into()
            },
            detail: if opencode_exists {
                "Plugin file installed. Recent audit entries below are historical evidence.".into()
            } else {
                "Plugin file or configuration registration missing.".into()
            },
            evidence: opencode_ev,
            capabilities: vec![
                "Title interception".into(),
                "Tool guards".into(),
                "Context and output controls".into(),
            ],
            limitations: vec![
                "File presence does not prove this chat loaded the plugin.".into(),
                "Saved flags override startup defaults in the current Token Guard adapter.".into(),
            ],
        },
        Integration {
            id: "claude".into(),
            name: "Claude Code".into(),
            status: claude_status.into(),
            detail: claude_detail,
            evidence: claude_ev,
            capabilities: vec![
                "Tool blocking".into(),
                "Subagent input rewriting".into(),
                "A2A message spilling".into(),
            ],
            limitations: vec![
                "An active Claude session must load the settings.".into(),
                "Output ceilings and title interception are not provided by this hook.".into(),
            ],
        },
        Integration {
            id: "codex".into(),
            name: "Codex".into(),
            status: "not_enforced".into(),
            detail: if codex_mcp {
                "MCP controls registered locally. Direct request interception is not installed.".into()
            } else {
                "Trace analysis and MCP controls are available; request interception is not installed.".into()
            },
            evidence: codex_ev,
            capabilities: vec![
                "Local trace analysis".into(),
                if codex_mcp {
                    "MCP controls registered".into()
                } else {
                    "MCP controls after registration".into()
                },
            ],
            limitations: vec![
                "OpenCode plugins and Claude hooks do not enforce policy in Codex.".into(),
                "A proxy requires explicit provider routing; it is not automatically active.".into(),
            ],
        },
        Integration {
            id: "proxy".into(),
            name: "HTTP firewall".into(),
            status: "not_verified".into(),
            detail: "Optional proxy adapter. No provider routing or process liveness verified.".into(),
            evidence: vec![],
            capabilities: vec!["Request payload controls when routed through the proxy".into()],
            limitations: vec!["Starting a proxy does not route provider traffic through it.".into()],
        },
    ];

    IntegrationsResponse {
        flags_path: flags_path.to_string_lossy().to_string(),
        dashboard_url: "http://127.0.0.1:4319".into(),
        integrations,
    }
}
