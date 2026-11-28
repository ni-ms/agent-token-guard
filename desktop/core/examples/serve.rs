//! Example binary to run the Token Guard dashboard server.
//! Usage: cargo run -p token-guard-core --example serve -- [port] [ui_dist_dir]

use std::env;
use std::path::PathBuf;
use token_guard_core::server::{serve, ServerConfig};

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let args: Vec<String> = env::args().collect();
    let port: u16 = args.get(1).and_then(|s| s.parse().ok()).unwrap_or(4320);
    let ui_dir = args
        .get(2)
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from("../ui/dist"));

    let home = token_guard_core::flags::home();
    let flags_path = token_guard_core::flags::default_flags_path();

    let cfg = ServerConfig {
        flags_path,
        home,
        ui_dir,
        port,
    };

    let addr = serve(cfg)?;
    println!("Token Guard dashboard running on http://{addr}");

    // Keep the main thread alive while background runtime serves requests
    loop {
        std::thread::park();
    }
}
