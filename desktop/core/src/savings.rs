//! Token & cost savings estimator for agent-token-guard.
//! Port of src/savings.mjs.

use chrono::{DateTime, TimeZone, Utc};
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use std::collections::HashMap;
use std::fs::{self, File};
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};

pub fn default_prices() -> HashMap<String, f64> {
    let mut m = HashMap::new();
    m.insert("opus".to_string(), 15.0);
    m.insert("sonnet".to_string(), 3.0);
    m.insert("haiku".to_string(), 1.0);
    m.insert("other".to_string(), 3.0);
    m
}

pub const ESTIMATES_TITLE: i64 = 600;
pub const ESTIMATES_COMPACTION: i64 = 8000;
pub const ESTIMATES_WEBFETCH: i64 = 3000;
pub const ESTIMATES_TRANSCRIPT_PULL: i64 = 15000;
pub const ESTIMATES_EFFORT_CLAMP: i64 = 6000;
pub const ESTIMATES_SUBAGENT_RUN: i64 = 40000;

pub fn guard_label(guard: &str) -> &'static str {
    match guard {
        "blockTitleGeneration" => "Skip chat title generation",
        "skipCompactionLlm" => "Skip AI compaction summaries",
        "blockBuiltInWebFetch" => "Block built-in WebFetch",
        "blockTranscriptPulls" => "Block full transcript pulls",
        "autoSpillA2aMessages" => "Shrink long agent messages",
        "clampReasoningEffort" => "Cap reasoning effort",
        "enforcedSubagentModel" => "Cheaper subagent model",
        _ => "",
    }
}

pub fn load_prices(home: &Path) -> HashMap<String, f64> {
    let mut prices = default_prices();
    let file = home.join(".config").join("opencode").join("token-guard-prices.json");

    let file_content = fs::read_to_string(file).ok();
    let env_content = std::env::var("TOKEN_GUARD_PRICES").ok();

    for raw in [file_content.as_deref(), env_content.as_deref()] {
        if let Some(s) = raw {
            if let Ok(Value::Object(map)) = serde_json::from_str::<Value>(s) {
                for (k, v) in map {
                    if let Some(num) = v.as_f64() {
                        if num >= 0.0 {
                            prices.insert(k, num);
                        }
                    }
                }
            }
        }
    }
    prices
}

pub fn model_tier(model: &str) -> &'static str {
    let m = model.to_lowercase();
    if m.contains("opus") {
        "opus"
    } else if m.contains("haiku") {
        "haiku"
    } else if m.contains("sonnet") {
        "sonnet"
    } else {
        "other"
    }
}

fn per_token(prices: &HashMap<String, f64>, tier: &str) -> f64 {
    let price = prices.get(tier).or_else(|| prices.get("other")).copied().unwrap_or(3.0);
    price / 1_000_000.0
}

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

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct EventEstimate {
    pub guard: String,
    pub tokens: i64,
    pub usd: f64,
    pub summary: String,
}

pub fn estimate_event(event: &Value, prices: &HashMap<String, f64>) -> Option<EventEstimate> {
    let name = event.get("event").and_then(|v| v.as_str()).unwrap_or("");
    let tool = event.get("tool").and_then(|v| v.as_str()).unwrap_or("");
    let kind = event.get("kind").and_then(|v| v.as_str()).unwrap_or("");

    let given = event.get("tokensSaved").and_then(|v| v.as_f64());
    let has = given.map(|g| g.is_finite() && g >= 0.0).unwrap_or(false);
    let given_tokens = given.unwrap_or(0.0) as i64;

    let mut guard = String::new();
    let mut tokens: i64 = 0;
    let mut usd: Option<f64> = None;
    let mut summary = String::new();

    if name == "request.blocked" && kind == "title" {
        guard = "blockTitleGeneration".into();
        tokens = ESTIMATES_TITLE;
        summary = "Skipped session title generation".into();
    } else if name == "request.blocked" && kind == "compaction" {
        guard = "skipCompactionLlm".into();
        tokens = ESTIMATES_COMPACTION;
        summary = "Skipped AI compaction summary".into();
    } else if name.ends_with(".blocked") && tool == "WebFetch" {
        guard = "blockBuiltInWebFetch".into();
        tokens = ESTIMATES_WEBFETCH;
        summary = "Blocked a WebFetch summarisation call".into();
        let tok = if has { given_tokens } else { tokens };
        usd = Some(tok as f64 * per_token(prices, "haiku"));
    } else if name.ends_with(".blocked") && tool.contains("get_transcript") {
        guard = "blockTranscriptPulls".into();
        tokens = ESTIMATES_TRANSCRIPT_PULL;
        summary = "Blocked a full transcript pull".into();
    } else if name.ends_with("a2a_spilled") {
        guard = "autoSpillA2aMessages".into();
        let orig = event.get("originalChars").and_then(|v| v.as_i64()).unwrap_or(0);
        let new_c = event.get("newChars").and_then(|v| v.as_i64()).unwrap_or(0);
        let diff = orig - new_c;
        tokens = 0.max(((diff as f64) / 4.0).round() as i64);
        summary = format!(
            "Shrank an agent message ({} chars spilled to disk)",
            format_comma(orig)
        );
    } else if name.ends_with("effort_clamped") {
        guard = "clampReasoningEffort".into();
        tokens = ESTIMATES_EFFORT_CLAMP;
        let orig = event
            .get("originalEffort")
            .and_then(|v| v.as_str())
            .unwrap_or("high");
        let enf = event
            .get("enforcedEffort")
            .and_then(|v| v.as_str())
            .unwrap_or("medium");
        summary = format!("Capped reasoning effort {orig} → {enf}");
    } else if name == "pre_tool_use.rewritten" {
        guard = "enforcedSubagentModel".into();
        let orig_model_str = event
            .get("originalModel")
            .and_then(|v| v.as_str())
            .unwrap_or("");
        let from_raw = if orig_model_str.starts_with("default") {
            "opus"
        } else {
            orig_model_str
        };
        let from = model_tier(from_raw);
        let enf_model_str = event
            .get("enforcedModel")
            .and_then(|v| v.as_str())
            .unwrap_or("");
        let to = model_tier(enf_model_str);
        tokens = 0;
        let run_tokens = if has {
            given_tokens
        } else {
            ESTIMATES_SUBAGENT_RUN
        };
        let delta = per_token(prices, from) - per_token(prices, to);
        usd = Some(0.0_f64.max(run_tokens as f64 * delta));
        let display_target = if !enf_model_str.is_empty() {
            enf_model_str
        } else {
            to
        };
        summary = format!("Ran subagent on {display_target} instead of {from}");
        return Some(EventEstimate {
            guard,
            tokens,
            usd: usd.unwrap_or(0.0),
            summary,
        });
    } else {
        return None;
    }

    if has {
        tokens = given_tokens;
    }

    if usd.is_none() {
        let model_key = event
            .get("savingsModel")
            .or_else(|| event.get("model"))
            .and_then(|v| v.as_str())
            .unwrap_or("");
        let tier = model_tier(model_key);
        usd = Some(tokens as f64 * per_token(prices, tier));
    }

    Some(EventEstimate {
        guard,
        tokens,
        usd: usd.unwrap_or(0.0),
        summary,
    })
}

pub fn read_all_events(home: &Path) -> Vec<Value> {
    let mut events = Vec::new();
    let sources = [
        ("opencode", home.join(".config/opencode/token-guard-events.jsonl")),
        ("claude", home.join(".claude/token-guard-events.jsonl")),
    ];

    for (source, path) in sources {
        let Ok(file) = File::open(&path) else {
            continue;
        };
        let reader = BufReader::new(file);
        for line in reader.lines().flatten() {
            let trimmed = line.trim();
            if trimmed.is_empty() {
                continue;
            }
            if let Ok(Value::Object(mut map)) = serde_json::from_str::<Value>(trimmed) {
                map.insert("source".into(), Value::String(source.into()));
                events.push(Value::Object(map));
            }
        }
    }
    events
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SavingsDay {
    pub date: String,
    pub tokens: i64,
    pub usd: f64,
    pub count: i64,
    #[serde(rename = "cumulativeTokens")]
    pub cumulative_tokens: i64,
    #[serde(rename = "cumulativeUsd")]
    pub cumulative_usd: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GuardSavings {
    pub guard: String,
    pub label: String,
    pub tokens: i64,
    pub usd: f64,
    pub count: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RecentSavings {
    pub timestamp: String,
    pub source: String,
    pub guard: String,
    pub summary: String,
    pub tokens: i64,
    pub usd: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SavingsTotals {
    pub tokens: i64,
    pub usd: f64,
    pub events: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SavingsResponse {
    pub range: String,
    pub estimated: bool,
    pub prices: HashMap<String, f64>,
    pub totals: SavingsTotals,
    pub daily: Vec<SavingsDay>,
    #[serde(rename = "byGuard")]
    pub by_guard: Vec<GuardSavings>,
    pub recent: Vec<RecentSavings>,
}

pub fn round_4(n: f64) -> f64 {
    (n * 10000.0).round() / 10000.0
}

const DAY_MS: i64 = 86_400_000;

fn day_key_from_ms(ms: i64) -> String {
    let dt = Utc.timestamp_millis_opt(ms).unwrap();
    dt.format("%Y-%m-%d").to_string()
}

fn parse_ts_to_ms(s: &str) -> Option<i64> {
    if let Ok(dt) = DateTime::parse_from_rfc3339(s) {
        return Some(dt.timestamp_millis());
    }
    // Also try without timezone as UTC
    if let Ok(dt) = chrono::NaiveDateTime::parse_from_str(s, "%Y-%m-%dT%H:%M:%S%.fZ") {
        return Some(dt.and_utc().timestamp_millis());
    }
    if let Ok(dt) = chrono::NaiveDateTime::parse_from_str(s, "%Y-%m-%dT%H:%M:%SZ") {
        return Some(dt.and_utc().timestamp_millis());
    }
    None
}

pub fn summarize_savings(
    home: &Path,
    range: &str,
    now_override: Option<i64>,
    events_override: Option<Vec<Value>>,
) -> SavingsResponse {
    let valid_range = match range {
        "7d" | "30d" | "90d" | "all" => range,
        _ => "30d",
    };

    let now = now_override.unwrap_or_else(|| Utc::now().timestamp_millis());
    let prices = load_prices(home);
    let all_events = events_override.unwrap_or_else(|| read_all_events(home));

    let days_count = match valid_range {
        "7d" => Some(7),
        "30d" => Some(30),
        "90d" => Some(90),
        _ => None,
    };

    let since = days_count.map(|d| now - (d - 1) * DAY_MS);
    let since_day = since.map(day_key_from_ms);

    struct DayBucket {
        tokens: i64,
        usd: f64,
        count: i64,
    }

    let mut daily: HashMap<String, DayBucket> = HashMap::new();
    let mut by_guard: HashMap<String, DayBucket> = HashMap::new();
    let mut recent: Vec<(i64, RecentSavings)> = Vec::new();

    let mut total_tokens: i64 = 0;
    let mut total_usd: f64 = 0.0;
    let mut total_count: i64 = 0;
    let mut first_day: Option<String> = None;

    for e in &all_events {
        let ts_str = e.get("timestamp").and_then(|v| v.as_str()).unwrap_or("");
        let Some(ts) = parse_ts_to_ms(ts_str) else {
            continue;
        };
        let Some(est) = estimate_event(e, &prices) else {
            continue;
        };

        let day = day_key_from_ms(ts);
        if let Some(ref s_day) = since_day {
            if day < *s_day {
                continue;
            }
        }
        if ts > now {
            continue;
        }

        total_tokens += est.tokens;
        total_usd += est.usd;
        total_count += 1;

        if first_day.as_ref().map(|f| &day < f).unwrap_or(true) {
            first_day = Some(day.clone());
        }

        let d_entry = daily.entry(day.clone()).or_insert(DayBucket {
            tokens: 0,
            usd: 0.0,
            count: 0,
        });
        d_entry.tokens += est.tokens;
        d_entry.usd += est.usd;
        d_entry.count += 1;

        let g_entry = by_guard.entry(est.guard.clone()).or_insert(DayBucket {
            tokens: 0,
            usd: 0.0,
            count: 0,
        });
        g_entry.tokens += est.tokens;
        g_entry.usd += est.usd;
        g_entry.count += 1;

        recent.push((
            ts,
            RecentSavings {
                timestamp: ts_str.to_string(),
                source: e
                    .get("source")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string(),
                guard: est.guard,
                summary: est.summary,
                tokens: est.tokens,
                usd: round_4(est.usd),
            },
        ));
    }

    // Continuous day series (zero-filled)
    let mut series = Vec::new();
    let start_day = since_day.or(first_day);
    if let Some(s_day) = start_day {
        let now_day = day_key_from_ms(now);
        if let Ok(start_naive) = chrono::NaiveDate::parse_from_str(&s_day, "%Y-%m-%d") {
            let start_dt = start_naive
                .and_hms_opt(0, 0, 0)
                .unwrap()
                .and_utc()
                .timestamp_millis();
            let mut cum_tokens: i64 = 0;
            let mut cum_usd: f64 = 0.0;
            let mut t = start_dt;
            while day_key_from_ms(t) <= now_day {
                let key = day_key_from_ms(t);
                let (d_tok, d_usd, d_cnt) = if let Some(d) = daily.get(&key) {
                    (d.tokens, d.usd, d.count)
                } else {
                    (0, 0.0, 0)
                };
                cum_tokens += d_tok;
                cum_usd += d_usd;
                series.push(SavingsDay {
                    date: key,
                    tokens: d_tok,
                    usd: round_4(d_usd),
                    count: d_cnt,
                    cumulative_tokens: cum_tokens,
                    cumulative_usd: round_4(cum_usd),
                });
                t += DAY_MS;
            }
        }
    }

    recent.sort_by(|a, b| b.0.cmp(&a.0));
    let mut recent_cut: Vec<RecentSavings> = recent.into_iter().take(20).map(|(_, r)| r).collect();

    let mut guard_list: Vec<GuardSavings> = by_guard
        .into_iter()
        .map(|(guard, b)| {
            let label = guard_label(&guard);
            GuardSavings {
                label: if label.is_empty() {
                    guard.clone()
                } else {
                    label.to_string()
                },
                guard,
                tokens: b.tokens,
                usd: round_4(b.usd),
                count: b.count,
            }
        })
        .collect();

    guard_list.sort_by(|a, b| {
        b.usd
            .partial_cmp(&a.usd)
            .unwrap_or(std::cmp::Ordering::Equal)
            .then_with(|| b.tokens.cmp(&a.tokens))
    });

    SavingsResponse {
        range: valid_range.to_string(),
        estimated: true,
        prices,
        totals: SavingsTotals {
            tokens: total_tokens,
            usd: round_4(total_usd),
            events: total_count,
        },
        daily: series,
        by_guard: guard_list,
        recent: recent_cut,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_estimate_event_maps_and_ignores() {
        let prices = default_prices();

        let allowed = json!({ "event": "pre_tool_use.allowed", "tool": "Bash" });
        assert_eq!(estimate_event(&allowed, &prices), None);

        let loaded = json!({ "event": "plugin.loaded" });
        assert_eq!(estimate_event(&loaded, &prices), None);

        let title_ev = json!({
            "event": "request.blocked",
            "kind": "title",
            "model": "claude-sonnet"
        });
        let title = estimate_event(&title_ev, &prices).unwrap();
        assert_eq!(title.guard, "blockTitleGeneration");
        assert_eq!(title.tokens, 600);
        let expected_usd = (600.0 * 3.0) / 1e6;
        assert!((title.usd - expected_usd).abs() < 1e-9);

        let logged_ev = json!({
            "event": "pre_tool_use.blocked",
            "tool": "WebFetch",
            "tokensSaved": 1234
        });
        let logged = estimate_event(&logged_ev, &prices).unwrap();
        assert_eq!(logged.tokens, 1234);

        let spill_ev = json!({
            "event": "tool.a2a_spilled",
            "originalChars": 4400,
            "newChars": 400
        });
        let spill = estimate_event(&spill_ev, &prices).unwrap();
        assert_eq!(spill.tokens, 1000);

        let downgrade_ev = json!({
            "event": "pre_tool_use.rewritten",
            "originalModel": "default(inherited)",
            "enforcedModel": "haiku"
        });
        let downgrade = estimate_event(&downgrade_ev, &prices).unwrap();
        assert_eq!(downgrade.tokens, 0);
        assert!(downgrade.usd > 0.0);
    }

    #[test]
    fn test_summarize_savings_range_and_series() {
        let now = parse_ts_to_ms("2026-11-28T12:00:00Z").unwrap();
        let events = vec![
            json!({
                "timestamp": "2026-11-27T10:00:00Z",
                "event": "request.blocked",
                "kind": "title"
            }),
            json!({
                "timestamp": "2026-11-28T10:00:00Z",
                "event": "request.blocked",
                "kind": "compaction"
            }),
            json!({
                "timestamp": "2026-01-01T10:00:00Z",
                "event": "request.blocked",
                "kind": "title"
            }),
            json!({
                "timestamp": "bad",
                "event": "request.blocked",
                "kind": "title"
            }),
        ];

        let s = summarize_savings(
            Path::new("/nonexistent"),
            "7d",
            Some(now),
            Some(events.clone()),
        );
        assert_eq!(s.daily.len(), 7);
        assert_eq!(s.totals.tokens, 8600);
        assert_eq!(s.totals.events, 2);
        assert_eq!(s.daily.last().unwrap().cumulative_tokens, 8600);
        assert_eq!(s.by_guard[0].guard, "skipCompactionLlm");
        assert_eq!(s.recent[0].guard, "skipCompactionLlm");

        let all = summarize_savings(
            Path::new("/nonexistent"),
            "all",
            Some(now),
            Some(events.clone()),
        );
        assert_eq!(all.totals.events, 3);
        assert_eq!(all.daily[0].date, "2026-01-01");

        let bogus = summarize_savings(
            Path::new("/nonexistent"),
            "bogus",
            Some(now),
            Some(vec![]),
        );
        assert_eq!(bogus.range, "30d");
    }
}
