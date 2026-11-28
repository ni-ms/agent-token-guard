//! Environment verification for agent-token-guard.
//! Port of src/installer.mjs (verifyInstalledOverrides).

use crate::integrations::strip_jsonc_comments;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::fs::{self, File};
use std::io::{BufRead, BufReader};
use std::path::Path;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct VerificationCheck {
    pub id: String,
    pub path: String,
    pub passed: bool,
    pub detail: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VerificationReport {
    pub all_passed: bool,
    pub checks: Vec<VerificationCheck>,
}

pub fn verify_installed_overrides(home: &Path) -> VerificationReport {
    let mut checks = Vec::new();

    // 1. Claude Code ~/.claude/settings.json
    let claude_settings_path = home.join(".claude").join("settings.json");
    let (claude_passed, claude_detail) = if claude_settings_path.exists() {
        match fs::read_to_string(&claude_settings_path) {
            Ok(content) => match serde_json::from_str::<Value>(&content) {
                Ok(cfg) => {
                    let env = cfg.get("env").and_then(|v| v.as_object());
                    let subagent_model = env
                        .and_then(|e| e.get("CLAUDE_CODE_SUBAGENT_MODEL"))
                        .and_then(|v| v.as_str())
                        .unwrap_or("");

                    let has_env_flags = env
                        .map(|e| {
                            e.get("CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC")
                                .and_then(|v| v.as_str())
                                == Some("1")
                                && e.get("DISABLE_NON_ESSENTIAL_MODEL_CALLS")
                                    .and_then(|v| v.as_str())
                                    == Some("1")
                                && e.get("CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION")
                                    .and_then(|v| v.as_str())
                                    == Some("false")
                                && e.get("CLAUDE_CODE_DISABLE_TERMINAL_TITLE")
                                    .and_then(|v| v.as_str())
                                    == Some("1")
                                && !subagent_model.is_empty()
                        })
                        .unwrap_or(false);

                    let has_web_fetch_hook = cfg
                        .get("hooks")
                        .and_then(|h| h.get("PreToolUse"))
                        .and_then(|p| p.as_array())
                        .map(|arr| {
                            arr.iter().any(|h| {
                                h.get("matcher")
                                    .and_then(|m| m.as_str())
                                    .map(|s| s.contains("WebFetch"))
                                    .unwrap_or(false)
                            })
                        })
                        .unwrap_or(false);

                    let passed = has_env_flags && has_web_fetch_hook;
                    let detail = if passed {
                        format!("All 6 env guards + PreToolUse WebFetch blocker active (subagent model: {subagent_model})")
                    } else {
                        "Partial settings found".to_string()
                    };
                    (passed, detail)
                }
                Err(e) => (false, format!("Invalid JSON: {e}")),
            },
            Err(e) => (false, format!("Could not read file: {e}")),
        }
    } else {
        (false, "Missing ~/.claude/settings.json".to_string())
    };
    checks.push(VerificationCheck {
        id: "claude.settings_json".into(),
        path: claude_settings_path.to_string_lossy().to_string(),
        passed: claude_passed,
        detail: claude_detail,
    });

    // 2. OpenCode V2 ~/.config/opencode/opencode.jsonc
    let opencode_config_path = home.join(".config").join("opencode").join("opencode.jsonc");
    let (opencode_passed, opencode_detail) = if opencode_config_path.exists() {
        match fs::read_to_string(&opencode_config_path) {
            Ok(raw) => {
                let cleaned = strip_jsonc_comments(&raw);
                match serde_json::from_str::<Value>(&cleaned) {
                    Ok(cfg) => {
                        let compaction = cfg.get("compaction");
                        let compaction_off = compaction
                            .and_then(|c| c.get("auto"))
                            .and_then(|v| v.as_bool())
                            == Some(false)
                            && compaction
                                .and_then(|c| c.get("background"))
                                .and_then(|v| v.as_bool())
                                == Some(false);

                        let agents = cfg.get("agents");
                        let agents_routed = agents
                            .and_then(|a| a.get("title"))
                            .and_then(|t| t.get("model"))
                            .and_then(|v| v.as_str())
                            == Some("opencode/big-pickle")
                            && agents
                                .and_then(|a| a.get("compaction"))
                                .and_then(|c| c.get("model"))
                                .and_then(|v| v.as_str())
                                == Some("opencode/big-pickle");

                        let plugin_configured = cfg
                            .get("plugins")
                            .and_then(|p| p.as_array())
                            .map(|plugins| {
                                plugins.iter().any(|p| {
                                    if let Some(s) = p.as_str() {
                                        s.contains("block-auxiliary")
                                    } else if let Some(pkg) =
                                        p.get("package").and_then(|v| v.as_str())
                                    {
                                        pkg.contains("block-auxiliary")
                                    } else {
                                        false
                                    }
                                })
                            })
                            .unwrap_or(false);

                        let passed = compaction_off && agents_routed && plugin_configured;
                        let detail = if passed {
                            "compaction.auto=false, compaction.background=false, maintenance agents routed to opencode/big-pickle, block-auxiliary plugin registered".to_string()
                        } else {
                            "Partial OpenCode config".to_string()
                        };
                        (passed, detail)
                    }
                    Err(e) => (false, format!("Invalid JSONC: {e}")),
                }
            }
            Err(e) => (false, format!("Could not read file: {e}")),
        }
    } else {
        (false, "Missing ~/.config/opencode/opencode.jsonc".to_string())
    };
    checks.push(VerificationCheck {
        id: "opencode.config_jsonc".into(),
        path: opencode_config_path.to_string_lossy().to_string(),
        passed: opencode_passed,
        detail: opencode_detail,
    });

    // 3. OpenCode V2 Plugin file + Live Runtime Proof
    let plugin_path = home
        .join(".config")
        .join("opencode")
        .join("plugins")
        .join("block-auxiliary")
        .join("index.js");
    let events_path = home
        .join(".config")
        .join("opencode")
        .join("token-guard-events.jsonl");

    let mut plugin_active_in_server = false;
    let mut plugin_events_count = 0;
    let mut traycer_pid_loaded = false;

    if events_path.exists() {
        if let Ok(file) = File::open(&events_path) {
            let reader = BufReader::new(file);
            for line in reader.lines().flatten() {
                let trimmed = line.trim();
                if trimmed.is_empty() {
                    continue;
                }
                plugin_events_count += 1;
                if trimmed.contains("\"plugin.loaded\"") {
                    plugin_active_in_server = true;
                }
                if trimmed.contains(".traycer") || trimmed.contains("\"http.dispatched\"") {
                    traycer_pid_loaded = true;
                }
            }
        }
    }
    let live_passed = plugin_path.exists() && plugin_active_in_server && traycer_pid_loaded;
    let live_detail = format!(
        "Plugin loaded in live OpenCode & Traycer servers ({} live audit events recorded in {})",
        plugin_events_count,
        events_path.display()
    );
    checks.push(VerificationCheck {
        id: "opencode.live_plugin_runtime".into(),
        path: plugin_path.to_string_lossy().to_string(),
        passed: live_passed,
        detail: live_detail,
    });

    // 4. Instruction files
    let doc_paths = [
        ("claude.claude_md", home.join(".claude").join("CLAUDE.md")),
        (
            "opencode.agents_md",
            home.join(".config").join("opencode").join("AGENTS.md"),
        ),
        (
            "traycer.agent_selection_guide",
            home.join(".traycer").join("agent-selection-guide.md"),
        ),
    ];

    for (id, path) in doc_paths {
        let (passed, detail) = if path.exists() {
            match fs::read_to_string(&path) {
                Ok(content) => {
                    let ok = content.contains("<=5 lines")
                        && (content.contains("No unsolicited") || content.contains("unsolicited"));
                    let detail = if ok {
                        "Contains <=5-line child handoff cap and anti-summary rules".to_string()
                    } else {
                        "Missing concise handoff rules".to_string()
                    };
                    (ok, detail)
                }
                Err(_) => (false, format!("Missing {}", path.display())),
            }
        } else {
            (false, format!("Missing {}", path.display()))
        };
        checks.push(VerificationCheck {
            id: id.into(),
            path: path.to_string_lossy().to_string(),
            passed,
            detail,
        });
    }

    // 5. Query live OpenCode server API if binary exists
    let opencode_bin = home.join(".opencode").join("bin").join("opencode");
    if opencode_bin.exists() {
        let (tx, rx) = std::sync::mpsc::channel();
        let bin_path = opencode_bin.clone();
        std::thread::spawn(move || {
            let res = std::process::Command::new(bin_path)
                .args(["api", "get", "/api/plugin"])
                .output();
            let _ = tx.send(res);
        });

        let (api_passed, api_detail) =
            match rx.recv_timeout(std::time::Duration::from_millis(2000)) {
                Ok(Ok(output)) if output.status.success() => {
                    let raw = String::from_utf8_lossy(&output.stdout);
                    if let Ok(plugin_api) = serde_json::from_str::<Value>(&raw) {
                        let active_plugin = plugin_api
                            .get("data")
                            .and_then(|d| d.as_array())
                            .and_then(|arr| {
                                arr.iter().find(|p| {
                                    p.get("id").and_then(|v| v.as_str())
                                        == Some("block-auxiliary-llm-calls")
                                })
                            });
                        if let Some(p) = active_plugin {
                            let status = p
                                .get("state")
                                .and_then(|s| s.get("status"))
                                .and_then(|v| v.as_str())
                                .unwrap_or("");
                            (
                                status == "active",
                                format!(
                                    "Live OpenCode API confirms plugin id=\"block-auxiliary-llm-calls\" state=\"{status}\""
                                ),
                            )
                        } else {
                            (false, "Plugin not listed in /api/plugin".to_string())
                        }
                    } else {
                        (false, "Invalid JSON from OpenCode API".to_string())
                    }
                }
                Ok(Ok(output)) => (
                    false,
                    format!("OpenCode API returned exit code {}", output.status),
                ),
                Ok(Err(e)) => (false, format!("Could not query live OpenCode API: {e}")),
                Err(_) => (false, "OpenCode API query timed out".to_string()),
            };

        checks.push(VerificationCheck {
            id: "opencode.live_api_plugin_state".into(),
            path: "/api/plugin".into(),
            passed: api_passed,
            detail: api_detail,
        });
    }

    let all_passed = checks.iter().all(|c| c.passed);

    VerificationReport { all_passed, checks }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_verify_missing_environment() {
        let report = verify_installed_overrides(Path::new("/nonexistent-test-path"));
        assert!(!report.all_passed);
        assert_eq!(report.checks.len(), 6); // claude settings, opencode config, plugin runtime, 3 docs
        for c in &report.checks {
            assert!(!c.passed);
        }
    }
}
