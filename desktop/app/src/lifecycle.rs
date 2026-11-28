//! Guards are ON while the app runs and OFF when it quits.
//!
//! The settings file (~/.config/opencode/token-guard-flags.json) is what every
//! hook reads on each call, so "on/off" is just which booleans are stored there.
//!
//! - Launch: apply the user's saved profile (their last in-app settings,
//!   defaults on first run).
//! - Quit:   remember the current settings as the profile, then switch every
//!   guard off. Numeric limits are left as-is; they have no effect while their
//!   switches are off.
//!
//! A session marker records that guards were switched on by the app. If the app
//! is killed (crash, kill -9) the marker survives, and the next launch reports it.

use serde_json::{json, Value};
use std::fs;
use std::path::{Path, PathBuf};
use token_guard_core::flags::{self, Flags, TOGGLE_KEYS};

pub struct Lifecycle {
    pub flags_path: PathBuf,
    state_dir: PathBuf,
}

impl Lifecycle {
    pub fn new(flags_path: PathBuf, state_dir: PathBuf) -> Self {
        Self { flags_path, state_dir }
    }

    fn profile_path(&self) -> PathBuf {
        self.state_dir.join("profile.json")
    }

    fn marker_path(&self) -> PathBuf {
        self.state_dir.join("session.json")
    }

    /// Returns true when the previous session ended without a clean quit.
    pub fn start(&self) -> Result<bool, String> {
        fs::create_dir_all(&self.state_dir).map_err(|e| e.to_string())?;
        let unclean = self.marker_path().exists();
        let profile = read_obj(&self.profile_path()).unwrap_or_else(|| {
            let mut p = flags::load(&self.flags_path);
            for k in TOGGLE_KEYS {
                p.insert(k.into(), flags::defaults()[k].clone());
            }
            p
        });
        // Only known, valid keys go back into the shared file.
        let mut apply = Flags::new();
        for (k, v) in profile {
            let mut one = Flags::new();
            one.insert(k.clone(), v.clone());
            if flags::validate(&one).is_ok() {
                apply.insert(k, v);
            }
        }
        save_retry(&apply, &self.flags_path)?;
        fs::write(
            self.marker_path(),
            json!({ "pid": std::process::id() }).to_string(),
        )
        .map_err(|e| e.to_string())?;
        Ok(unclean)
    }

    pub fn stop(&self) -> Result<(), String> {
        let current = flags::load(&self.flags_path);
        let _ = fs::create_dir_all(&self.state_dir);
        let _ = fs::write(
            self.profile_path(),
            serde_json::to_string_pretty(&Value::Object(current)).unwrap(),
        );
        let mut off = Flags::new();
        for k in TOGGLE_KEYS {
            off.insert(k.into(), Value::Bool(false));
        }
        save_retry(&off, &self.flags_path)?;
        let _ = fs::remove_file(self.marker_path());
        Ok(())
    }
}

fn read_obj(path: &Path) -> Option<Flags> {
    match serde_json::from_str(&fs::read_to_string(path).ok()?).ok()? {
        Value::Object(m) => Some(m),
        _ => None,
    }
}

/// The settings file is shared with the dashboard and CLI; retry briefly if
/// another writer holds the lock.
fn save_retry(partial: &Flags, path: &Path) -> Result<(), String> {
    for _ in 0..20 {
        match flags::save(partial, path) {
            Ok(_) => return Ok(()),
            Err(flags::SaveError::Busy) => {
                std::thread::sleep(std::time::Duration::from_millis(50))
            }
            Err(e) => return Err(e.to_string()),
        }
    }
    Err("settings file stayed locked".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tmp(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("tg-life-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&d);
        d
    }

    #[test]
    fn on_at_start_off_at_stop_and_profile_remembered() {
        let d = tmp("cycle");
        let lc = Lifecycle::new(d.join("flags.json"), d.join("state"));
        assert!(!lc.start().unwrap());
        let f = flags::load(&lc.flags_path);
        assert_eq!(f["blockTitleGeneration"], json!(true));

        // user tweaks a guard while running
        let mut p = Flags::new();
        p.insert("skipCompactionLlm".into(), json!(true));
        p.insert("blockBuiltInWebFetch".into(), json!(false));
        flags::save(&p, &lc.flags_path).unwrap();

        lc.stop().unwrap();
        let f = flags::load(&lc.flags_path);
        for k in TOGGLE_KEYS {
            assert_eq!(f[k], json!(false), "{k} off after quit");
        }

        // next launch restores the tweaks, not the defaults
        assert!(!lc.start().unwrap());
        let f = flags::load(&lc.flags_path);
        assert_eq!(f["skipCompactionLlm"], json!(true));
        assert_eq!(f["blockBuiltInWebFetch"], json!(false));
        assert_eq!(f["blockTitleGeneration"], json!(true));
        let _ = fs::remove_dir_all(&d);
    }

    #[test]
    fn detects_unclean_previous_session() {
        let d = tmp("crash");
        let lc = Lifecycle::new(d.join("flags.json"), d.join("state"));
        lc.start().unwrap();
        // no stop() - simulates a crash
        assert!(lc.start().unwrap());
        let _ = fs::remove_dir_all(&d);
    }
}
