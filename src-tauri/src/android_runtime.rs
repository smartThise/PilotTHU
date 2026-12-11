use base64::{engine::general_purpose::STANDARD, Engine};
use http_body_util::{BodyExt, Full, Limited};
use hyper::{body::{Bytes, Incoming}, server::conn::http1, service::service_fn, Request, Response, StatusCode};
use hyper_util::rt::{TokioIo, TokioTimer};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    fs::{self, OpenOptions},
    io::Write,
    os::unix::fs::{MetadataExt, OpenOptionsExt, PermissionsExt},
    path::{Component, Path, PathBuf},
    sync::{atomic::{AtomicU64, Ordering}, Arc, Mutex},
    time::Duration,
};
use tauri::{AppHandle, Manager, State, WebviewWindow};
use tokio::sync::{mpsc, oneshot, Semaphore};
use url::Url;

const PORT: u16 = 17421;
const MAX_PAYLOAD: usize = 42 * 1024 * 1024;
const MAX_DOWNLOAD: usize = 64 * 1024 * 1024;
const COMMAND_TIMEOUT: Duration = Duration::from_secs(105);

#[derive(Clone, Serialize)]
pub struct CommandRequest {
    id: u64,
    body: Value,
}

struct CommandQueue {
    send: mpsc::Sender<CommandRequest>,
    results: Mutex<HashMap<u64, oneshot::Sender<CommandReply>>>,
    token: Mutex<Option<String>>,
    next_id: AtomicU64,
    capacity: Semaphore,
}

#[derive(Deserialize)]
pub struct CommandReply {
    status: u16,
    payload: Value,
}

pub struct AndroidRuntime {
    root: PathBuf,
    // Only the mobile command server shares the WebView's already authorized runtime.
    queue: Arc<CommandQueue>,
    receive: tokio::sync::Mutex<mpsc::Receiver<CommandRequest>>,
    port: Mutex<Option<u16>>,
    requests: Mutex<HashMap<String, oneshot::Sender<()>>>,
}

pub(crate) fn require_app(window: &WebviewWindow) -> Result<(), String> {
    let port = window.state::<AndroidRuntime>().port.lock().ok().and_then(|port| *port);
    let local = port.is_some() && window.url().is_ok_and(|url| {
        url.scheme() == "http" && url.host_str() == Some("127.0.0.1") && url.port() == port
    });
    if window.label() == "main" && local { Ok(()) } else { Err("ANDROID_RUNTIME_ACCESS_DENIED".into()) }
}

impl AndroidRuntime {
    pub fn new(root: PathBuf) -> Self {
        let (send, receive) = mpsc::channel(8);
        Self {
            root,
            queue: Arc::new(CommandQueue {
                send, results: Mutex::new(HashMap::new()), token: Mutex::new(None),
                next_id: AtomicU64::new(1), capacity: Semaphore::new(8),
            }),
            receive: tokio::sync::Mutex::new(receive),
            port: Mutex::new(None),
            requests: Mutex::new(HashMap::new()),
        }
    }

    pub fn download_path(&self, path: &str) -> Result<PathBuf, String> {
        if !path.strip_prefix(".download-").is_some_and(|name| {
            name.len() == 36 && name.bytes().all(|byte| byte.is_ascii_hexdigit() || byte == b'-')
        }) { return Err("ANDROID_FILE_PATH_REJECTED".into()); }
        let target = private_path(&self.root, path)?;
        if !target.is_file() { return Err("ANDROID_FILE_UNAVAILABLE".into()); }
        Ok(target)
    }

    pub fn start(&self, app: AppHandle) -> Result<(u16, Url), String> {
        let listener = std::net::TcpListener::bind(("127.0.0.1", PORT))
            .or_else(|_| std::net::TcpListener::bind(("127.0.0.1", 0)))
            .map_err(|_| "ANDROID_COMMAND_BIND_FAILED")?;
        listener.set_nonblocking(true).map_err(|_| "ANDROID_COMMAND_BIND_FAILED")?;
        let port = listener.local_addr().map_err(|_| "ANDROID_COMMAND_BIND_FAILED")?.port();
        let nonce = secret()?;
        let url = Url::parse(&format!("http://127.0.0.1:{port}/__pilot/boot?nonce={nonce}"))
            .map_err(|_| "ANDROID_COMMAND_BIND_FAILED")?;
        let web = Arc::new(Frontend { app, nonce: Mutex::new(Some(nonce)), cookie: secret()? });
        let queue = self.queue.clone();
        tauri::async_runtime::spawn(async move {
            let Ok(listener) = tokio::net::TcpListener::from_std(listener) else { return; };
            let connections = Arc::new(Semaphore::new(24));
            while let Ok((stream, _)) = listener.accept().await {
                let Ok(permit) = connections.clone().try_acquire_owned() else { continue; };
                let queue = queue.clone();
                let web = web.clone();
                tauri::async_runtime::spawn(async move {
                    let handler = service_fn(move |req| {
                        let queue = queue.clone();
                        let web = web.clone();
                        async move { Ok::<_, std::convert::Infallible>(serve(queue, web, port, req).await) }
                    });
                    let _ = http1::Builder::new().timer(TokioTimer::new()).header_read_timeout(Duration::from_secs(5))
                        .keep_alive(false).serve_connection(TokioIo::new(stream), handler).await;
                    drop(permit);
                });
            }
        });
        *self.port.lock().map_err(|_| "ANDROID_RUNTIME_UNAVAILABLE")? = Some(port);
        Ok((port, url))
    }
}

struct Frontend {
    app: AppHandle,
    nonce: Mutex<Option<String>>,
    cookie: String,
}

fn secret() -> Result<String, String> {
    let mut bytes = [0; 32];
    getrandom::fill(&mut bytes).map_err(|_| "ANDROID_RUNTIME_RANDOM_UNAVAILABLE")?;
    Ok(base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(bytes))
}

impl Frontend {
    fn bootstrap(&self, query: &str) -> Response<Full<Bytes>> {
        let Some(value) = query.strip_prefix("nonce=") else {
            return rejected(StatusCode::FORBIDDEN, "INVALID_BOOT_NONCE");
        };
        let valid = self.nonce.lock().is_ok_and(|mut nonce| {
            if nonce.as_ref().is_some_and(|expected| same_token(expected, value)) {
                nonce.take();
                true
            } else { false }
        });
        if !valid { return rejected(StatusCode::FORBIDDEN, "INVALID_BOOT_NONCE"); }
        Response::builder().status(StatusCode::FOUND).header("location", "/")
            .header("set-cookie", format!("pilot_sid={}; HttpOnly; SameSite=Strict; Path=/", self.cookie))
            .header("cache-control", "no-store").header("referrer-policy", "no-referrer")
            .body(Full::default()).expect("valid bootstrap response")
    }

    fn asset(&self, request: &Request<Incoming>) -> Response<Full<Bytes>> {
        let allowed = request.headers().get("cookie").and_then(|value| value.to_str().ok())
            .is_some_and(|cookies| cookies.split(';').any(|cookie| {
                cookie.trim().strip_prefix("pilot_sid=").is_some_and(|value| same_token(&self.cookie, value))
            }));
        if !allowed { return rejected(StatusCode::UNAUTHORIZED, "UNAUTHORIZED"); }
        let requested = request.uri().path();
        let path = if requested == "/" { "/index.html" } else { requested };
        if !path.bytes().all(|byte| byte.is_ascii_alphanumeric() || b"/_-.".contains(&byte)) ||
            path.split('/').any(|part| part == ".." || part == ".") {
            return rejected(StatusCode::BAD_REQUEST, "BAD_ASSET_PATH");
        }
        let Some(asset) = self.app.asset_resolver().get_for_scheme(path.into(), false) else {
            return rejected(StatusCode::NOT_FOUND, "NOT_FOUND");
        };
        let mut response = Response::builder().header("content-type", asset.mime_type)
            .header("content-length", asset.bytes.len()).header("cache-control", "no-store")
            .header("x-frame-options", "DENY").header("x-content-type-options", "nosniff")
            .header("referrer-policy", "no-referrer");
        if let Some(csp) = asset.csp_header { response = response.header("content-security-policy", csp); }
        let body = if request.method() == hyper::Method::HEAD { Bytes::new() } else { Bytes::from(asset.bytes) };
        response.body(Full::new(body)).expect("valid embedded asset headers")
    }
}

fn packet(status: StatusCode, data: Value) -> Response<Full<Bytes>> {
    Response::builder().status(status).header("content-type", "application/json")
        .header("cache-control", "no-store").header("x-content-type-options", "nosniff")
        .body(Full::new(Bytes::from(data.to_string()))).expect("valid loopback response")
}

fn rejected(status: StatusCode, code: &str) -> Response<Full<Bytes>> {
    packet(status, json!({"ok": false, "code": code}))
}

fn same_token(expected: &str, value: &str) -> bool {
    expected.len() == value.len() && expected.bytes().zip(value.bytes()).fold(0, |bits, (a, b)| bits | (a ^ b)) == 0
}

async fn serve(queue: Arc<CommandQueue>, web: Arc<Frontend>, port: u16, request: Request<Incoming>) -> Response<Full<Bytes>> {
    let headers = request.headers();
    let host = headers.get("host").and_then(|h| h.to_str().ok());
    if host != Some(format!("127.0.0.1:{port}").as_str()) && host != Some(format!("localhost:{port}").as_str()) {
        return rejected(StatusCode::FORBIDDEN, "FORBIDDEN_HOST");
    }
    if request.method() == hyper::Method::GET && request.uri().path() == "/health" {
        return packet(StatusCode::OK, json!({"ok":true,"service":"pilotthu","standalone":true,"runtime":"android-native"}));
    }
    if request.method() == hyper::Method::GET && request.uri().path() == "/__pilot/boot" {
        return web.bootstrap(request.uri().query().unwrap_or_default());
    }
    if matches!(*request.method(), hyper::Method::GET | hyper::Method::HEAD) &&
        !request.uri().path().starts_with("/__pilot/") && request.uri().path() != "/cli/v1" {
        return web.asset(&request);
    }
    if request.method() != hyper::Method::POST || request.uri().path_and_query().map(|p| p.as_str()) != Some("/cli/v1") {
        return rejected(StatusCode::NOT_FOUND, "NOT_FOUND");
    }
    if headers.contains_key("origin") || headers.contains_key("sec-fetch-site") || headers.contains_key("cookie") {
        return rejected(StatusCode::FORBIDDEN, "COMMAND_REQUEST_REJECTED");
    }
    let authorized = queue.token.lock().ok().and_then(|token| {
        let secret = token.as_ref()?;
        Some(headers.get("authorization").and_then(|h| h.to_str().ok())
            .and_then(|h| h.strip_prefix("Bearer ")).is_some_and(|actual| same_token(secret, actual)))
    });
    match authorized {
        Some(true) => (),
        Some(false) => return rejected(StatusCode::UNAUTHORIZED, "COMMAND_TOKEN_REQUIRED"),
        None => return rejected(StatusCode::FORBIDDEN, "COMMAND_ACCESS_DISABLED"),
    }
    let Ok(_permit) = queue.capacity.try_acquire() else {
        return rejected(StatusCode::SERVICE_UNAVAILABLE, "COMMAND_BUSY");
    };
    let body = match tokio::time::timeout(Duration::from_secs(10), Limited::new(request.into_body(), MAX_PAYLOAD).collect()).await {
        Ok(Ok(data)) => data.to_bytes(),
        _ => return rejected(StatusCode::PAYLOAD_TOO_LARGE, "COMMAND_BODY_REJECTED"),
    };
    let Ok(data) = serde_json::from_slice(&body) else { return rejected(StatusCode::BAD_REQUEST, "INVALID_JSON") };
    let (send, result) = oneshot::channel();
    let id = queue.next_id.fetch_add(1, Ordering::Relaxed);
    if let Ok(mut results) = queue.results.lock() { results.insert(id, send); }
    if queue.send.try_send(CommandRequest { id, body: data }).is_err() {
        if let Ok(mut results) = queue.results.lock() { results.remove(&id); }
        return rejected(StatusCode::SERVICE_UNAVAILABLE, "COMMAND_BUSY");
    }
    match tokio::time::timeout(COMMAND_TIMEOUT, result).await {
        Ok(Ok(reply)) => packet(StatusCode::from_u16(reply.status).unwrap_or(StatusCode::INTERNAL_SERVER_ERROR), reply.payload),
        _ => {
            if let Ok(mut results) = queue.results.lock() { results.remove(&id); }
            rejected(StatusCode::GATEWAY_TIMEOUT, "COMMAND_TIMEOUT")
        }
    }
}

#[derive(Serialize)]
pub struct RuntimeInfo {
    port: u16,
    data_dir: PathBuf,
}

#[tauri::command]
pub async fn pilot_android_runtime(window: WebviewWindow, state: State<'_, AndroidRuntime>) -> Result<RuntimeInfo, String> {
    require_app(&window)?;
    let port = state.port.lock().map_err(|_| "ANDROID_RUNTIME_UNAVAILABLE")?.ok_or("ANDROID_RUNTIME_UNAVAILABLE")?;
    Ok(RuntimeInfo { port, data_dir: state.root.clone() })
}

#[tauri::command]
pub async fn pilot_android_command_token(window: WebviewWindow, state: State<'_, AndroidRuntime>, token: Option<String>) -> Result<(), String> {
    require_app(&window)?;
    if token.as_ref().is_some_and(|value| value.len() != 64 || !value.bytes().all(|byte| byte.is_ascii_hexdigit())) {
        return Err("INVALID_COMMAND_TOKEN".into());
    }
    *state.queue.token.lock().map_err(|_| "COMMAND_UNAVAILABLE")? = token;
    Ok(())
}

#[tauri::command]
pub async fn pilot_android_command_next(window: WebviewWindow, state: State<'_, AndroidRuntime>) -> Result<Option<CommandRequest>, String> {
    require_app(&window)?;
    let mut queue = state.receive.lock().await;
    Ok(tokio::time::timeout(Duration::from_secs(20), queue.recv()).await.ok().flatten()
        .filter(|request| state.queue.results.lock().is_ok_and(|results| results.contains_key(&request.id))))
}

#[tauri::command]
pub async fn pilot_android_command_reply(window: WebviewWindow, state: State<'_, AndroidRuntime>, id: u64, reply: CommandReply) -> Result<(), String> {
    require_app(&window)?;
    if let Some(finish) = state.queue.results.lock().map_err(|_| "COMMAND_UNAVAILABLE")?.remove(&id) {
        let _ = finish.send(reply);
    }
    Ok(())
}

fn file_error(error: std::io::Error) -> String {
    match error.kind() {
        std::io::ErrorKind::NotFound => "ENOENT".into(),
        std::io::ErrorKind::AlreadyExists => "EEXIST".into(),
        std::io::ErrorKind::PermissionDenied => "EACCES".into(),
        _ => "ANDROID_STORAGE_ERROR".into(),
    }
}

fn private_path(root: &Path, relative: &str) -> Result<PathBuf, String> {
    let mut full = root.to_owned();
    for component in Path::new(relative).components() {
        let Component::Normal(segment) = component else { return Err("ANDROID_STORAGE_PATH_REJECTED".into()) };
        full.push(segment);
        if fs::symlink_metadata(&full).is_ok_and(|metadata| metadata.is_symlink()) {
            return Err("ANDROID_STORAGE_PATH_REJECTED".into());
        }
    }
    Ok(full)
}

#[tauri::command]
pub async fn pilot_android_file(window: WebviewWindow, state: State<'_, AndroidRuntime>,
    action: String, relative: String, value: Option<String>, destination: Option<String>, exclusive: Option<bool>,
) -> Result<Value, String> {
    require_app(&window)?;
    let root = state.root.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let path = private_path(&root, &relative)?;
        if path == root && !matches!(action.as_str(), "stat" | "mkdir" | "list") {
            return Err("ANDROID_STORAGE_PATH_REJECTED".into());
        }
        match action.as_str() {
            "read" => {
                let meta = fs::metadata(&path).map_err(file_error)?;
                if !meta.is_file() || meta.len() > MAX_DOWNLOAD as u64 { return Err("ANDROID_STORAGE_SIZE".into()) }
                Ok(json!(STANDARD.encode(fs::read(path).map_err(file_error)?)))
            }
            "write" => {
                let bytes = STANDARD.decode(value.unwrap_or_default()).map_err(|_| "ANDROID_STORAGE_INVALID_BYTES")?;
                if bytes.len() > MAX_DOWNLOAD { return Err("ANDROID_STORAGE_SIZE".into()) }
                let mut file = OpenOptions::new().write(true).create(true).truncate(true)
                    .create_new(exclusive.unwrap_or(false)).mode(0o600).open(path).map_err(file_error)?;
                file.write_all(&bytes).and_then(|_| file.sync_all()).map_err(file_error)?;
                Ok(Value::Null)
            }
            "mkdir" => {
                if exclusive.unwrap_or(false) { fs::create_dir(&path) } else { fs::create_dir_all(&path) }.map_err(file_error)?;
                fs::set_permissions(path, fs::Permissions::from_mode(0o700)).map_err(file_error)?;
                Ok(Value::Null)
            }
            "rename" | "link" => {
                let target = private_path(&root, &destination.ok_or("ANDROID_STORAGE_PATH_REJECTED")?)?;
                if target == root { return Err("ANDROID_STORAGE_PATH_REJECTED".into()) }
                if action == "rename" { fs::rename(path, target) } else { fs::hard_link(path, target) }.map_err(file_error)?;
                Ok(Value::Null)
            }
            "unlink" => { fs::remove_file(path).map_err(file_error)?; Ok(Value::Null) }
            "rmdir" => { fs::remove_dir(path).map_err(file_error)?; Ok(Value::Null) }
            "list" => {
                let entries = fs::read_dir(path).map_err(file_error)?;
                let names: Result<Vec<_>, _> = entries.map(|entry| entry.map(|entry| entry.file_name().to_string_lossy().into_owned())).collect();
                Ok(json!(names.map_err(file_error)?))
            }
            "stat" => {
                let m = fs::symlink_metadata(path).map_err(file_error)?;
                Ok(json!({"file":m.is_file(),"directory":m.is_dir(),"size":m.len(),
                    "mode":m.mode(),"nlink":m.nlink(),"dev":m.dev(),"ino":m.ino()}))
            }
            _ => Err("ANDROID_STORAGE_ACTION_REJECTED".into())
        }
    }).await.map_err(|_| "ANDROID_STORAGE_ERROR".to_owned())?
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CampusRequest {
    request_id: String,
    url: String,
    method: String,
    headers: Vec<(String, String)>,
    body: Option<String>,
    timeout_ms: u64,
}

#[derive(Serialize)]
pub struct CampusResponse {
    url: String,
    status: u16,
    headers: Vec<(String, String)>,
    body: String,
}

#[tauri::command]
pub async fn pilot_android_http(window: WebviewWindow, state: State<'_, AndroidRuntime>,
    network: State<'_, crate::mobile_http::MobileHttpBridge>, request: CampusRequest,
) -> Result<CampusResponse, String> {
    require_app(&window)?;
    let id = request.request_id.clone();
    if id.len() != 36 || !id.bytes().all(|b| b.is_ascii_hexdigit() || b == b'-') {
        return Err("INVALID_NETWORK_REQUEST_ID".into());
    }
    let (cancel, completed) = oneshot::channel();
    {
        let mut requests = state.requests.lock().map_err(|_| "NETWORK_UNAVAILABLE")?;
        if requests.contains_key(&id) || requests.len() >= 48 { return Err("NETWORK_BUSY".into()); }
        requests.insert(id.clone(), cancel);
    }
    let result = tokio::select! {
        _ = completed => Err("NETWORK_CANCELLED".into()),
        response = native_request(network.client(), request) => response,
    };
    if let Ok(mut requests) = state.requests.lock() { requests.remove(&id); }
    result
}

#[tauri::command]
pub async fn pilot_android_http_abort(window: WebviewWindow, state: State<'_, AndroidRuntime>, id: String) -> Result<(), String> {
    require_app(&window)?;
    if let Some(cancel) = state.requests.lock().map_err(|_| "NETWORK_UNAVAILABLE")?.remove(&id) {
        let _ = cancel.send(());
    }
    Ok(())
}

async fn native_request(client: &reqwest::Client, request: CampusRequest) -> Result<CampusResponse, String> {
    let url = Url::parse(&request.url).map_err(|_| "NETWORK_URL_INVALID")?;
    if !matches!(url.scheme(), "http" | "https") || !url.username().is_empty() || url.password().is_some() {
        return Err("NETWORK_URL_REJECTED".into());
    }
    let method = reqwest::Method::from_bytes(request.method.as_bytes()).map_err(|_| "INVALID_METHOD")?;
    if !matches!(method.as_str(), "GET" | "HEAD" | "POST" | "PUT" | "PATCH" | "DELETE" | "OPTIONS" | "PROPFIND" | "REPORT" | "MKCOL") {
        return Err("INVALID_METHOD".into());
    }
    let mut builder = client.request(method, url).timeout(Duration::from_millis(request.timeout_ms.clamp(250, 120_000)));
    for (name, value) in request.headers {
        if matches!(name.to_ascii_lowercase().as_str(), "host" | "connection" | "content-length" | "transfer-encoding" | "proxy-authorization") {
            continue;
        }
        builder = builder.header(name, value);
    }
    if let Some(body) = request.body {
        let bytes = STANDARD.decode(body).map_err(|_| "INVALID_BASE64_BODY")?;
        if bytes.len() > MAX_PAYLOAD { return Err("REQUEST_BODY_TOO_LARGE".into()) }
        builder = builder.body(bytes);
    }
    let mut response = builder.send().await.map_err(|_| "NETWORK_REQUEST_FAILED")?;
    let mut data = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| "NETWORK_BODY_FAILED")? {
        if data.len() + chunk.len() > MAX_DOWNLOAD { return Err("RESPONSE_BODY_TOO_LARGE".into()) }
        data.extend(chunk);
    }
    let headers = response.headers().iter().filter_map(|(name, value)|
        value.to_str().ok().map(|value| (name.to_string(), value.to_owned()))).collect();
    Ok(CampusResponse { url: response.url().to_string(), status: response.status().as_u16(), headers, body: STANDARD.encode(data) })
}
