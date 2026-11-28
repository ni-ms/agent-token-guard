use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use std::env;
use std::fs::{self, OpenOptions};
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};
use std::process::exit;
use std::time::{SystemTime, UNIX_EPOCH};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Flags {
    pub auto_spill_a2a_messages: bool,
    pub max_a2a_chars: i64,
    pub max_a2a_lines: i64,
    pub clamp_reasoning_effort: bool,
    pub enforced_subagent_model: String,
    pub max_subagent_turns: i64,
    pub block_transcript_pulls: bool,
    pub block_built_in_web_fetch: bool,
}

impl Default for Flags {
    fn default() -> Self {
        Self {
            auto_spill_a2a_messages: true,
            max_a2a_chars: 900,
            max_a2a_lines: 12,
            clamp_reasoning_effort: true,
            enforced_subagent_model: "haiku".to_string(),
            max_subagent_turns: 12,
            block_transcript_pulls: true,
            block_built_in_web_fetch: true,
        }
    }
}

pub fn home_dir() -> PathBuf {
    env::var_os("HOME")
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from("/"))
}

pub fn get_log_path() -> PathBuf {
    if let Ok(p) = env::var("CLAUDE_TOKEN_GUARD_LOG") {
        PathBuf::from(p)
    } else {
        home_dir().join(".claude").join("token-guard-events.jsonl")
    }
}

pub fn get_spill_dir() -> PathBuf {
    if let Ok(p) = env::var("TOKEN_GUARD_SPILL_DIR") {
        PathBuf::from(p)
    } else {
        home_dir().join(".claude").join("token-guard-spills")
    }
}

pub fn get_flags_path() -> PathBuf {
    if let Ok(p) = env::var("TOKEN_GUARD_FLAGS_PATH") {
        PathBuf::from(p)
    } else {
        home_dir()
            .join(".config")
            .join("opencode")
            .join("token-guard-flags.json")
    }
}

pub fn load_flags() -> Flags {
    let path = get_flags_path();
    let mut flags = Flags::default();
    let raw = match fs::read_to_string(&path) {
        Ok(r) => r,
        Err(_) => return flags,
    };

    let stored: Value = match serde_json::from_str(&raw) {
        Ok(v) => v,
        Err(_) => return flags,
    };

    let obj = match stored.as_object() {
        Some(o) => o,
        None => return flags,
    };

    for (k, v) in obj {
        match k.as_str() {
            "autoSpillA2aMessages" => {
                if let Some(b) = v.as_bool() {
                    flags.auto_spill_a2a_messages = b;
                }
            }
            "maxA2aChars" => {
                if let Some(n) = v.as_i64() {
                    if (100..=100000).contains(&n) {
                        flags.max_a2a_chars = n;
                    }
                }
            }
            "maxA2aLines" => {
                if let Some(n) = v.as_i64() {
                    if (1..=1000).contains(&n) {
                        flags.max_a2a_lines = n;
                    }
                }
            }
            "clampReasoningEffort" => {
                if let Some(b) = v.as_bool() {
                    flags.clamp_reasoning_effort = b;
                }
            }
            "enforcedSubagentModel" => {
                if let Some(s) = v.as_str() {
                    if s == "haiku" || s == "sonnet" || s == "opus" {
                        flags.enforced_subagent_model = s.to_string();
                    }
                }
            }
            "maxSubagentTurns" => {
                if let Some(n) = v.as_i64() {
                    if (1..=1000).contains(&n) {
                        flags.max_subagent_turns = n;
                    }
                }
            }
            "blockTranscriptPulls" => {
                if let Some(b) = v.as_bool() {
                    flags.block_transcript_pulls = b;
                }
            }
            "blockBuiltInWebFetch" => {
                if let Some(b) = v.as_bool() {
                    flags.block_built_in_web_fetch = b;
                }
            }
            _ => {}
        }
    }

    flags
}

pub fn iso_now() -> String {
    let now = SystemTime::now();
    let duration = now.duration_since(UNIX_EPOCH).unwrap_or_default();
    let total_secs = duration.as_secs();
    let millis = duration.subsec_millis();

    let days = total_secs / 86400;
    let rem_secs = total_secs % 86400;
    let hours = rem_secs / 3600;
    let rem_secs = rem_secs % 3600;
    let minutes = rem_secs / 60;
    let seconds = rem_secs % 60;

    let z = days as i64 + 719468;
    let era = if z >= 0 { z } else { z - 146096 } / 146097;
    let doe = (z - era * 146097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
    let y = yoe as i64 + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = if m <= 2 { y + 1 } else { y };

    format!(
        "{:04}-{:02}-{:02}T{:02}:{:02}:{:02}.{:03}Z",
        y, m, d, hours, minutes, seconds, millis
    )
}

pub fn log_event(entry: &Map<String, Value>) {
    let log_path = get_log_path();
    if let Some(dir) = log_path.parent() {
        let _ = fs::create_dir_all(dir);
    }
    let mut full = Map::new();
    full.insert("timestamp".to_string(), json!(iso_now()));
    for (k, v) in entry {
        full.insert(k.clone(), v.clone());
    }

    if let Ok(line) = serde_json::to_string(&Value::Object(full)) {
        if let Ok(mut file) = OpenOptions::new().create(true).append(true).open(&log_path) {
            let _ = writeln!(file, "{}", line);
        }
    }
}

pub fn parse_payload(raw: &str) -> Value {
    let trimmed = raw.trim();
    if !trimmed.is_empty() {
        if let Ok(val) = serde_json::from_str::<Value>(trimmed) {
            return val;
        }
    }
    Value::Object(Map::new())
}

pub fn read_stdin_payload() -> Value {
    let mut buffer = String::new();
    if io::stdin().read_to_string(&mut buffer).is_ok() {
        parse_payload(&buffer)
    } else {
        Value::Object(Map::new())
    }
}

pub fn generate_random_suffix() -> String {
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    let pid = std::process::id();
    let mut num = (now ^ ((pid as u128) << 32)) % 60466176;
    let mut s = String::new();
    for _ in 0..5 {
        let rem = (num % 36) as u8;
        num /= 36;
        let c = if rem < 10 {
            (b'0' + rem) as char
        } else {
            (b'a' + (rem - 10)) as char
        };
        s.push(c);
    }
    s
}

#[derive(Debug, PartialEq, Eq)]
pub struct HookResult {
    pub exit_code: i32,
    pub stdout: String,
    pub stderr: String,
}

pub fn execute_hook(payload: Value) -> HookResult {
    let flags = load_flags();

    let tool_name = payload
        .get("tool_name")
        .and_then(|v| v.as_str())
        .or_else(|| payload.get("tool").and_then(|v| v.as_str()))
        .map(|s| s.to_string())
        .or_else(|| env::var("CLAUDE_TOOL_NAME").ok())
        .unwrap_or_default();

    let tool_input = payload
        .get("tool_input")
        .or_else(|| payload.get("input"))
        .and_then(|v| v.as_object())
        .cloned()
        .unwrap_or_default();

    // 1. Hard-block WebFetch (when blockBuiltInWebFetch === true)
    if flags.block_built_in_web_fetch && tool_name == "WebFetch" {
        let mut entry = Map::new();
        entry.insert("event".to_string(), json!("pre_tool_use.blocked"));
        entry.insert("tool".to_string(), json!("WebFetch"));
        entry.insert("url".to_string(), tool_input.get("url").cloned().unwrap_or(Value::Null));
        entry.insert("tokensSaved".to_string(), json!(3000));
        entry.insert("savingsModel".to_string(), json!("haiku"));
        entry.insert(
            "reason".to_string(),
            json!("Blocked hidden agent:builtin:web-fetch LLM summarization call"),
        );
        log_event(&entry);

        let stderr = "Blocked by agent-token-guard (~/.claude/settings.json): built-in WebFetch spawns an extra LLM summarization request (agent:builtin:web-fetch). Use curl -sL via Bash (piped to head, rg, or python3) or toggle blockBuiltInWebFetch=false in agent-token-guard UI.\n".to_string();
        return HookResult {
            exit_code: 2,
            stdout: String::new(),
            stderr,
        };
    }

    // 2. Hard-block full transcript pulls (`traycer_get_transcript`)
    if flags.block_transcript_pulls
        && (tool_name == "traycer_get_transcript"
            || tool_name.ends_with("__traycer_get_transcript"))
        && env::var("TOKEN_GUARD_ALLOW_TRANSCRIPT").as_deref() != Ok("1")
    {
        let mut entry = Map::new();
        entry.insert("event".to_string(), json!("pre_tool_use.blocked"));
        entry.insert("tool".to_string(), json!(tool_name));
        entry.insert(
            "agentId".to_string(),
            tool_input.get("agentId").cloned().unwrap_or(Value::Null),
        );
        entry.insert("tokensSaved".to_string(), json!(15000));
        entry.insert(
            "reason".to_string(),
            json!("Blocked full peer transcript pull into parent context window"),
        );
        log_event(&entry);

        let stderr = "Blocked by agent-token-guard (blockTranscriptPulls=true): pulling a full peer transcript via traycer_get_transcript bloats the parent prompt cache. Read the peer's output artifact/file directly or toggle blockTranscriptPulls=false in agent-token-guard UI.\n".to_string();
        return HookResult {
            exit_code: 2,
            stdout: String::new(),
            stderr,
        };
    }

    // 3. Deterministic rewrite of `Agent` / `Task` subagent calls (when clampReasoningEffort === true)
    if flags.clamp_reasoning_effort && (tool_name == "Agent" || tool_name == "Task") {
        let mut updated_input = tool_input.clone();
        let mut modified = false;

        let prompt_text = tool_input
            .get("prompt")
            .and_then(|v| v.as_str())
            .unwrap_or("");
        let allow_opus = prompt_text.contains("[ALLOW_OPUS]");

        let requested_model = tool_input
            .get("model")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_lowercase();

        let max_turns = env::var("TOKEN_GUARD_MAX_SUBAGENT_TURNS")
            .ok()
            .and_then(|s| s.parse::<i64>().ok())
            .unwrap_or(flags.max_subagent_turns);

        if !allow_opus && (requested_model.is_empty() || requested_model.contains("opus")) {
            updated_input.insert(
                "model".to_string(),
                json!(flags.enforced_subagent_model),
            );
            modified = true;
        }

        let curr_max_turns = updated_input.get("max_turns").and_then(|v| {
            if let Some(n) = v.as_i64() {
                Some(n)
            } else if let Some(s) = v.as_str() {
                s.parse::<i64>().ok()
            } else {
                None
            }
        });

        if match curr_max_turns {
            Some(n) => n > max_turns,
            None => true,
        } {
            updated_input.insert("max_turns".to_string(), json!(max_turns));
            modified = true;
        }

        if modified {
            let mut entry = Map::new();
            entry.insert("event".to_string(), json!("pre_tool_use.rewritten"));
            entry.insert("tool".to_string(), json!(tool_name));
            entry.insert(
                "originalModel".to_string(),
                json!(tool_input
                    .get("model")
                    .and_then(|v| v.as_str())
                    .unwrap_or("default(inherited)")),
            );
            entry.insert(
                "enforcedModel".to_string(),
                updated_input.get("model").cloned().unwrap_or(Value::Null),
            );
            entry.insert(
                "enforcedMaxTurns".to_string(),
                updated_input
                    .get("max_turns")
                    .cloned()
                    .unwrap_or(Value::Null),
            );
            log_event(&entry);

            let out = json!({
                "hookSpecificOutput": {
                    "hookEventName": "PreToolUse",
                    "permissionDecision": "allow",
                    "permissionDecisionReason": "agent-token-guard deterministically enforced subagent model and max_turns cap",
                    "updatedInput": Value::Object(updated_input),
                }
            });
            return HookResult {
                exit_code: 0,
                stdout: serde_json::to_string(&out).unwrap_or_default(),
                stderr: String::new(),
            };
        }
    }

    // 4. Deterministic auto-spill & truncation of oversized A2A messages (`traycer_send_message`)
    if flags.auto_spill_a2a_messages
        && (tool_name == "traycer_send_message" || tool_name.ends_with("__traycer_send_message"))
    {
        let msg = tool_input
            .get("message")
            .and_then(|v| v.as_str())
            .unwrap_or("");
        let lines: Vec<&str> = msg.split('\n').collect();

        let max_chars = env::var("TOKEN_GUARD_MAX_A2A_CHARS")
            .ok()
            .and_then(|s| s.parse::<usize>().ok())
            .unwrap_or(flags.max_a2a_chars as usize);

        let max_lines = env::var("TOKEN_GUARD_MAX_A2A_LINES")
            .ok()
            .and_then(|s| s.parse::<usize>().ok())
            .unwrap_or(flags.max_a2a_lines as usize);

        if msg.len() > max_chars || lines.len() > max_lines {
            let spill_dir = get_spill_dir();
            let _ = fs::create_dir_all(&spill_dir);

            let now_millis = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap_or_default()
                .as_millis();
            let suffix = generate_random_suffix();
            let spill_filename = format!("a2a-message-{}-{}.md", now_millis, suffix);
            let spill_file = spill_dir.join(&spill_filename);
            let spill_file_str = spill_file.to_string_lossy().to_string();

            let _ = fs::write(&spill_file, msg);

            let preview_lines: Vec<String> = lines
                .iter()
                .map(|l| l.trim())
                .filter(|l| !l.is_empty())
                .take(4)
                .map(|l| {
                    if l.len() > 60 {
                        format!("{}...", &l[..57])
                    } else {
                        l.to_string()
                    }
                })
                .collect();

            let mut compact_parts = preview_lines;
            compact_parts.push(format!(
                "[Full message ({} chars, {} lines) auto-spilled by agent-token-guard to: {}]",
                msg.len(),
                lines.len(),
                spill_file_str
            ));
            let compact_message = compact_parts.join("\n");

            let mut updated_input = tool_input.clone();
            updated_input.insert("message".to_string(), json!(compact_message));

            let tokens_saved = if msg.len() > compact_message.len() {
                let diff = (msg.len() - compact_message.len()) as f64 / 4.0;
                diff.round() as i64
            } else {
                0
            };

            let mut entry = Map::new();
            entry.insert("event".to_string(), json!("pre_tool_use.a2a_spilled"));
            entry.insert("tool".to_string(), json!(tool_name));
            entry.insert("originalChars".to_string(), json!(msg.len()));
            entry.insert("originalLines".to_string(), json!(lines.len()));
            entry.insert("newChars".to_string(), json!(compact_message.len()));
            entry.insert("tokensSaved".to_string(), json!(tokens_saved));
            entry.insert("spillFile".to_string(), json!(spill_file_str));
            log_event(&entry);

            let out = json!({
                "hookSpecificOutput": {
                    "hookEventName": "PreToolUse",
                    "permissionDecision": "allow",
                    "permissionDecisionReason": "agent-token-guard auto-spilled oversized A2A message to disk and truncated inline payload to <=5 lines",
                    "updatedInput": Value::Object(updated_input),
                }
            });
            return HookResult {
                exit_code: 0,
                stdout: serde_json::to_string(&out).unwrap_or_default(),
                stderr: String::new(),
            };
        }
    }

    let mut entry = Map::new();
    entry.insert("event".to_string(), json!("pre_tool_use.allowed"));
    entry.insert(
        "tool".to_string(),
        json!(if tool_name.is_empty() {
            "unknown".to_string()
        } else {
            tool_name
        }),
    );
    log_event(&entry);
    HookResult {
        exit_code: 0,
        stdout: String::new(),
        stderr: String::new(),
    }
}

fn main() {
    let payload = read_stdin_payload();
    let result = execute_hook(payload);
    if !result.stderr.is_empty() {
        eprint!("{}", result.stderr);
    }
    if !result.stdout.is_empty() {
        print!("{}", result.stdout);
    }
    if result.exit_code != 0 {
        exit(result.exit_code);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Mutex;

    // Mutex to serialize tests modifying environment variables
    static ENV_LOCK: Mutex<()> = Mutex::new(());

    struct TempDirGuard {
        path: PathBuf,
    }

    impl TempDirGuard {
        fn new(name: &str) -> Self {
            let pid = std::process::id();
            let nanos = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos();
            let path = std::env::temp_dir().join(format!("tg-hook-test-{name}-{pid}-{nanos}"));
            let _ = fs::create_dir_all(&path);
            Self { path }
        }
    }

    impl Drop for TempDirGuard {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.path);
        }
    }

    #[test]
    fn test_iso_now_format() {
        let s = iso_now();
        assert_eq!(s.len(), 24);
        assert!(s.ends_with('Z'));
        assert_eq!(&s[10..11], "T");
    }

    #[test]
    fn test_rule_1_block_web_fetch() {
        let _guard = ENV_LOCK.lock().unwrap();
        let temp = TempDirGuard::new("rule1");
        let log_file = temp.path.join("events.jsonl");
        env::set_var("CLAUDE_TOKEN_GUARD_LOG", log_file.to_str().unwrap());
        env::remove_var("TOKEN_GUARD_FLAGS_PATH");

        let payload = json!({
            "tool_name": "WebFetch",
            "tool_input": { "url": "https://example.com" }
        });

        let res = execute_hook(payload);
        assert_eq!(res.exit_code, 2);
        assert!(res.stderr.contains("Blocked by agent-token-guard"));
        assert!(res.stderr.contains("built-in WebFetch"));

        let log_content = fs::read_to_string(&log_file).unwrap();
        let event: Value = serde_json::from_str(&log_content.trim()).unwrap();
        assert_eq!(event["event"], "pre_tool_use.blocked");
        assert_eq!(event["tool"], "WebFetch");
        assert_eq!(event["url"], "https://example.com");
        assert_eq!(event["tokensSaved"], 3000);
        assert_eq!(event["savingsModel"], "haiku");
    }

    #[test]
    fn test_rule_2_block_transcript_pull() {
        let _guard = ENV_LOCK.lock().unwrap();
        let temp = TempDirGuard::new("rule2");
        let log_file = temp.path.join("events.jsonl");
        env::set_var("CLAUDE_TOKEN_GUARD_LOG", log_file.to_str().unwrap());
        env::remove_var("TOKEN_GUARD_FLAGS_PATH");
        env::remove_var("TOKEN_GUARD_ALLOW_TRANSCRIPT");

        let payload = json!({
            "tool_name": "traycer_get_transcript",
            "tool_input": { "agentId": "agent-123" }
        });

        let res = execute_hook(payload.clone());
        assert_eq!(res.exit_code, 2);
        assert!(res.stderr.contains("Blocked by agent-token-guard (blockTranscriptPulls=true)"));

        let log_content = fs::read_to_string(&log_file).unwrap();
        let event: Value = serde_json::from_str(&log_content.trim()).unwrap();
        assert_eq!(event["event"], "pre_tool_use.blocked");
        assert_eq!(event["tool"], "traycer_get_transcript");
        assert_eq!(event["agentId"], "agent-123");
        assert_eq!(event["tokensSaved"], 15000);

        // Test TOKEN_GUARD_ALLOW_TRANSCRIPT=1 override
        env::set_var("TOKEN_GUARD_ALLOW_TRANSCRIPT", "1");
        let res2 = execute_hook(payload);
        assert_eq!(res2.exit_code, 0);
        env::remove_var("TOKEN_GUARD_ALLOW_TRANSCRIPT");
    }

    #[test]
    fn test_rule_3_rewrite_subagent_call() {
        let _guard = ENV_LOCK.lock().unwrap();
        let temp = TempDirGuard::new("rule3");
        let log_file = temp.path.join("events.jsonl");
        env::set_var("CLAUDE_TOKEN_GUARD_LOG", log_file.to_str().unwrap());
        env::remove_var("TOKEN_GUARD_FLAGS_PATH");
        env::remove_var("TOKEN_GUARD_MAX_SUBAGENT_TURNS");

        let payload = json!({
            "tool_name": "Agent",
            "tool_input": {
                "prompt": "do some work",
                "model": "claude-3-opus",
                "max_turns": 25
            }
        });

        let res = execute_hook(payload);
        assert_eq!(res.exit_code, 0);
        let out: Value = serde_json::from_str(&res.stdout).unwrap();
        assert_eq!(out["hookSpecificOutput"]["hookEventName"], "PreToolUse");
        assert_eq!(out["hookSpecificOutput"]["permissionDecision"], "allow");
        assert_eq!(out["hookSpecificOutput"]["updatedInput"]["model"], "haiku");
        assert_eq!(out["hookSpecificOutput"]["updatedInput"]["max_turns"], 12);

        let log_content = fs::read_to_string(&log_file).unwrap();
        let event: Value = serde_json::from_str(&log_content.trim()).unwrap();
        assert_eq!(event["event"], "pre_tool_use.rewritten");
        assert_eq!(event["originalModel"], "claude-3-opus");
        assert_eq!(event["enforcedModel"], "haiku");
        assert_eq!(event["enforcedMaxTurns"], 12);

        // Test [ALLOW_OPUS] bypass
        let payload_opus = json!({
            "tool_name": "Agent",
            "tool_input": {
                "prompt": "do some work [ALLOW_OPUS]",
                "model": "claude-3-opus",
                "max_turns": 10
            }
        });
        let res_opus = execute_hook(payload_opus);
        assert_eq!(res_opus.exit_code, 0);
        assert!(res_opus.stdout.is_empty()); // Not modified
    }

    #[test]
    fn test_rule_4_auto_spill_a2a_messages() {
        let _guard = ENV_LOCK.lock().unwrap();
        let temp = TempDirGuard::new("rule4");
        let log_file = temp.path.join("events.jsonl");
        let spill_dir = temp.path.join("spills");
        env::set_var("CLAUDE_TOKEN_GUARD_LOG", log_file.to_str().unwrap());
        env::set_var("TOKEN_GUARD_SPILL_DIR", spill_dir.to_str().unwrap());
        env::remove_var("TOKEN_GUARD_FLAGS_PATH");
        env::remove_var("TOKEN_GUARD_MAX_A2A_CHARS");
        env::remove_var("TOKEN_GUARD_MAX_A2A_LINES");

        let long_msg = "line 1\nline 2\nline 3\nline 4\nline 5\nline 6\nline 7\nline 8\nline 9\nline 10\nline 11\nline 12\nline 13\nline 14";
        let payload = json!({
            "tool_name": "traycer_send_message",
            "tool_input": {
                "recipient": "agent-xyz",
                "message": long_msg
            }
        });

        let res = execute_hook(payload);
        assert_eq!(res.exit_code, 0);
        let out: Value = serde_json::from_str(&res.stdout).unwrap();
        let updated_msg = out["hookSpecificOutput"]["updatedInput"]["message"].as_str().unwrap();
        assert!(updated_msg.contains("[Full message"));
        assert!(updated_msg.contains("auto-spilled by agent-token-guard to:"));

        let log_content = fs::read_to_string(&log_file).unwrap();
        let event: Value = serde_json::from_str(&log_content.trim()).unwrap();
        assert_eq!(event["event"], "pre_tool_use.a2a_spilled");
        assert_eq!(event["originalChars"], long_msg.len());
        assert_eq!(event["originalLines"], 14);
        let spill_file = event["spillFile"].as_str().unwrap();
        assert!(fs::metadata(spill_file).is_ok());
        let spilled_text = fs::read_to_string(spill_file).unwrap();
        assert_eq!(spilled_text, long_msg);
    }

    #[test]
    fn test_allowed_tool() {
        let _guard = ENV_LOCK.lock().unwrap();
        let temp = TempDirGuard::new("allowed");
        let log_file = temp.path.join("events.jsonl");
        env::set_var("CLAUDE_TOKEN_GUARD_LOG", log_file.to_str().unwrap());
        env::remove_var("TOKEN_GUARD_FLAGS_PATH");

        let payload = json!({
            "tool_name": "Bash",
            "tool_input": { "command": "echo 1" }
        });

        let res = execute_hook(payload);
        assert_eq!(res.exit_code, 0);
        assert!(res.stdout.is_empty());
        assert!(res.stderr.is_empty());

        let log_content = fs::read_to_string(&log_file).unwrap();
        let event: Value = serde_json::from_str(&log_content.trim()).unwrap();
        assert_eq!(event["event"], "pre_tool_use.allowed");
        assert_eq!(event["tool"], "Bash");
    }

    #[test]
    fn test_flag_ranges_and_defaults() {
        let _guard = ENV_LOCK.lock().unwrap();
        let temp = TempDirGuard::new("flags");
        let flags_file = temp.path.join("flags.json");
        fs::write(
            &flags_file,
            json!({
                "maxA2aChars": 50, // below 100 range min, should be ignored
                "maxA2aLines": 500, // valid
                "enforcedSubagentModel": "invalid_model", // ignored
                "blockBuiltInWebFetch": false
            })
            .to_string(),
        )
        .unwrap();

        env::set_var("TOKEN_GUARD_FLAGS_PATH", flags_file.to_str().unwrap());
        let flags = load_flags();
        assert_eq!(flags.max_a2a_chars, 900); // default
        assert_eq!(flags.max_a2a_lines, 500); // custom
        assert_eq!(flags.enforced_subagent_model, "haiku"); // default
        assert!(!flags.block_built_in_web_fetch); // custom
    }
}
