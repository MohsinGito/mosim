//! HTTP + WebSocket server.

use std::future::Future;
use std::path::PathBuf;
use std::sync::Arc;

use anyhow::Context as _;
use axum::extract::DefaultBodyLimit;
use axum::extract::ws::WebSocketUpgrade;
use axum::extract::{Path as UrlPath, Query, Request, State};
use axum::http::{HeaderMap, HeaderValue, Method, StatusCode, header};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post, put};
use axum::{Json, Router};
use futures_util::StreamExt as _;
use serde::Deserialize;
use tokio::io::AsyncWriteExt as _;
use tokio::net::TcpListener;
use tower::ServiceExt as _;
use tower_http::cors::{AllowOrigin, CorsLayer};
use tower_http::services::{ServeDir, ServeFile};
use tower_http::trace::TraceLayer;
use tracing::info;

use crate::Config;
use crate::api::HealthResponse;
use crate::daemon::Daemon;

/// Origin of the packaged desktop renderer (served from the `app://` protocol).
pub const DESKTOP_ORIGIN: &str = "app://mosim";

#[derive(Debug, Clone, Default)]
pub struct ServerOptions {
    /// Directory with the built web UI. When set, it is served at `/` with an SPA fallback.
    pub static_dir: Option<PathBuf>,
}

/// Builds the app router. Exposed separately from [`serve`] so tests can drive it directly.
pub fn router(daemon: Arc<Daemon>, options: &ServerOptions) -> Router {
    let api = Router::new()
        .route("/health", get(health))
        .route("/ws", get(ws_upgrade))
        .route("/rpc", post(rpc_http))
        .route("/link", get(link_upgrade))
        .route("/f/{project}/{*path}", get(project_file))
        .route("/fp/{project}/{*path}", get(project_preview))
        .route("/ft/{token}/{project}/{*path}", get(project_file_at))
        .route("/demo/{demo}/{*path}", get(demo_file))
        .route(
            "/studio-derive/{key}/{kind}",
            post(studio_derive).layer(DefaultBodyLimit::max(MAX_EXPORT_BATCH)),
        )
        .route(
            "/studio-cache/{key}/{file}",
            get(studio_cache_get)
                .put(studio_cache_put)
                .layer(DefaultBodyLimit::max(MAX_CACHE_FILE)),
        )
        .route(
            "/upload/{project}",
            put(upload).layer(DefaultBodyLimit::disable()),
        )
        .route(
            "/studio-import/{project}",
            put(studio_import).layer(DefaultBodyLimit::disable()),
        )
        .route(
            "/studio-export/{project}/{job}",
            post(studio_export_chunks).layer(DefaultBodyLimit::max(MAX_EXPORT_BATCH)),
        )
        .route(
            "/studio-export/{project}/{job}/loudness",
            post(studio_export_loudness).layer(DefaultBodyLimit::disable()),
        )
        .route(
            "/remote/project",
            post(remote_project).layer(DefaultBodyLimit::disable()),
        )
        .route(
            "/remote/artifact/{project}/{target}/{build}",
            get(remote_artifact),
        )
        .route(
            "/attach/{project}",
            put(attach).layer(DefaultBodyLimit::max(MAX_ATTACH)),
        )
        .with_state(daemon);

    let app = match &options.static_dir {
        Some(dir) => api
            .fallback_service(ServeDir::new(dir).fallback(ServeFile::new(dir.join("index.html")))),
        None => api,
    };

    app.layer(cors()).layer(TraceLayer::new_for_http())
}

/// Binds to `config.addr()` and serves until `shutdown` resolves.
pub async fn serve(
    config: &Config,
    options: ServerOptions,
    shutdown: impl Future<Output = ()> + Send + 'static,
) -> anyhow::Result<()> {
    std::fs::create_dir_all(&config.data_dir)
        .with_context(|| format!("failed to create data dir {}", config.data_dir.display()))?;

    let listener = TcpListener::bind(config.addr())
        .await
        .with_context(|| format!("failed to bind {}", config.addr()))?;
    let addr = listener.local_addr()?;
    info!(%addr, data_dir = %config.data_dir.display(), "mosim core listening");
    if let Some(dir) = &options.static_dir {
        info!(dir = %dir.display(), "serving web UI");
    }

    // The port actually bound (`MOSIM_PORT=0` picks one): device builds reach it by `adb reverse`.
    let mut bound = config.clone();
    bound.port = addr.port();
    let daemon = Daemon::new(bound);
    let owns_file = claim_daemon_file(config, addr, options.static_dir.is_some());
    let result = axum::serve(listener, router(std::sync::Arc::clone(&daemon), &options))
        .with_graceful_shutdown(shutdown)
        .await;
    daemon.shutdown();
    if owns_file {
        let _ = std::fs::remove_file(DaemonFile::path(&config.data_dir));
    }
    result?;
    Ok(())
}

async fn health() -> Json<HealthResponse> {
    Json(HealthResponse::ok())
}

#[derive(Debug, Deserialize)]
struct TokenQuery {
    token: Option<String>,
}

/// Constant-time comparison, so the token can't be guessed byte by byte from timing.
fn token_matches(expected: &str, given: &str) -> bool {
    expected.len() == given.len()
        && expected
            .bytes()
            .zip(given.bytes())
            .fold(0u8, |acc, (a, b)| acc | (a ^ b))
            == 0
}

fn authorized(daemon: &Daemon, query: &TokenQuery) -> bool {
    match &daemon.config.token {
        None => true,
        Some(expected) => query
            .token
            .as_deref()
            .is_some_and(|t| token_matches(expected, t)),
    }
}

async fn ws_upgrade(
    State(daemon): State<Arc<Daemon>>,
    Query(query): Query<TokenQuery>,
    headers: HeaderMap,
    ws: WebSocketUpgrade,
) -> Response {
    if !ws_origin_allowed(&headers) || !authorized(&daemon, &query) {
        return StatusCode::FORBIDDEN.into_response();
    }
    ws.on_upgrade(move |socket| crate::ws::serve_socket(daemon, socket))
}

/// `POST /rpc` with `{method, params}`: one RPC over plain HTTP, for the CLI talking to the
/// running daemon (doc 11). Same origin and token rules as `/ws`; the token can also come as
/// `Authorization: Bearer <token>`.
async fn rpc_http(
    State(daemon): State<Arc<Daemon>>,
    Query(mut query): Query<TokenQuery>,
    headers: HeaderMap,
    Json(body): Json<serde_json::Value>,
) -> Response {
    if query.token.is_none() {
        query.token = headers
            .get(header::AUTHORIZATION)
            .and_then(|v| v.to_str().ok())
            .and_then(|v| v.strip_prefix("Bearer "))
            .map(str::to_owned);
    }
    if !ws_origin_allowed(&headers) || !authorized(&daemon, &query) {
        return StatusCode::FORBIDDEN.into_response();
    }
    let method = body
        .get("method")
        .and_then(serde_json::Value::as_str)
        .unwrap_or("");
    let params = body
        .get("params")
        .cloned()
        .unwrap_or_else(|| serde_json::json!({}));
    if crate::rpc::UI_ONLY.contains(&method) {
        return Json(serde_json::json!({ "err": crate::api::RpcError {
            code: crate::api::RpcErrorCode::Invalid,
            message: format!("{method} is the user's: only Mosim's window can call it"),
        } }))
        .into_response();
    }
    let request: Result<crate::rpc::Request, _> =
        serde_json::from_value(serde_json::json!({ "method": method, "params": params }));
    let result = match request {
        Ok(request) => daemon.dispatch(request).await,
        Err(err) => Err(crate::api::RpcError {
            code: crate::api::RpcErrorCode::BadRequest,
            message: if crate::rpc::METHODS.contains(&method) {
                format!("bad params for {method}: {err}")
            } else {
                format!("unknown method {method}")
            },
        }),
    };
    match result {
        Ok(ok) => Json(serde_json::json!({ "ok": ok })).into_response(),
        Err(err) => Json(serde_json::json!({ "err": err })).into_response(),
    }
}

/// `~/.mosim/daemon.json`: how the CLI finds the running daemon (doc 11).
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, Deserialize)]
pub struct DaemonFile {
    pub pid: u32,
    pub url: String,
    pub token: Option<String>,
    pub version: String,
    /// Whether it serves the web UI (browser mode).
    pub web: bool,
}

impl DaemonFile {
    #[must_use]
    pub fn path(data_dir: &std::path::Path) -> PathBuf {
        data_dir.join("daemon.json")
    }

    /// The running daemon's file, if its process is alive.
    #[must_use]
    pub fn read(data_dir: &std::path::Path) -> Option<Self> {
        let file: Self = mosim_project::fsutil::read_json(&Self::path(data_dir)).ok()?;
        pid_alive(file.pid).then_some(file)
    }
}

fn pid_alive(pid: u32) -> bool {
    #[cfg(unix)]
    {
        std::process::Command::new("kill")
            .args(["-0", &pid.to_string()])
            .stderr(std::process::Stdio::null())
            .status()
            .is_ok_and(|s| s.success())
    }
    #[cfg(not(unix))]
    {
        std::process::Command::new("tasklist")
            .args(["/FI", &format!("PID eq {pid}"), "/NH"])
            .output()
            .is_ok_and(|o| String::from_utf8_lossy(&o.stdout).contains(&pid.to_string()))
    }
}

/// Writes `daemon.json` unless another live daemon owns it. Returns whether this one does.
fn claim_daemon_file(config: &Config, addr: std::net::SocketAddr, web: bool) -> bool {
    if let Some(other) = DaemonFile::read(&config.data_dir)
        && other.pid != std::process::id()
    {
        return false;
    }
    let host = if addr.ip().is_unspecified() {
        "127.0.0.1".to_owned()
    } else {
        addr.ip().to_string()
    };
    let file = DaemonFile {
        pid: std::process::id(),
        url: format!("http://{host}:{}", addr.port()),
        token: config.token.clone(),
        version: crate::VERSION.to_owned(),
        web,
    };
    let path = DaemonFile::path(&config.data_dir);
    if mosim_project::fsutil::write_json(&path, &file).is_err() {
        return false;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt as _;
        let _ = std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600));
    }
    true
}

#[derive(Debug, Deserialize)]
struct LinkQuery {
    project: String,
    session: Option<String>,
    token: Option<String>,
}

/// `GET /link?project=<id>&session=<name>&token=<t>`: the live link from a running game (doc 04).
async fn link_upgrade(
    State(daemon): State<Arc<Daemon>>,
    Query(query): Query<LinkQuery>,
    headers: HeaderMap,
    ws: WebSocketUpgrade,
) -> Response {
    let token = TokenQuery {
        token: query.token.clone(),
    };
    if !ws_origin_allowed(&headers) {
        return StatusCode::FORBIDDEN.into_response();
    }
    let Ok(handle) = daemon.project(&query.project) else {
        return StatusCode::NOT_FOUND.into_response();
    };
    // A device build's link carries the project's device token: it opens this socket for this
    // project and nothing else (doc 16).
    let device_token = || {
        let expected = mosim_build::devices::link_token(&handle.project());
        query
            .token
            .as_deref()
            .is_some_and(|t| token_matches(&expected, t))
    };
    if !authorized(&daemon, &token) && !device_token() {
        return StatusCode::FORBIDDEN.into_response();
    }
    let session = query
        .session
        .filter(|s| !s.is_empty() && s.len() <= 64)
        .unwrap_or_else(|| "game".to_owned());
    // Screenshots from Play come in one message (Studio captures).
    ws.max_message_size(32 << 20)
        .on_upgrade(move |socket| crate::daemon::link::serve(daemon, handle, session, socket))
}

/// `GET /f/<project>/<path>`: a file from an open project (assets for thumbnails and previews),
/// with range requests and caching headers.
async fn project_file(
    State(daemon): State<Arc<Daemon>>,
    UrlPath((project, path)): UrlPath<(String, String)>,
    Query(query): Query<TokenQuery>,
    request: Request,
) -> Response {
    serve_project_file(daemon, project, path, query, request, false).await
}

/// `GET /fp/<project>/<path>`: a small preview of a project picture, for tiles that show many
/// (made once and kept in `.mosim/local/cache/previews/`); the picture itself when it's small
/// or not a PNG or WebP.
async fn project_preview(
    State(daemon): State<Arc<Daemon>>,
    UrlPath((project, path)): UrlPath<(String, String)>,
    Query(query): Query<TokenQuery>,
    request: Request,
) -> Response {
    serve_project_file(daemon, project, path, query, request, true).await
}

async fn serve_project_file(
    daemon: Arc<Daemon>,
    project: String,
    path: String,
    query: TokenQuery,
    request: Request,
    preview: bool,
) -> Response {
    if !authorized(&daemon, &query) {
        return StatusCode::FORBIDDEN.into_response();
    }
    let Ok(handle) = daemon.project(&project) else {
        return StatusCode::NOT_FOUND.into_response();
    };
    let Ok(file) = handle.project().resolve(&path) else {
        return StatusCode::FORBIDDEN.into_response();
    };
    // `.mosim/local` is private, except capture shots, Scenario play check shots, `show`
    // pictures, UI thumbnails (PNGs) and the frames of retention quit strips.
    let ext = std::path::Path::new(&path)
        .extension()
        .and_then(|e| e.to_str())
        .map(str::to_ascii_lowercase);
    let shot = match ext.as_deref() {
        Some("png") => {
            path.starts_with(".mosim/local/shots/")
                || path.starts_with(".mosim/local/scenarios/")
                || path.starts_with(".mosim/local/show/")
                || path.starts_with(".mosim/local/cache/thumbs/")
        }
        Some("jpg") => path.starts_with(".mosim/local/retention/strips/"),
        _ => false,
    };
    if (path.starts_with(".mosim/local") && !shot) || !file.is_file() {
        return StatusCode::NOT_FOUND.into_response();
    }
    let file = if preview {
        let project = handle.project();
        let source = file.clone();
        let made = tokio::task::spawn_blocking(move || {
            mosim_engine::previews::ensure(&project, &path, &source)
        })
        .await;
        match made {
            Ok(Ok(Some(small))) => small,
            Ok(Ok(None)) => file,
            Ok(Err(err)) => {
                tracing::debug!(%err, "picture preview not made; serving the picture");
                file
            }
            Err(err) => {
                tracing::warn!(%err, "picture preview task failed");
                file
            }
        }
    } else {
        file
    };
    match ServeFile::new(file).oneshot(request).await {
        Ok(response) => {
            let mut response = response.into_response();
            // Files change under the same name (an agent redraws a picture): the browser checks
            // before reusing its copy, an unchanged file answers 304.
            response
                .headers_mut()
                .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-cache"));
            // Agent-drawn SVGs (doc 26) are shown as images; opened on their own they run nothing.
            if ext.as_deref() == Some("svg") {
                response.headers_mut().insert(
                    axum::http::header::CONTENT_SECURITY_POLICY,
                    axum::http::HeaderValue::from_static(
                        "default-src 'none'; style-src 'unsafe-inline'; img-src data:; sandbox",
                    ),
                );
            }
            response
        }
        Err(err) => (StatusCode::INTERNAL_SERVER_ERROR, err.to_string()).into_response(),
    }
}

/// `GET /ft/<token>/<project>/<path>`: [`project_file`] with the token in the path, for pages
/// that join relative URLs onto a folder (Mosim's own stage loads sprite sheets this way).
async fn project_file_at(
    State(daemon): State<Arc<Daemon>>,
    UrlPath((token, project, path)): UrlPath<(String, String, String)>,
    request: Request,
) -> Response {
    let query = TokenQuery {
        token: Some(token).filter(|t| t != "-"),
    };
    serve_project_file(daemon, project, path, query, request, false).await
}

/// `GET /demo/<demo>/<path>`: a file of a demo character (Characters → Demos), built into the core
/// or in `~/.mosim/demos/`. `rig.json` is sent gzipped.
async fn demo_file(
    State(daemon): State<Arc<Daemon>>,
    UrlPath((demo, path)): UrlPath<(String, String)>,
    Query(query): Query<TokenQuery>,
) -> Response {
    if !authorized(&daemon, &query) {
        return StatusCode::FORBIDDEN.into_response();
    }
    let Some((bytes, gzipped)) = mosim_engine::demos::file(&demo, &path) else {
        return StatusCode::NOT_FOUND.into_response();
    };
    let kind = match std::path::Path::new(&path)
        .extension()
        .and_then(|e| e.to_str())
    {
        Some("png") => "image/png",
        Some("json") => "application/json",
        _ => "text/plain; charset=utf-8",
    };
    let mut headers = HeaderMap::new();
    headers.insert(header::CONTENT_TYPE, HeaderValue::from_static(kind));
    // The URL stays the same when a pack is rebuilt: a browser cache would keep the old pictures.
    // Loopback refetches are cheap.
    headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-cache"));
    if gzipped {
        headers.insert(header::CONTENT_ENCODING, HeaderValue::from_static("gzip"));
    }
    (headers, bytes).into_response()
}

/// Largest intake upload: app files run to a few GB.
const MAX_UPLOAD: u64 = 8 * 1024 * 1024 * 1024;

#[derive(Debug, Deserialize)]
struct UploadQuery {
    token: Option<String>,
    name: String,
    /// `directions`: a file for Design's Bring anything, not a new Study source.
    #[serde(default, rename = "for")]
    target: Option<String>,
}

/// `PUT /upload/<project>?name=<file>`: streams a dropped file into a new intake source
/// (doc 15, Bring), or with `for=directions` into what the user brought for Design (answering the
/// saved file's path from the game folder). Same origin and token rules as `/rpc`; the body is
/// never executed.
async fn upload(
    State(daemon): State<Arc<Daemon>>,
    UrlPath(project): UrlPath<String>,
    Query(query): Query<UploadQuery>,
    headers: HeaderMap,
    body: axum::body::Body,
) -> Response {
    let token = TokenQuery {
        token: query.token.clone().or_else(|| {
            headers
                .get(header::AUTHORIZATION)
                .and_then(|v| v.to_str().ok())
                .and_then(|v| v.strip_prefix("Bearer "))
                .map(str::to_owned)
        }),
    };
    if !ws_origin_allowed(&headers) || !authorized(&daemon, &token) {
        return StatusCode::FORBIDDEN.into_response();
    }
    let Ok(handle) = daemon.project(&project) else {
        return StatusCode::NOT_FOUND.into_response();
    };
    let declared = headers
        .get(header::CONTENT_LENGTH)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.parse::<u64>().ok());
    if declared.is_some_and(|n| n > MAX_UPLOAD) {
        return (StatusCode::PAYLOAD_TOO_LARGE, "file is over 8 GB").into_response();
    }
    let p = handle.project();
    let name = query.name.clone();
    if query.target.as_deref() == Some("directions") {
        let dest = match tokio::task::spawn_blocking(move || {
            mosim_engine::direction::brought_file(&p, &name)
        })
        .await
        {
            Ok(Ok(d)) => d,
            Ok(Err(err)) => return (StatusCode::BAD_REQUEST, err.to_string()).into_response(),
            Err(err) => {
                return (StatusCode::INTERNAL_SERVER_ERROR, err.to_string()).into_response();
            }
        };
        if let Err(failed) = save_body(body, &dest).await {
            return failed.into_response();
        }
        return Json(handle.project().relative(&dest).unwrap_or_default()).into_response();
    }
    let created =
        tokio::task::spawn_blocking(move || mosim_intake::sources::create_upload(&p, &name)).await;
    let (source, dest) = match created {
        Ok(Ok(v)) => v,
        Ok(Err(err)) => return (StatusCode::BAD_REQUEST, err.to_string()).into_response(),
        Err(err) => return (StatusCode::INTERNAL_SERVER_ERROR, err.to_string()).into_response(),
    };
    // The source folder is `<id>/in/<name>`; a failed upload leaves nothing behind.
    let folder = dest
        .parent()
        .and_then(std::path::Path::parent)
        .map(std::path::Path::to_path_buf);
    let fail = |status: StatusCode, msg: String| {
        if let Some(dir) = &folder {
            let _ = std::fs::remove_dir_all(dir);
        }
        (status, msg).into_response()
    };
    let mut file = match tokio::fs::File::create(&dest).await {
        Ok(f) => f,
        Err(err) => return fail(StatusCode::INTERNAL_SERVER_ERROR, err.to_string()),
    };
    let mut stream = body.into_data_stream();
    let mut total = 0u64;
    while let Some(chunk) = stream.next().await {
        let chunk = match chunk {
            Ok(c) => c,
            Err(err) => return fail(StatusCode::BAD_REQUEST, err.to_string()),
        };
        total += chunk.len() as u64;
        if total > MAX_UPLOAD {
            return fail(
                StatusCode::PAYLOAD_TOO_LARGE,
                "file is over 8 GB".to_owned(),
            );
        }
        if let Err(err) = file.write_all(&chunk).await {
            return fail(StatusCode::INTERNAL_SERVER_ERROR, err.to_string());
        }
    }
    if let Err(err) = file.flush().await {
        return fail(StatusCode::INTERNAL_SERVER_ERROR, err.to_string());
    }
    drop(file);
    let p = handle.project();
    let finished = tokio::task::spawn_blocking(move || {
        mosim_intake::sources::finish_upload(&p, source, &dest)
    })
    .await;
    match finished {
        Ok(Ok(source)) => {
            daemon.intake_uploaded(&project).await;
            Json(source).into_response()
        }
        Ok(Err(err)) => fail(StatusCode::BAD_REQUEST, err.to_string()),
        Err(err) => fail(StatusCode::INTERNAL_SERVER_ERROR, err.to_string()),
    }
}

/// `PUT /studio-import/<project>?name=<file>`: streams a picture, video or sound into Studio's
/// imports (`.mosim/studio/imports/`). Same origin and token rules as `/rpc`. Answers the saved
/// project-relative path.
async fn studio_import(
    State(daemon): State<Arc<Daemon>>,
    UrlPath(project): UrlPath<String>,
    Query(query): Query<UploadQuery>,
    headers: HeaderMap,
    body: axum::body::Body,
) -> Response {
    let token = bearer(query.token.clone(), &headers);
    if !ws_origin_allowed(&headers) || !authorized(&daemon, &token) {
        return StatusCode::FORBIDDEN.into_response();
    }
    let Ok(handle) = daemon.project(&project) else {
        return StatusCode::NOT_FOUND.into_response();
    };
    let p = handle.project();
    let name = query.name.clone();
    let dest =
        match tokio::task::spawn_blocking(move || mosim_engine::studio::import_path(&p, &name))
            .await
        {
            Ok(Ok(d)) => d,
            Ok(Err(err)) => return (StatusCode::BAD_REQUEST, err.to_string()).into_response(),
            Err(err) => {
                return (StatusCode::INTERNAL_SERVER_ERROR, err.to_string()).into_response();
            }
        };
    if let Err(failed) = save_body(body, &dest).await {
        return failed.into_response();
    }
    mosim_engine::studio::analysis::prepare(dest.clone());
    daemon.publish_studio(&project).await;
    Json(handle.project().relative(&dest).unwrap_or_default()).into_response()
}

/// Streams an upload's body to `dest`: written beside it as `.part`, renamed once whole, so a
/// cut-off upload leaves nothing.
async fn save_body(
    body: axum::body::Body,
    dest: &std::path::Path,
) -> Result<(), (StatusCode, String)> {
    let mut part = dest.to_path_buf().into_os_string();
    part.push(".part");
    let part = std::path::PathBuf::from(part);
    let fail = |status: StatusCode, msg: String| {
        let _ = std::fs::remove_file(&part);
        (status, msg)
    };
    let mut file = tokio::fs::File::create(&part)
        .await
        .map_err(|err| fail(StatusCode::INTERNAL_SERVER_ERROR, err.to_string()))?;
    let mut stream = body.into_data_stream();
    let mut total = 0u64;
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(|err| fail(StatusCode::BAD_REQUEST, err.to_string()))?;
        total += chunk.len() as u64;
        if total > MAX_UPLOAD {
            return Err(fail(
                StatusCode::PAYLOAD_TOO_LARGE,
                "file is over 8 GB".to_owned(),
            ));
        }
        file.write_all(&chunk)
            .await
            .map_err(|err| fail(StatusCode::INTERNAL_SERVER_ERROR, err.to_string()))?;
    }
    file.flush()
        .await
        .map_err(|err| fail(StatusCode::INTERNAL_SERVER_ERROR, err.to_string()))?;
    drop(file);
    std::fs::rename(&part, dest)
        .map_err(|err| fail(StatusCode::INTERNAL_SERVER_ERROR, err.to_string()))
}

/// Largest file the editor may put in the media cache (a thumbnail strip).
const MAX_CACHE_FILE: usize = 16 * 1024 * 1024;

/// A file from Studio's media cache (peaks, thumbnail strips), by content key.
async fn studio_cache_get(
    State(daemon): State<Arc<Daemon>>,
    UrlPath((key, name)): UrlPath<(String, String)>,
    Query(query): Query<TokenQuery>,
    request: Request,
) -> Response {
    if !authorized(&daemon, &query) {
        return StatusCode::FORBIDDEN.into_response();
    }
    let Some(file) = mosim_engine::studio::analysis::cache_file(&key, &name) else {
        return StatusCode::NOT_FOUND.into_response();
    };
    if !file.is_file() {
        return StatusCode::NOT_FOUND.into_response();
    }
    match ServeFile::new(file).oneshot(request).await {
        Ok(response) => response.into_response(),
        Err(_) => StatusCode::INTERNAL_SERVER_ERROR.into_response(),
    }
}

/// The editor saves what it made with the video chip (a thumbnail strip) into the media cache.
async fn studio_cache_put(
    State(daemon): State<Arc<Daemon>>,
    UrlPath((key, name)): UrlPath<(String, String)>,
    Query(query): Query<TokenQuery>,
    headers: HeaderMap,
    body: axum::body::Bytes,
) -> Response {
    if !ws_origin_allowed(&headers) || !authorized(&daemon, &query) {
        return StatusCode::FORBIDDEN.into_response();
    }
    let writable = matches!(name.as_str(), "thumbs.jpg" | "thumbs.json");
    let Some(file) = mosim_engine::studio::analysis::cache_file(&key, &name).filter(|_| writable)
    else {
        return StatusCode::NOT_FOUND.into_response();
    };
    let written = tokio::task::spawn_blocking(move || {
        if let Some(dir) = file.parent() {
            std::fs::create_dir_all(dir)?;
        }
        mosim_project::fsutil::write_atomic(&file, &body)
            .map_err(|e| std::io::Error::other(e.to_string()))
    })
    .await;
    match written {
        Ok(Ok(())) => StatusCode::NO_CONTENT.into_response(),
        _ => StatusCode::INTERNAL_SERVER_ERROR.into_response(),
    }
}

#[derive(Debug, Deserialize)]
struct DeriveQuery {
    token: Option<String>,
    /// `start` (body: the encoder tracks as JSON), `chunks` (body: a chunk batch), `done`, `cancel`.
    step: String,
}

/// `POST /studio-derive/<key>/<proxy|reverse>?step=`: a proxy or reversed copy the editor encodes,
/// streamed into the media cache.
async fn studio_derive(
    State(daemon): State<Arc<Daemon>>,
    UrlPath((key, kind)): UrlPath<(String, String)>,
    Query(query): Query<DeriveQuery>,
    headers: HeaderMap,
    body: axum::body::Bytes,
) -> Response {
    use mosim_engine::studio::derive;
    let token = bearer(query.token.clone(), &headers);
    if !ws_origin_allowed(&headers) || !authorized(&daemon, &token) {
        return StatusCode::FORBIDDEN.into_response();
    }
    let done = tokio::task::spawn_blocking(move || match query.step.as_str() {
        "start" => serde_json::from_slice::<Vec<mosim_engine::studio::export::ExportTrack>>(&body)
            .map_err(|e| e.to_string())
            .and_then(|tracks| derive::start(&key, &kind, &tracks).map_err(|e| e.to_string())),
        "chunks" => derive::push(&key, &kind, &body).map_err(|e| e.to_string()),
        "done" => derive::finish(&key, &kind).map_err(|e| e.to_string()),
        "cancel" => {
            derive::cancel(&key, &kind);
            Ok(())
        }
        _ => Err("unknown step".to_owned()),
    })
    .await;
    match done {
        Ok(Ok(())) => StatusCode::NO_CONTENT.into_response(),
        Ok(Err(e)) => (StatusCode::BAD_REQUEST, e).into_response(),
        Err(_) => StatusCode::INTERNAL_SERVER_ERROR.into_response(),
    }
}

/// Largest batch of encoded chunks one export request may carry.
const MAX_EXPORT_BATCH: usize = 256 * 1024 * 1024;

#[derive(Debug, Deserialize)]
struct ExportChunksQuery {
    token: Option<String>,
    /// Progress, 0..1.
    #[serde(default)]
    done: f64,
}

/// `POST /studio-export/<project>/<job>?done=<0..1>`: a batch of an export's encoded chunks,
/// each `[u32 LE length][chunk frame]` (see `mosim_media::chunk`). Same origin and token rules
/// as `/rpc`.
async fn studio_export_chunks(
    State(daemon): State<Arc<Daemon>>,
    UrlPath((project, job)): UrlPath<(String, String)>,
    Query(query): Query<ExportChunksQuery>,
    headers: HeaderMap,
    body: axum::body::Bytes,
) -> Response {
    let token = bearer(query.token.clone(), &headers);
    if !ws_origin_allowed(&headers) || !authorized(&daemon, &token) {
        return StatusCode::FORBIDDEN.into_response();
    }
    match daemon
        .studio_export_chunks(&project, &job, body.to_vec(), query.done)
        .await
    {
        Ok(()) => StatusCode::NO_CONTENT.into_response(),
        Err(e) => (StatusCode::BAD_REQUEST, e.message).into_response(),
    }
}

#[derive(Debug, Deserialize)]
struct LoudnessQuery {
    token: Option<String>,
    rate: u32,
    channels: u16,
}

/// `POST /studio-export/<project>/<job>/loudness?rate=&channels=`: an export's whole mix as
/// interleaved little-endian `f32` samples, measured as it streams in. Answers its loudness.
async fn studio_export_loudness(
    State(daemon): State<Arc<Daemon>>,
    UrlPath((project, job)): UrlPath<(String, String)>,
    Query(query): Query<LoudnessQuery>,
    headers: HeaderMap,
    body: axum::body::Body,
) -> Response {
    let token = bearer(query.token.clone(), &headers);
    if !ws_origin_allowed(&headers) || !authorized(&daemon, &token) {
        return StatusCode::FORBIDDEN.into_response();
    }
    let mut meter = mosim_media::LoudnessMeter::new(usize::from(query.channels), query.rate);
    let mut stream = body.into_data_stream();
    // Bytes of a sample split across pieces.
    let mut carry: Vec<u8> = Vec::with_capacity(4);
    let mut samples: Vec<f32> = Vec::new();
    while let Some(piece) = stream.next().await {
        let piece = match piece {
            Ok(p) => p,
            Err(e) => return (StatusCode::BAD_REQUEST, e.to_string()).into_response(),
        };
        let mut bytes: &[u8] = &piece;
        if !carry.is_empty() {
            let need = (4 - carry.len()).min(bytes.len());
            carry.extend_from_slice(&bytes[..need]);
            bytes = &bytes[need..];
            if carry.len() == 4 {
                meter.push(&[f32::from_le_bytes([carry[0], carry[1], carry[2], carry[3]])]);
                carry.clear();
            }
        }
        let whole = bytes.len() / 4 * 4;
        samples.clear();
        samples.extend(
            bytes[..whole]
                .chunks_exact(4)
                .map(|b| f32::from_le_bytes([b[0], b[1], b[2], b[3]])),
        );
        meter.push(&samples);
        carry.extend_from_slice(&bytes[whole..]);
    }
    match daemon.studio_export_loudness(&project, &job, meter.finish()) {
        Ok(view) => Json(view).into_response(),
        Err(e) => (StatusCode::BAD_REQUEST, e.message).into_response(),
    }
}

/// The token from `?token=` or `Authorization: Bearer`.
fn bearer(query: Option<String>, headers: &HeaderMap) -> TokenQuery {
    TokenQuery {
        token: query.or_else(|| {
            headers
                .get(header::AUTHORIZATION)
                .and_then(|v| v.to_str().ok())
                .and_then(|v| v.strip_prefix("Bearer "))
                .map(str::to_owned)
        }),
    }
}

/// Remote builds need a token on this daemon: without one, anyone on the network could send it
/// a project to build.
#[allow(clippy::result_large_err)]
fn remote_allowed(
    daemon: &Daemon,
    headers: &HeaderMap,
    token: &TokenQuery,
) -> Result<(), Response> {
    if daemon.config.token.is_none() {
        return Err((
            StatusCode::FORBIDDEN,
            "this Mosim has no token: start it with MOSIM_TOKEN (or --token) to accept remote builds",
        )
            .into_response());
    }
    if !ws_origin_allowed(headers) || !authorized(daemon, token) {
        return Err(StatusCode::FORBIDDEN.into_response());
    }
    Ok(())
}

#[derive(Debug, Deserialize)]
struct RemoteQuery {
    key: String,
    token: Option<String>,
}

/// `POST /remote/project?key=<key>` with a `.tar.gz` of a project (doc 16, "Build on a Mac"):
/// unpacks it into `<data>/remote/<key>/` (keeping its `.mosim/local` caches), opens it and
/// answers `{ "project": <id> }`. The caller then builds over `/rpc`.
async fn remote_project(
    State(daemon): State<Arc<Daemon>>,
    Query(query): Query<RemoteQuery>,
    headers: HeaderMap,
    body: axum::body::Body,
) -> Response {
    let token = bearer(query.token.clone(), &headers);
    if let Err(denied) = remote_allowed(&daemon, &headers, &token) {
        return denied;
    }
    if !mosim_build::target::is_valid_id(&query.key) {
        return (StatusCode::BAD_REQUEST, "bad project key").into_response();
    }
    let base = daemon.config.data_dir.join("remote");
    let archive = base.join(format!("{}.tar.gz", query.key));
    let dir = base.join(&query.key);
    if let Err(err) = tokio::fs::create_dir_all(&base).await {
        return (StatusCode::INTERNAL_SERVER_ERROR, err.to_string()).into_response();
    }
    let mut file = match tokio::fs::File::create(&archive).await {
        Ok(f) => f,
        Err(err) => return (StatusCode::INTERNAL_SERVER_ERROR, err.to_string()).into_response(),
    };
    let mut stream = body.into_data_stream();
    let mut total = 0u64;
    while let Some(chunk) = stream.next().await {
        let chunk = match chunk {
            Ok(c) => c,
            Err(err) => return (StatusCode::BAD_REQUEST, err.to_string()).into_response(),
        };
        total += chunk.len() as u64;
        if total > MAX_UPLOAD {
            return (StatusCode::PAYLOAD_TOO_LARGE, "project is over 8 GB").into_response();
        }
        if let Err(err) = file.write_all(&chunk).await {
            return (StatusCode::INTERNAL_SERVER_ERROR, err.to_string()).into_response();
        }
    }
    drop(file);
    let (a, d) = (archive.clone(), dir.clone());
    let unpacked = tokio::task::spawn_blocking(move || {
        let r = mosim_build::remote::unpack(&a, &d);
        let _ = std::fs::remove_file(&a);
        r
    })
    .await;
    match unpacked {
        Ok(Ok(())) => {}
        Ok(Err(err)) => return (StatusCode::BAD_REQUEST, err.to_string()).into_response(),
        Err(err) => return (StatusCode::INTERNAL_SERVER_ERROR, err.to_string()).into_response(),
    }
    match daemon
        .project_open(crate::api::PathParams {
            path: dir.display().to_string(),
        })
        .await
    {
        Ok(summary) => Json(serde_json::json!({ "project": summary.id })).into_response(),
        Err(err) => (StatusCode::BAD_REQUEST, err.message).into_response(),
    }
}

/// `GET /remote/artifact/<project>/<target>/<build>`: a finished build's artifact, for the
/// computer that asked for it. Only files (an `.ipa`, `.dmg`, `.zip`).
async fn remote_artifact(
    State(daemon): State<Arc<Daemon>>,
    UrlPath((project, target, build)): UrlPath<(String, String, String)>,
    Query(query): Query<TokenQuery>,
    headers: HeaderMap,
    request: Request,
) -> Response {
    let token = bearer(query.token, &headers);
    if let Err(denied) = remote_allowed(&daemon, &headers, &token) {
        return denied;
    }
    let Ok(handle) = daemon.project(&project) else {
        return StatusCode::NOT_FOUND.into_response();
    };
    let p = handle.project();
    let Ok(record) = mosim_build::run::get(&p, &target, Some(&build)) else {
        return StatusCode::NOT_FOUND.into_response();
    };
    let Some(file) = record
        .artifact
        .filter(|a| a.starts_with(".mosim/local/build/"))
        .and_then(|a| p.resolve(&a).ok())
        .filter(|f| f.is_file())
    else {
        return (
            StatusCode::NOT_FOUND,
            "the build left no single-file artifact: pick an ipa, dmg or zip format for remote builds",
        )
            .into_response();
    };
    match ServeFile::new(file).oneshot(request).await {
        Ok(response) => response.into_response(),
        Err(err) => (StatusCode::INTERNAL_SERVER_ERROR, err.to_string()).into_response(),
    }
}

/// Largest file dropped into the dock for an agent.
const MAX_ATTACH: usize = 50 * 1024 * 1024;

/// `PUT /attach/<project>?name=<file>`: saves a file dropped or pasted into the Make dock to
/// `.mosim/local/attachments/` and answers `{ "path": <project-relative path> }`, which the
/// session gets as an attachment. Same origin and token rules as `/upload`.
async fn attach(
    State(daemon): State<Arc<Daemon>>,
    UrlPath(project): UrlPath<String>,
    Query(query): Query<UploadQuery>,
    headers: HeaderMap,
    body: axum::body::Bytes,
) -> Response {
    let token = TokenQuery {
        token: query.token.clone().or_else(|| {
            headers
                .get(header::AUTHORIZATION)
                .and_then(|v| v.to_str().ok())
                .and_then(|v| v.strip_prefix("Bearer "))
                .map(str::to_owned)
        }),
    };
    if !ws_origin_allowed(&headers) || !authorized(&daemon, &token) {
        return StatusCode::FORBIDDEN.into_response();
    }
    let Ok(handle) = daemon.project(&project) else {
        return StatusCode::NOT_FOUND.into_response();
    };
    let name = attachment_name(&query.name);
    let p = handle.project();
    let saved = tokio::task::spawn_blocking(move || {
        let dir = p.local_dir().join("attachments");
        std::fs::create_dir_all(&dir)?;
        let stamp = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map_or(0, |d| d.as_millis());
        let file = format!("{stamp}-{name}");
        std::fs::write(dir.join(&file), &body)?;
        std::io::Result::Ok(format!(".mosim/local/attachments/{file}"))
    })
    .await;
    match saved {
        Ok(Ok(path)) => Json(serde_json::json!({ "path": path })).into_response(),
        Ok(Err(err)) => (StatusCode::INTERNAL_SERVER_ERROR, err.to_string()).into_response(),
        Err(err) => (StatusCode::INTERNAL_SERVER_ERROR, err.to_string()).into_response(),
    }
}

/// A safe file name: the last path part, letters, digits, `.`, `-` and `_` only.
fn attachment_name(raw: &str) -> String {
    let base = raw.rsplit(['/', '\\']).next().unwrap_or_default();
    let clean: String = base
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_') {
                c
            } else {
                '_'
            }
        })
        .take(80)
        .collect();
    let clean = clean.trim_start_matches('.');
    if clean.is_empty() {
        "file".to_owned()
    } else {
        clean.to_owned()
    }
}

fn cors() -> CorsLayer {
    CorsLayer::new()
        .allow_origin(AllowOrigin::predicate(|origin, _| {
            is_trusted_origin(origin)
        }))
        .allow_methods([
            Method::GET,
            Method::POST,
            Method::PUT,
            Method::PATCH,
            Method::DELETE,
        ])
        .allow_headers([header::CONTENT_TYPE])
}

/// Browser origins allowed to call the core cross-origin: the packaged desktop app and
/// pages served from loopback (dev servers). Anything else on the web is refused.
#[must_use]
pub fn is_trusted_origin(origin: &HeaderValue) -> bool {
    let Ok(origin) = origin.to_str() else {
        return false;
    };
    if origin == DESKTOP_ORIGIN {
        return true;
    }
    let Some(authority) = origin
        .strip_prefix("http://")
        .or_else(|| origin.strip_prefix("https://"))
    else {
        return false;
    };
    let host = match authority.strip_prefix('[') {
        Some(v6) => v6.split(']').next().unwrap_or_default(),
        None => authority.split(':').next().unwrap_or_default(),
    };
    matches!(host, "localhost" | "127.0.0.1" | "::1")
}

/// `WebSocket` upgrades skip CORS, so check `Origin` by hand: allow non-browser clients (no origin),
/// trusted origins, and same-origin pages (e.g. the UI served by `mosim serve`).
fn ws_origin_allowed(headers: &HeaderMap) -> bool {
    let Some(origin) = headers.get(header::ORIGIN) else {
        return true;
    };
    if is_trusted_origin(origin) {
        return true;
    }
    let host = headers.get(header::HOST).and_then(|h| h.to_str().ok());
    let authority = origin
        .to_str()
        .ok()
        .and_then(|o| o.split_once("://"))
        .map(|(_, a)| a);
    matches!((host, authority), (Some(h), Some(a)) if h.eq_ignore_ascii_case(a))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn attachment_names_stay_in_their_folder() {
        assert_eq!(attachment_name("shot 1.png"), "shot_1.png");
        assert_eq!(attachment_name("../../etc/passwd"), "passwd");
        assert_eq!(attachment_name("C:\\x\\a.jpg"), "a.jpg");
        assert_eq!(attachment_name(".."), "file");
        assert_eq!(attachment_name(".env"), "env");
    }

    #[test]
    fn trusted_origins() {
        for ok in [
            DESKTOP_ORIGIN,
            "http://localhost:5173",
            "http://127.0.0.1:7420",
            "http://[::1]:1",
        ] {
            assert!(is_trusted_origin(&HeaderValue::from_static(ok)), "{ok}");
        }
        for bad in [
            "https://example.com",
            "http://localhost.evil.com",
            "null",
            "file://",
        ] {
            assert!(!is_trusted_origin(&HeaderValue::from_static(bad)), "{bad}");
        }
    }
}
