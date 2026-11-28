//! Local Web Dashboard Server for agent-token-guard.
//! Port of src/web-server.mjs using Axum.

use crate::audit;
use crate::flags::{self, Flags};
use crate::integrations;
use crate::savings;
use crate::verify;
use axum::{
    extract::{Query, Request, State},
    http::{header, HeaderMap, HeaderValue, StatusCode},
    middleware::{self, Next},
    response::{IntoResponse, Response},
    routing::{get, post},
    Router,
};
use regex::Regex;
use serde::Deserialize;
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::sync::Arc;

#[derive(Debug, Clone)]
pub struct ServerConfig {
    pub flags_path: PathBuf,
    pub home: PathBuf,
    pub ui_dir: PathBuf,
    pub port: u16,
}

#[derive(Clone)]
pub struct AppState {
    pub cfg: ServerConfig,
}

fn json_response<T: serde::Serialize>(status: StatusCode, data: T) -> Response {
    let bytes = serde_json::to_vec(&data).unwrap_or_default();
    let mut res = Response::new(axum::body::Body::from(bytes));
    *res.status_mut() = status;
    res.headers_mut()
        .insert(header::CONTENT_TYPE, HeaderValue::from_static("application/json"));
    res.headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    res
}

fn is_valid_host(host: &str) -> bool {
    let re = Regex::new(r#"^(127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$"#).unwrap();
    re.is_match(host)
}

async fn security_middleware(req: Request, next: Next) -> Response {
    let host = req
        .headers()
        .get(header::HOST)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("");

    if !is_valid_host(host) {
        return json_response(
            StatusCode::FORBIDDEN,
            json!({ "ok": false, "error": "Localhost Host header required" }),
        );
    }

    if let Some(origin) = req.headers().get(header::ORIGIN).and_then(|v| v.to_str().ok()) {
        let expected = format!("http://{host}");
        if origin != expected {
            return json_response(
                StatusCode::FORBIDDEN,
                json!({ "ok": false, "error": "Cross-origin requests are not allowed" }),
            );
        }
    }

    next.run(req).await
}

async fn get_flags(State(state): State<Arc<AppState>>) -> Response {
    let (flags, warning) = flags::read_state(&state.cfg.flags_path);
    let descriptions = flags::descriptions();
    json_response(
        StatusCode::OK,
        json!({
            "flags": flags,
            "descriptions": descriptions,
            "warning": warning,
        }),
    )
}

async fn post_flags(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    body: axum::body::Bytes,
) -> Response {
    let content_type = headers
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("");
    if !content_type.starts_with("application/json") {
        return json_response(
            StatusCode::UNSUPPORTED_MEDIA_TYPE,
            json!({ "ok": false, "error": "application/json required" }),
        );
    }

    if body.len() > 16384 {
        return json_response(
            StatusCode::PAYLOAD_TOO_LARGE,
            json!({ "ok": false, "error": "Request body too large" }),
        );
    }

    let body_str = match std::str::from_utf8(&body) {
        Ok(s) => {
            if s.trim().is_empty() {
                "{}"
            } else {
                s
            }
        }
        Err(_) => {
            return json_response(
                StatusCode::BAD_REQUEST,
                json!({ "ok": false, "error": "Invalid UTF-8 in body" }),
            );
        }
    };

    let parsed: Flags = match serde_json::from_str(body_str) {
        Ok(Value::Object(map)) => map,
        Ok(_) => {
            return json_response(
                StatusCode::BAD_REQUEST,
                json!({ "ok": false, "error": "Flags must be a JSON object" }),
            );
        }
        Err(e) => {
            return json_response(
                StatusCode::BAD_REQUEST,
                json!({ "ok": false, "error": format!("{e}") }),
            );
        }
    };

    match flags::save(&parsed, &state.cfg.flags_path) {
        Ok(updated) => json_response(StatusCode::OK, json!({ "ok": true, "flags": updated })),
        Err(flags::SaveError::Busy) => json_response(
            StatusCode::CONFLICT,
            json!({ "ok": false, "error": flags::SaveError::Busy.to_string() }),
        ),
        Err(flags::SaveError::Invalid(err)) => {
            json_response(StatusCode::BAD_REQUEST, json!({ "ok": false, "error": err }))
        }
        Err(flags::SaveError::Io(err)) => json_response(
            StatusCode::INTERNAL_SERVER_ERROR,
            json!({ "ok": false, "error": err.to_string() }),
        ),
    }
}

async fn get_integrations(State(state): State<Arc<AppState>>) -> Response {
    let resp = integrations::get_integration_status(&state.cfg.home, &state.cfg.flags_path);
    json_response(StatusCode::OK, resp)
}

async fn get_events(State(state): State<Arc<AppState>>) -> Response {
    let events = integrations::read_guard_events(&state.cfg.home, None);
    json_response(StatusCode::OK, json!({ "events": events }))
}

#[derive(Deserialize)]
struct SavingsQuery {
    range: Option<String>,
}

async fn get_savings(
    State(state): State<Arc<AppState>>,
    Query(query): Query<SavingsQuery>,
) -> Response {
    let range = query.range.unwrap_or_else(|| "30d".into());
    let resp = savings::summarize_savings(&state.cfg.home, &range, None, None);
    json_response(StatusCode::OK, resp)
}

async fn get_report(State(state): State<Arc<AppState>>) -> Response {
    let flags_val = flags::load(&state.cfg.flags_path);
    let verification = verify::verify_installed_overrides(&state.cfg.home);
    let audit_data = audit::run_full_trace_audit(&state.cfg.home);
    json_response(
        StatusCode::OK,
        json!({
            "flags": flags_val,
            "verification": verification,
            "audit": audit_data,
        }),
    )
}

fn serve_file(path: &Path, head_only: bool) -> Response {
    let ext = path.extension().and_then(|e| e.to_str()).unwrap_or("");
    let mime = match ext {
        "html" => "text/html; charset=utf-8",
        "js" => "text/javascript",
        "css" => "text/css",
        "svg" => "image/svg+xml",
        "woff2" => "font/woff2",
        _ => "application/octet-stream",
    };

    let body = if head_only {
        axum::body::Body::empty()
    } else {
        match std::fs::read(path) {
            Ok(bytes) => axum::body::Body::from(bytes),
            Err(_) => {
                return (StatusCode::NOT_FOUND, "File not found").into_response();
            }
        }
    };

    let mut res = Response::new(body);
    *res.status_mut() = StatusCode::OK;
    res.headers_mut()
        .insert(header::CONTENT_TYPE, HeaderValue::from_static(mime));
    res.headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-cache"));
    res.headers_mut().insert(
        header::HeaderName::from_static("x-content-type-options"),
        HeaderValue::from_static("nosniff"),
    );
    res
}

async fn fallback_handler(
    State(state): State<Arc<AppState>>,
    method: axum::http::Method,
    uri: axum::http::Uri,
) -> Response {
    let path = uri.path();
    if path.starts_with("/api/") {
        return json_response(
            StatusCode::METHOD_NOT_ALLOWED,
            json!({ "error": "Unsupported API method or route" }),
        );
    }

    if method != axum::http::Method::GET && method != axum::http::Method::HEAD {
        return json_response(
            StatusCode::METHOD_NOT_ALLOWED,
            json!({ "error": "Method not allowed" }),
        );
    }

    // Path traversal check
    let rel_path = path.trim_start_matches('/');
    for comp in Path::new(rel_path).components() {
        if matches!(comp, std::path::Component::ParentDir) {
            return json_response(StatusCode::FORBIDDEN, json!({ "error": "Invalid path" }));
        }
    }

    let target_name = if rel_path.is_empty() {
        "index.html"
    } else {
        rel_path
    };
    let target = state.cfg.ui_dir.join(target_name);

    if target.is_file() {
        return serve_file(&target, method == axum::http::Method::HEAD);
    }

    // SPA fallback: serve index.html if it exists
    let index_file = state.cfg.ui_dir.join("index.html");
    if index_file.is_file() {
        return serve_file(&index_file, method == axum::http::Method::HEAD);
    }

    // Fallback setup html if visiting root or index.html
    if path == "/" || path == "/index.html" {
        let setup_html = "<!doctype html><html><head><title>Token Guard setup</title></head><body><h1>Build the dashboard</h1><p>Run <code>npm run build</code> from the agent-token-guard repository, then reload this page.</p></body></html>";
        let body = if method == axum::http::Method::HEAD {
            axum::body::Body::empty()
        } else {
            axum::body::Body::from(setup_html)
        };
        let mut res = Response::new(body);
        *res.status_mut() = StatusCode::OK;
        res.headers_mut().insert(
            header::CONTENT_TYPE,
            HeaderValue::from_static("text/html; charset=utf-8"),
        );
        return res;
    }

    json_response(StatusCode::NOT_FOUND, json!({ "error": "not_found" }))
}

pub fn build_router(cfg: ServerConfig) -> Router {
    let state = Arc::new(AppState { cfg });

    Router::new()
        .route("/api/flags", get(get_flags).post(post_flags))
        .route("/api/integrations", get(get_integrations))
        .route("/api/events", get(get_events))
        .route("/api/savings", get(get_savings))
        .route("/api/report", get(get_report))
        .fallback(fallback_handler)
        .layer(middleware::from_fn(security_middleware))
        .with_state(state)
}

/// Starts the Token Guard dashboard server on a background runtime thread.
/// Binds to 127.0.0.1:port (port 0 selects an available port).
pub fn serve(cfg: ServerConfig) -> std::io::Result<std::net::SocketAddr> {
    let std_listener = std::net::TcpListener::bind(format!("127.0.0.1:{}", cfg.port))?;
    let addr = std_listener.local_addr()?;
    std_listener.set_nonblocking(true)?;

    std::thread::spawn(move || {
        let rt = match tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
        {
            Ok(rt) => rt,
            Err(e) => {
                eprintln!("Failed to create tokio runtime: {e}");
                return;
            }
        };

        rt.block_on(async move {
            let tokio_listener = match tokio::net::TcpListener::from_std(std_listener) {
                Ok(l) => l,
                Err(e) => {
                    eprintln!("Failed to convert std TcpListener: {e}");
                    return;
                }
            };
            let app = build_router(cfg);
            if let Err(e) = axum::serve(tokio_listener, app).await {
                eprintln!("Server error: {e}");
            }
        });
    });

    Ok(addr)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn setup_test_env() -> (PathBuf, ServerConfig) {
        let dir = std::env::temp_dir().join(format!("tg-srv-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        let home = dir.join("home");
        let flags_path = dir.join("flags.json");
        let ui_dir = dir.join("ui");

        fs::create_dir_all(&home).unwrap();
        fs::create_dir_all(&ui_dir).unwrap();

        let cfg = ServerConfig {
            flags_path,
            home,
            ui_dir,
            port: 0,
        };
        (dir, cfg)
    }

    #[tokio::test]
    async fn test_routes_end_to_end() {
        let (dir, cfg) = setup_test_env();
        fs::write(cfg.ui_dir.join("index.html"), "<html><body>UI</body></html>").unwrap();
        fs::write(cfg.ui_dir.join("style.css"), "body { color: red; }").unwrap();

        let addr = serve(cfg.clone()).unwrap();
        let client = reqwest::Client::new();
        let base = format!("http://{}", addr);

        // 1. GET /api/flags
        let resp = client
            .get(format!("{base}/api/flags"))
            .header("Host", addr.to_string())
            .send()
            .await
            .unwrap();
        assert_eq!(resp.status(), 200);
        let flags_data: Value = resp.json().await.unwrap();
        assert!(flags_data.get("flags").is_some());
        assert!(flags_data.get("descriptions").is_some());

        // 2. POST /api/flags - Valid
        let post_resp = client
            .post(format!("{base}/api/flags"))
            .header("Host", addr.to_string())
            .header("Content-Type", "application/json")
            .json(&json!({ "blockTitleGeneration": false }))
            .send()
            .await
            .unwrap();
        assert_eq!(post_resp.status(), 200);
        let post_data: Value = post_resp.json().await.unwrap();
        assert_eq!(post_data["ok"], true);
        assert_eq!(post_data["flags"]["blockTitleGeneration"], false);

        // 3. POST /api/flags - Non JSON
        let non_json = client
            .post(format!("{base}/api/flags"))
            .header("Host", addr.to_string())
            .header("Content-Type", "text/plain")
            .body("not json")
            .send()
            .await
            .unwrap();
        assert_eq!(non_json.status(), 415);

        // 4. POST /api/flags - Invalid Flag
        let invalid_flag = client
            .post(format!("{base}/api/flags"))
            .header("Host", addr.to_string())
            .header("Content-Type", "application/json")
            .body(r#"{"unknownFlag": 123}"#)
            .send()
            .await
            .unwrap();
        assert_eq!(invalid_flag.status(), 400);

        // 5. POST /api/flags - Body too large (>16KB)
        let large_payload = "a".repeat(17000);
        let too_large = client
            .post(format!("{base}/api/flags"))
            .header("Host", addr.to_string())
            .header("Content-Type", "application/json")
            .body(large_payload)
            .send()
            .await
            .unwrap();
        assert_eq!(too_large.status(), 413);

        // 6. GET /api/integrations
        let int_resp = client
            .get(format!("{base}/api/integrations"))
            .header("Host", addr.to_string())
            .send()
            .await
            .unwrap();
        assert_eq!(int_resp.status(), 200);
        let int_data: Value = int_resp.json().await.unwrap();
        assert!(int_data.get("integrations").is_some());

        // 7. GET /api/events
        let ev_resp = client
            .get(format!("{base}/api/events"))
            .header("Host", addr.to_string())
            .send()
            .await
            .unwrap();
        assert_eq!(ev_resp.status(), 200);
        let ev_data: Value = ev_resp.json().await.unwrap();
        assert!(ev_data.get("events").is_some());

        // 8. GET /api/savings
        let sav_resp = client
            .get(format!("{base}/api/savings?range=7d"))
            .header("Host", addr.to_string())
            .send()
            .await
            .unwrap();
        assert_eq!(sav_resp.status(), 200);
        let sav_data: Value = sav_resp.json().await.unwrap();
        assert_eq!(sav_data["range"], "7d");

        // 9. GET /api/report
        let rep_resp = client
            .get(format!("{base}/api/report"))
            .header("Host", addr.to_string())
            .send()
            .await
            .unwrap();
        assert_eq!(rep_resp.status(), 200);
        let rep_data: Value = rep_resp.json().await.unwrap();
        assert!(rep_data.get("flags").is_some());
        assert!(rep_data.get("verification").is_some());
        assert!(rep_data.get("audit").is_some());

        // 10. Security checks - Invalid Host
        let bad_host = client
            .get(format!("{base}/api/flags"))
            .header("Host", "attacker.com")
            .send()
            .await
            .unwrap();
        assert_eq!(bad_host.status(), 403);

        // 11. Security checks - Foreign Origin
        let bad_origin = client
            .get(format!("{base}/api/flags"))
            .header("Host", addr.to_string())
            .header("Origin", "http://evil.com")
            .send()
            .await
            .unwrap();
        assert_eq!(bad_origin.status(), 403);

        // 12. Security checks - Valid Origin
        let good_origin = client
            .get(format!("{base}/api/flags"))
            .header("Host", addr.to_string())
            .header("Origin", format!("http://{}", addr))
            .send()
            .await
            .unwrap();
        assert_eq!(good_origin.status(), 200);

        // 13. Static files & SPA fallback
        let css_resp = client
            .get(format!("{base}/style.css"))
            .header("Host", addr.to_string())
            .send()
            .await
            .unwrap();
        assert_eq!(css_resp.status(), 200);
        assert_eq!(css_resp.headers().get("content-type").unwrap(), "text/css");

        let spa_resp = client
            .get(format!("{base}/some/nested/client/route"))
            .header("Host", addr.to_string())
            .send()
            .await
            .unwrap();
        assert_eq!(spa_resp.status(), 200);
        assert!(spa_resp.text().await.unwrap().contains("UI"));

        // 14. 405 on unsupported API route
        let unsupported_api = client
            .get(format!("{base}/api/unsupported"))
            .header("Host", addr.to_string())
            .send()
            .await
            .unwrap();
        assert_eq!(unsupported_api.status(), 405);

        let _ = fs::remove_dir_all(&dir);
    }
}
