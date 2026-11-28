//! Port of src/flags.mjs: the shared settings file every hook re-reads on each call.

use serde_json::{json, Map, Value};
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};

pub type Flags = Map<String, Value>;

pub fn default_flags_path() -> PathBuf {
    if let Ok(p) = std::env::var("TOKEN_GUARD_FLAGS_PATH") {
        return PathBuf::from(p);
    }
    home().join(".config/opencode/token-guard-flags.json")
}

pub fn home() -> PathBuf {
    std::env::var_os("HOME").map(PathBuf::from).unwrap_or_else(|| PathBuf::from("/"))
}

pub fn defaults() -> Flags {
    let v = json!({
        "blockTitleGeneration": true,
        "skipCompactionLlm": false,
        "stripSilentTurnReminders": true,
        "clampMaxOutputTokens": true,
        "maxOutputTokens": 16384,
        "autoSpillA2aMessages": true,
        "maxA2aChars": 900,
        "maxA2aLines": 12,
        "clampReasoningEffort": true,
        "enforcedSubagentModel": "haiku",
        "maxSubagentTurns": 12,
        "blockTranscriptPulls": true,
        "blockBuiltInWebFetch": true,
    });
    v.as_object().cloned().unwrap()
}

/// Every boolean guard. Setting all of these false makes every hook a no-op.
pub const TOGGLE_KEYS: [&str; 8] = [
    "blockTitleGeneration",
    "skipCompactionLlm",
    "stripSilentTurnReminders",
    "clampMaxOutputTokens",
    "autoSpillA2aMessages",
    "clampReasoningEffort",
    "blockTranscriptPulls",
    "blockBuiltInWebFetch",
];

pub fn descriptions() -> Map<String, Value> {
    json!({
        "blockTitleGeneration": "Short-circuit session title generation LLM calls (0 tokens sent)",
        "skipCompactionLlm": "Short-circuit automatic LLM compaction summaries with a static checkpoint note",
        "stripSilentTurnReminders": "Strip mid-turn 'The user hasn't heard from you in a while...' system reminders",
        "clampMaxOutputTokens": "Enforce per-turn output token ceiling (maxOutputTokens: 16,384 instead of 128,000)",
        "autoSpillA2aMessages": "Auto-spill oversized traycer_send_message (>900 chars or >12 lines) to disk and rewrite inline reply to <=5 lines",
        "clampReasoningEffort": "Clamp child agent reasoningEffort (max/high -> medium) and rewrite default/Opus Claude Code subagents to Haiku",
        "blockTranscriptPulls": "Block full peer transcript dumps via traycer_get_transcript",
        "blockBuiltInWebFetch": "Block Claude Code built-in WebFetch (which spawns a hidden Haiku summarization call)",
    })
    .as_object()
    .cloned()
    .unwrap()
}

fn range(key: &str) -> Option<(i64, i64)> {
    match key {
        "maxOutputTokens" => Some((256, 262144)),
        "maxA2aChars" => Some((100, 100000)),
        "maxA2aLines" => Some((1, 1000)),
        "maxSubagentTurns" => Some((1, 1000)),
        _ => None,
    }
}

pub fn validate(partial: &Flags) -> Result<(), String> {
    let d = defaults();
    for (k, v) in partial {
        let Some(def) = d.get(k) else {
            return Err(format!("Unknown flag: {k}"));
        };
        if def.is_boolean() && !v.is_boolean() {
            return Err(format!("{k} must be a boolean"));
        }
        if let Some((lo, hi)) = range(k) {
            match v.as_i64() {
                Some(n) if v.is_i64() && (lo..=hi).contains(&n) => {}
                _ => return Err(format!("{k} must be an integer from {lo} to {hi}")),
            }
        }
        if k == "enforcedSubagentModel"
            && !matches!(v.as_str(), Some("haiku" | "sonnet" | "opus"))
        {
            return Err("enforcedSubagentModel must be haiku, sonnet, or opus".into());
        }
    }
    Ok(())
}

/// Returns (flags, warning) exactly like readFlagState in flags.mjs.
pub fn read_state(path: &Path) -> (Flags, Option<String>) {
    let mut flags = defaults();
    let Ok(raw) = fs::read_to_string(path) else {
        return (flags, None);
    };
    let Ok(Value::Object(obj)) = serde_json::from_str::<Value>(&raw) else {
        return (flags, Some("Policy file could not be read. Default values are shown.".into()));
    };
    let mut rejected = false;
    for (k, v) in obj {
        let mut one = Map::new();
        one.insert(k.clone(), v.clone());
        if validate(&one).is_ok() {
            flags.insert(k, v);
        } else {
            rejected = true;
        }
    }
    let warning = rejected.then(|| {
        "Invalid or unknown stored policy values were ignored; defaults are shown for invalid values."
            .to_string()
    });
    (flags, warning)
}

pub fn load(path: &Path) -> Flags {
    read_state(path).0
}

#[derive(Debug)]
pub enum SaveError {
    Invalid(String),
    Busy,
    Io(std::io::Error),
}

impl std::fmt::Display for SaveError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            SaveError::Invalid(m) => write!(f, "{m}"),
            SaveError::Busy => write!(f, "Policy is being updated by another process. Retry the save; remove a stale .lock file only after confirming its writer stopped."),
            SaveError::Io(e) => write!(f, "{e}"),
        }
    }
}

/// Merge `partial` into the stored flags with the same lock + atomic-rename
/// protocol as saveFlags in flags.mjs, so Node and Rust writers never clobber each other.
pub fn save(partial: &Flags, path: &Path) -> Result<Flags, SaveError> {
    validate(partial).map_err(SaveError::Invalid)?;
    if let Some(dir) = path.parent() {
        fs::create_dir_all(dir).map_err(SaveError::Io)?;
    }
    let lock = path.with_extension("json.lock");
    let lock = if path.extension().is_some_and(|e| e == "json") {
        lock
    } else {
        PathBuf::from(format!("{}.lock", path.display()))
    };
    let mut lf = match OpenOptions::new().write(true).create_new(true).open(&lock) {
        Ok(f) => f,
        Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => return Err(SaveError::Busy),
        Err(e) => return Err(SaveError::Io(e)),
    };
    let _ = write!(lf, "{}", std::process::id());
    let tmp = PathBuf::from(format!(
        "{}.{}.{}.tmp",
        path.display(),
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0)
    ));
    let result = (|| {
        let mut updated = load(path);
        for (k, v) in partial {
            updated.insert(k.clone(), v.clone());
        }
        validate(&updated).map_err(SaveError::Invalid)?;
        let body = serde_json::to_string_pretty(&Value::Object(updated.clone())).unwrap() + "\n";
        write_private(&tmp, body.as_bytes()).map_err(SaveError::Io)?;
        fs::rename(&tmp, path).map_err(SaveError::Io)?;
        Ok(updated)
    })();
    let _ = fs::remove_file(&tmp);
    let _ = fs::remove_file(&lock);
    result
}

fn write_private(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    let mut o = OpenOptions::new();
    o.write(true).create(true).truncate(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        o.mode(0o600);
    }
    o.open(path)?.write_all(bytes)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn save_merges_validates_and_round_trips() {
        let dir = std::env::temp_dir().join(format!("tg-flags-{}", std::process::id()));
        let path = dir.join("flags.json");
        let _ = fs::remove_dir_all(&dir);
        let mut p = Flags::new();
        p.insert("blockTitleGeneration".into(), json!(false));
        let out = save(&p, &path).unwrap();
        assert_eq!(out["blockTitleGeneration"], json!(false));
        assert_eq!(load(&path)["maxOutputTokens"], json!(16384));
        let mut bad = Flags::new();
        bad.insert("maxOutputTokens".into(), json!(1));
        assert!(matches!(save(&bad, &path), Err(SaveError::Invalid(_))));
        assert!(!path.with_extension("json.lock").exists());
        let _ = fs::remove_dir_all(&dir);
    }
}
