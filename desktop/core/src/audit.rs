//! Multi-Harness Trace Analyzer for Claude Code, OpenCode V2, Codex, and Traycer.
//! Port of src/analyzer.mjs with Rayon parallel scanning.

use chrono::Utc;
use rayon::prelude::*;
use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use std::collections::{HashMap, HashSet};
use std::fs::{self, File};
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use walkdir::WalkDir;

fn format_comma(n: i64) -> String {
    let s = n.to_string();
    let mut result = String::new();
    let is_negative = s.starts_with('-');
    let digits = if is_negative { &s[1..] } else { &s[..] };
    let len = digits.len();
    for (idx, ch) in digits.chars().enumerate() {
        if idx > 0 && (len - idx) % 3 == 0 {
            result.push(',');
        }
        result.push(ch);
    }
    if is_negative {
        format!("-{result}")
    } else {
        result
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TraceAuditFinding {
    pub harness: String,
    pub category: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub severity: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub file: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub turns: Option<i64>,
    #[serde(rename = "outputTokens", skip_serializing_if = "Option::is_none")]
    pub output_tokens: Option<i64>,
    #[serde(rename = "cacheReadTokens", skip_serializing_if = "Option::is_none")]
    pub cache_read_tokens: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub count: Option<i64>,
    #[serde(rename = "sessionId", skip_serializing_if = "Option::is_none")]
    pub session_id: Option<String>,
    #[serde(rename = "reasoningTokens", skip_serializing_if = "Option::is_none")]
    pub reasoning_tokens: Option<i64>,
    pub detail: String,
    #[serde(rename = "tokensSavedEstimate", skip_serializing_if = "Option::is_none")]
    pub tokens_saved_estimate: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClaudeSessionStats {
    pub file: String,
    pub is_subagent: bool,
    pub launched_with_defaults: Option<bool>,
    pub agent_type: Option<String>,
    pub query_sources: HashMap<String, i64>,
    pub models: HashMap<String, i64>,
    pub turns: i64,
    pub input_tokens: i64,
    pub output_tokens: i64,
    pub thinking_tokens: i64,
    pub cache_read_tokens: i64,
    pub cache_write_tokens: i64,
    pub silent_turn_reminders: i64,
    pub web_fetch_summaries_injected: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClaudeCodeSummary {
    pub file_count: usize,
    pub total_api_requests: i64,
    pub query_sources: HashMap<String, i64>,
    pub models: HashMap<String, i64>,
    pub input_tokens: i64,
    pub output_tokens: i64,
    pub thinking_tokens: i64,
    pub cache_read_tokens: i64,
    pub cache_write_tokens: i64,
    pub superfluous_findings: Vec<TraceAuditFinding>,
    pub sessions: Vec<ClaudeSessionStats>,
}

pub fn analyze_claude_code_traces(home: &Path) -> ClaudeCodeSummary {
    let projects_dir = home.join(".claude").join("projects");
    let mut files = Vec::new();
    if projects_dir.exists() {
        for entry in WalkDir::new(&projects_dir).into_iter().flatten() {
            if entry.file_type().is_file() {
                if let Some(name) = entry.file_name().to_str() {
                    if name.ends_with(".jsonl") {
                        files.push(entry.into_path());
                    }
                }
            }
        }
    }

    let file_count = files.len();
    let projects_dir_str = projects_dir.to_string_lossy().to_string();

    let session_results: Vec<(ClaudeSessionStats, Vec<TraceAuditFinding>, i64)> = files
        .par_iter()
        .map(|file| {
            let full_str = file.to_string_lossy();
            let rel_path = full_str
                .strip_prefix(&format!("{projects_dir_str}/"))
                .unwrap_or(&full_str)
                .to_string();

            let is_subagent = rel_path.contains("/subagents/");
            let mut launched_with_defaults = None;
            let mut agent_type = None;

            let meta_str = full_str.trim_end_matches(".jsonl").to_string() + ".meta.json";
            if let Ok(meta_raw) = fs::read_to_string(&meta_str) {
                if let Ok(meta_json) = serde_json::from_str::<Value>(&meta_raw) {
                    launched_with_defaults = meta_json
                        .get("launchedWithDefaults")
                        .and_then(|v| v.as_bool());
                    agent_type = meta_json
                        .get("agentType")
                        .and_then(|v| v.as_str())
                        .map(|s| s.to_string());
                }
            }

            let mut query_sources: HashMap<String, i64> = HashMap::new();
            let mut models: HashMap<String, i64> = HashMap::new();
            let mut api_requests: i64 = 0;
            let mut turns: i64 = 0;
            let mut input_tokens: i64 = 0;
            let mut output_tokens: i64 = 0;
            let mut thinking_tokens: i64 = 0;
            let mut cache_read_tokens: i64 = 0;
            let mut cache_write_tokens: i64 = 0;
            let mut silent_turn_reminders: i64 = 0;
            let mut web_fetch_summaries_injected: i64 = 0;
            let mut seen_msg_ids: HashSet<String> = HashSet::new();

            if let Ok(f) = File::open(file) {
                let reader = BufReader::new(f);
                for line in reader.lines().flatten() {
                    let trimmed = line.trim();
                    if trimmed.is_empty() {
                        continue;
                    }
                    let Ok(d) = serde_json::from_str::<Value>(trimmed) else {
                        continue;
                    };

                    let typ = d.get("type").and_then(|v| v.as_str()).unwrap_or("");
                    if typ == "api-request" {
                        api_requests += 1;
                        let qs = d
                            .get("querySource")
                            .and_then(|v| v.as_str())
                            .unwrap_or("unknown")
                            .to_string();
                        let model = d
                            .get("params")
                            .and_then(|p| p.get("model"))
                            .and_then(|v| v.as_str())
                            .unwrap_or("unknown")
                            .to_string();
                        *query_sources.entry(qs).or_insert(0) += 1;
                        *models.entry(model).or_insert(0) += 1;
                    } else if typ == "attachment" {
                        if let Some(att) = d.get("attachment") {
                            if att.get("type").and_then(|v| v.as_str())
                                == Some("silent_turn_reminder")
                            {
                                silent_turn_reminders += 1;
                            }
                        }
                    } else if typ == "user" {
                        if let Some(content) =
                            d.get("message").and_then(|m| m.get("content")).and_then(|c| c.as_array())
                        {
                            for item in content {
                                if item.get("type").and_then(|v| v.as_str()) == Some("tool_result") {
                                    if let Some(c_str) = item.get("content").and_then(|c| c.as_str()) {
                                        if c_str.contains("<tools-used-before-summary>") {
                                            web_fetch_summaries_injected += 1;
                                        }
                                    } else if let Some(arr) =
                                        item.get("content").and_then(|c| c.as_array())
                                    {
                                        let raw = serde_json::to_string(arr).unwrap_or_default();
                                        if raw.contains("<tools-used-before-summary>") {
                                            web_fetch_summaries_injected += 1;
                                        }
                                    }
                                }
                            }
                        }
                    } else if typ == "assistant" {
                        if let Some(msg) = d.get("message") {
                            if let Some(usage) = msg.get("usage") {
                                if let Some(mid) = msg.get("id").and_then(|v| v.as_str()) {
                                    if !seen_msg_ids.contains(mid) {
                                        seen_msg_ids.insert(mid.to_string());
                                        let inp = usage
                                            .get("input_tokens")
                                            .and_then(|v| v.as_i64())
                                            .unwrap_or(0);
                                        let out = usage
                                            .get("output_tokens")
                                            .and_then(|v| v.as_i64())
                                            .unwrap_or(0);
                                        let think = usage
                                            .get("output_tokens_details")
                                            .and_then(|d| d.get("thinking_tokens"))
                                            .and_then(|v| v.as_i64())
                                            .unwrap_or(0);
                                        let cread = usage
                                            .get("cache_read_input_tokens")
                                            .and_then(|v| v.as_i64())
                                            .unwrap_or(0);
                                        let cwrite = usage
                                            .get("cache_creation_input_tokens")
                                            .and_then(|v| v.as_i64())
                                            .unwrap_or(0);

                                        turns += 1;
                                        input_tokens += inp;
                                        output_tokens += out;
                                        thinking_tokens += think;
                                        cache_read_tokens += cread;
                                        cache_write_tokens += cwrite;
                                    }
                                }
                            }
                        }
                    }
                }
            }

            let mut session_findings = Vec::new();
            if is_subagent
                && launched_with_defaults == Some(true)
                && models.keys().any(|m| m.contains("opus"))
            {
                session_findings.push(TraceAuditFinding {
                    harness: "claude-code".into(),
                    category: "subagent_default_opus_inheritance".into(),
                    severity: Some("high".into()),
                    file: Some(rel_path.clone()),
                    turns: Some(turns),
                    output_tokens: Some(output_tokens),
                    cache_read_tokens: Some(cache_read_tokens),
                    count: None,
                    session_id: None,
                    reasoning_tokens: None,
                    detail: format!(
                        "Subagent launchedWithDefaults=true inherited Opus for {turns} turns ({} output tokens).",
                        format_comma(output_tokens)
                    ),
                    tokens_saved_estimate: None,
                });
            }

            if let Some(&cnt) = query_sources.get("agent:builtin:web-fetch") {
                if cnt > 0 {
                    session_findings.push(TraceAuditFinding {
                        harness: "claude-code".into(),
                        category: "webfetch_hidden_summarizer".into(),
                        severity: Some("medium".into()),
                        file: Some(rel_path.clone()),
                        turns: Some(turns),
                        output_tokens: Some(output_tokens),
                        cache_read_tokens: None,
                        count: None,
                        session_id: None,
                        reasoning_tokens: None,
                        detail: format!(
                            "Built-in WebFetch spawned {cnt} hidden Haiku summarization calls ({} output tokens).",
                            format_comma(output_tokens)
                        ),
                        tokens_saved_estimate: None,
                    });
                }
            }

            if silent_turn_reminders > 0 {
                session_findings.push(TraceAuditFinding {
                    harness: "claude-code".into(),
                    category: "silent_turn_reminder_injection".into(),
                    severity: Some("low".into()),
                    file: Some(rel_path.clone()),
                    turns: None,
                    output_tokens: None,
                    cache_read_tokens: None,
                    count: Some(silent_turn_reminders),
                    session_id: None,
                    reasoning_tokens: None,
                    detail: format!(
                        "Claude Code injected {silent_turn_reminders} mid-turn silent_turn_reminder system prompts forcing chatty progress updates."
                    ),
                    tokens_saved_estimate: None,
                });
            }

            let stats = ClaudeSessionStats {
                file: rel_path,
                is_subagent,
                launched_with_defaults,
                agent_type,
                query_sources,
                models,
                turns,
                input_tokens,
                output_tokens,
                thinking_tokens,
                cache_read_tokens,
                cache_write_tokens,
                silent_turn_reminders,
                web_fetch_summaries_injected,
            };

            (stats, session_findings, api_requests)
        })
        .collect();

    let mut summary = ClaudeCodeSummary {
        file_count,
        total_api_requests: 0,
        query_sources: HashMap::new(),
        models: HashMap::new(),
        input_tokens: 0,
        output_tokens: 0,
        thinking_tokens: 0,
        cache_read_tokens: 0,
        cache_write_tokens: 0,
        superfluous_findings: Vec::new(),
        sessions: Vec::new(),
    };

    for (stats, findings, api_reqs) in session_results {
        summary.total_api_requests += api_reqs;
        summary.input_tokens += stats.input_tokens;
        summary.output_tokens += stats.output_tokens;
        summary.thinking_tokens += stats.thinking_tokens;
        summary.cache_read_tokens += stats.cache_read_tokens;
        summary.cache_write_tokens += stats.cache_write_tokens;

        for (k, v) in &stats.query_sources {
            *summary.query_sources.entry(k.clone()).or_insert(0) += v;
        }
        for (k, v) in &stats.models {
            *summary.models.entry(k.clone()).or_insert(0) += v;
        }

        summary.superfluous_findings.extend(findings);
        summary.sessions.push(stats);
    }

    summary
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenCodeSummary {
    pub databases_scanned: Vec<String>,
    pub sessions: Vec<Value>,
    pub message_types: HashMap<String, i64>,
    pub total_cost_usd: f64,
    pub input_tokens: i64,
    pub output_tokens: i64,
    pub reasoning_tokens: i64,
    pub cache_read_tokens: i64,
    pub compaction_count: i64,
    pub superfluous_findings: Vec<TraceAuditFinding>,
}

pub fn analyze_open_code_traces(home: &Path) -> OpenCodeSummary {
    let candidate_dbs = [
        home.join(".traycer/host/opencode/line-2/db-81df8832/opencode.db"),
        home.join(".local/share/opencode/opencode.db"),
    ];

    let mut databases_scanned = Vec::new();
    let mut sessions = Vec::new();
    let mut message_types: HashMap<String, i64> = HashMap::new();
    let mut total_cost_usd = 0.0;
    let mut input_tokens: i64 = 0;
    let mut output_tokens: i64 = 0;
    let mut reasoning_tokens: i64 = 0;
    let mut cache_read_tokens: i64 = 0;
    let mut compaction_count: i64 = 0;
    let mut superfluous_findings = Vec::new();

    for db_path in candidate_dbs {
        if !db_path.exists() {
            continue;
        }
        databases_scanned.push(db_path.to_string_lossy().to_string());

        let Ok(conn) = rusqlite::Connection::open_with_flags(
            &db_path,
            rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY,
        ) else {
            continue;
        };

        if let Ok(mut stmt) = conn.prepare(
            "SELECT id, title, agent, model, cost, tokens_input, tokens_output, tokens_reasoning, tokens_cache_read, tokens_cache_write FROM session_v2;"
        ) {
            let row_iter = stmt.query_map([], |row| {
                let id: String = row.get(0).unwrap_or_default();
                let title: Option<String> = row.get(1).ok();
                let agent: Option<String> = row.get(2).ok();
                let model_raw: String = row.get(3).unwrap_or_default();
                let cost: f64 = row.get(4).unwrap_or(0.0);
                let tokens_input: i64 = row.get(5).unwrap_or(0);
                let tokens_output: i64 = row.get(6).unwrap_or(0);
                let tokens_reasoning: i64 = row.get(7).unwrap_or(0);
                let tokens_cache_read: i64 = row.get(8).unwrap_or(0);
                let tokens_cache_write: i64 = row.get(9).unwrap_or(0);
                Ok((id, title, agent, model_raw, cost, tokens_input, tokens_output, tokens_reasoning, tokens_cache_read, tokens_cache_write))
            });

            if let Ok(rows) = row_iter {
                for item in rows.flatten() {
                    let (id, title, agent, model_raw, cost, inp, out, reas, cread, cwrite) = item;
                    let parsed_model: Value = serde_json::from_str(&model_raw).unwrap_or_else(|_| json!({}));

                    let entry = json!({
                        "id": id,
                        "title": title,
                        "agent": agent,
                        "model": parsed_model,
                        "cost": cost,
                        "inputTokens": inp,
                        "outputTokens": out,
                        "reasoningTokens": reas,
                        "cacheReadTokens": cread,
                        "cacheWriteTokens": cwrite,
                    });

                    total_cost_usd += cost;
                    input_tokens += inp;
                    output_tokens += out;
                    reasoning_tokens += reas;
                    cache_read_tokens += cread;

                    if parsed_model.get("variant").and_then(|v| v.as_str()) == Some("max")
                        && reas > out
                    {
                        let model_id = parsed_model.get("id").and_then(|v| v.as_str()).unwrap_or("");
                        superfluous_findings.push(TraceAuditFinding {
                            harness: "opencode-v2".into(),
                            category: "excessive_max_reasoning_effort".into(),
                            severity: Some("medium".into()),
                            file: None,
                            turns: None,
                            output_tokens: Some(out),
                            cache_read_tokens: None,
                            count: None,
                            session_id: Some(id.clone()),
                            reasoning_tokens: Some(reas),
                            detail: format!(
                                "Session {id} on {model_id}#max spent {} reasoning tokens vs {} output tokens.",
                                format_comma(reas),
                                format_comma(out)
                            ),
                            tokens_saved_estimate: None,
                        });
                    }

                    sessions.push(entry);
                }
            }
        }

        if let Ok(mut stmt) = conn.prepare("SELECT type, count(*) as cnt FROM session_message GROUP BY type;") {
            let row_iter = stmt.query_map([], |row| {
                let typ: String = row.get(0).unwrap_or_default();
                let cnt: i64 = row.get(1).unwrap_or(0);
                Ok((typ, cnt))
            });
            if let Ok(rows) = row_iter {
                for item in rows.flatten() {
                    let (typ, cnt) = item;
                    *message_types.entry(typ.clone()).or_insert(0) += cnt;
                    if typ == "compaction" {
                        compaction_count += cnt;
                    }
                }
            }
        }
    }

    if compaction_count > 0 {
        let user_cnt = message_types.get("user").copied().unwrap_or(0);
        superfluous_findings.push(TraceAuditFinding {
            harness: "opencode-v2".into(),
            category: "automatic_and_background_compaction".into(),
            severity: Some("medium".into()),
            file: None,
            turns: None,
            output_tokens: None,
            cache_read_tokens: None,
            count: Some(compaction_count),
            session_id: None,
            reasoning_tokens: None,
            detail: format!(
                "Detected {compaction_count} full-context compaction summary messages across {user_cnt} user prompts."
            ),
            tokens_saved_estimate: None,
        });
    }

    OpenCodeSummary {
        databases_scanned,
        sessions,
        message_types,
        total_cost_usd,
        input_tokens,
        output_tokens,
        reasoning_tokens,
        cache_read_tokens,
        compaction_count,
        superfluous_findings,
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CodexSummary {
    pub total_session_files: usize,
    pub recent_sessions_analyzed: usize,
    pub conversation_detail_mode: Option<String>,
    pub turn_count: i64,
    pub input_tokens: i64,
    pub cached_input_tokens: i64,
    pub output_tokens: i64,
    pub reasoning_tokens: i64,
    pub superfluous_findings: Vec<TraceAuditFinding>,
}

pub fn analyze_codex_traces(home: &Path, max_recent: usize) -> CodexSummary {
    let sessions_dir = home.join(".codex").join("sessions");
    let mut all_files = Vec::new();
    if sessions_dir.exists() {
        for entry in WalkDir::new(&sessions_dir).into_iter().flatten() {
            if entry.file_type().is_file() {
                if let Some(name) = entry.file_name().to_str() {
                    if name.ends_with(".jsonl") {
                        all_files.push(entry.into_path());
                    }
                }
            }
        }
    }
    all_files.sort();

    let total_session_files = all_files.len();
    let start_idx = total_session_files.saturating_sub(max_recent);
    let recent_files = &all_files[start_idx..];
    let recent_sessions_analyzed = recent_files.len();

    let config_path = home.join(".codex").join("config.toml");
    let mut conversation_detail_mode = None;
    if let Ok(raw) = fs::read_to_string(&config_path) {
        let re = Regex::new(r#"conversationDetailMode\s*=\s*"([^"]+)""#).unwrap();
        if let Some(cap) = re.captures(&raw) {
            conversation_detail_mode = cap.get(1).map(|m| m.as_str().to_string());
        }
    }

    let mut input_tokens: i64 = 0;
    let mut cached_input_tokens: i64 = 0;
    let mut output_tokens: i64 = 0;
    let mut reasoning_tokens: i64 = 0;
    let mut turn_count: i64 = 0;

    for file in recent_files {
        let mut last_usage: Option<Value> = None;
        if let Ok(f) = File::open(file) {
            let reader = BufReader::new(f);
            for line in reader.lines().flatten() {
                let trimmed = line.trim();
                if trimmed.is_empty() {
                    continue;
                }
                let Ok(d) = serde_json::from_str::<Value>(trimmed) else {
                    continue;
                };
                if d.get("type").and_then(|v| v.as_str()) == Some("event_msg") {
                    if let Some(payload) = d.get("payload") {
                        if payload.get("type").and_then(|v| v.as_str()) == Some("token_count") {
                            turn_count += 1;
                            if let Some(info) = payload
                                .get("info")
                                .and_then(|i| i.get("total_token_usage"))
                            {
                                last_usage = Some(info.clone());
                            }
                        }
                    }
                }
            }
        }

        if let Some(usage) = last_usage {
            input_tokens += usage.get("input_tokens").and_then(|v| v.as_i64()).unwrap_or(0);
            cached_input_tokens += usage
                .get("cached_input_tokens")
                .and_then(|v| v.as_i64())
                .unwrap_or(0);
            output_tokens += usage.get("output_tokens").and_then(|v| v.as_i64()).unwrap_or(0);
            reasoning_tokens += usage
                .get("reasoning_output_tokens")
                .and_then(|v| v.as_i64())
                .unwrap_or(0);
        }
    }

    let mut superfluous_findings = Vec::new();
    if conversation_detail_mode.as_deref() == Some("STEPS_PROSE") {
        superfluous_findings.push(TraceAuditFinding {
            harness: "codex".into(),
            category: "prose_step_narration".into(),
            severity: Some("low".into()),
            file: None,
            turns: None,
            output_tokens: None,
            cache_read_tokens: None,
            count: None,
            session_id: None,
            reasoning_tokens: None,
            detail: format!(
                "~/.codex/config.toml sets conversationDetailMode = \"STEPS_PROSE\", causing prose narration across {turn_count} turns."
            ),
            tokens_saved_estimate: None,
        });
    }

    CodexSummary {
        total_session_files,
        recent_sessions_analyzed,
        conversation_detail_mode,
        turn_count,
        input_tokens,
        cached_input_tokens,
        output_tokens,
        reasoning_tokens,
        superfluous_findings,
    }
}

pub fn read_live_guard_events(home: &Path) -> Vec<Value> {
    let paths = [
        home.join(".config/opencode/token-guard-events.jsonl"),
        home.join(".claude/token-guard-events.jsonl"),
    ];
    let mut events = Vec::new();
    for p in paths {
        let Ok(file) = File::open(&p) else {
            continue;
        };
        let p_str = p.to_string_lossy().to_string();
        let reader = BufReader::new(file);
        for line in reader.lines().flatten() {
            let trimmed = line.trim();
            if trimmed.is_empty() {
                continue;
            }
            if let Ok(Value::Object(mut map)) = serde_json::from_str::<Value>(trimmed) {
                map.insert("sourceFile".into(), Value::String(p_str.clone()));
                events.push(Value::Object(map));
            }
        }
    }
    events
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TraceAuditReport {
    pub generated_at: String,
    pub claude_code: ClaudeCodeSummary,
    pub open_code: OpenCodeSummary,
    pub codex: CodexSummary,
    pub live_guard_events: Vec<Value>,
    pub all_findings: Vec<TraceAuditFinding>,
}

pub fn run_full_trace_audit(home: &Path) -> TraceAuditReport {
    let claude_code = analyze_claude_code_traces(home);
    let open_code = analyze_open_code_traces(home);
    let codex = analyze_codex_traces(home, 15);
    let live_guard_events = read_live_guard_events(home);

    let mut all_findings = Vec::new();
    all_findings.extend(claude_code.superfluous_findings.clone());
    all_findings.extend(open_code.superfluous_findings.clone());
    all_findings.extend(codex.superfluous_findings.clone());

    TraceAuditReport {
        generated_at: Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true),
        claude_code,
        open_code,
        codex,
        live_guard_events,
        all_findings,
    }
}
