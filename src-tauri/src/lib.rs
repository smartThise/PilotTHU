mod mobile_http;
mod speech;
mod device_permissions;
#[cfg(target_os = "windows")]
mod device_windows;

use mobile_http::MobileHttpBridge;
use serde::Serialize;
use std::path::PathBuf;
use tauri::{Manager, WebviewUrl, WebviewWindowBuilder};
use tauri_plugin_opener::OpenerExt;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct PlatformInfo {
    os: &'static str,
    arch: &'static str,
    backend_mode: &'static str,
    version: &'static str,
}

#[tauri::command]
fn pilot_platform_info() -> PlatformInfo {
    PlatformInfo {
        os: std::env::consts::OS,
        arch: std::env::consts::ARCH,
        backend_mode: if cfg!(any(desktop, target_os = "android")) { "sidecar" } else { "native-mobile" },
        version: env!("CARGO_PKG_VERSION"),
    }
}

#[tauri::command]
async fn pilot_service_web(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    service: String,
    action: String,
) -> Result<Option<String>, String> {
    #[cfg(target_os = "android")]
    {
        let _ = app;
        if android_backend_url(&window).is_none() {
            return Err("SERVICE_WEB_UNAUTHORIZED".into());
        }
        #[derive(serde::Deserialize)]
        struct Reply { value: Option<String> }
        let result: Reply = tauri_plugin_pilot_device::call(
            &window, "serviceWeb", serde_json::json!({ "service": service, "action": action }),
        ).await.map_err(|_| "SERVICE_WEB_UNAVAILABLE".to_string())?;
        Ok(result.value)
    }
    #[cfg(all(mobile, not(target_os = "android")))]
    {
        let _ = (app, window, service, action);
        return Err("SERVICE_WEB_UNAVAILABLE".into());
    }
    #[cfg(desktop)]
    {
        if window.label() != "main" {
            return Err("SERVICE_WEB_UNAUTHORIZED".into());
        }
        let (label, title, entry, cookie_origin) = match service.as_str() {
            "cloud" => ("login-cloud", "清华云盘登录", "https://cloud.tsinghua.edu.cn/profile/", "https://cloud.tsinghua.edu.cn/"),
            "yuketang" => ("login-yuketang", "荷塘雨课堂登录", "https://pro.yuketang.cn/web", "https://pro.yuketang.cn/"),
            _ => return Err("SERVICE_WEB_INVALID".into()),
        };
        match action.as_str() {
            "open" => {
                if let Some(existing) = app.get_webview_window(label) {
                    existing.set_focus().map_err(|_| "SERVICE_WEB_OPEN_FAILED".to_string())?;
                    return Ok(None);
                }
                let is_cloud = service == "cloud";
                WebviewWindowBuilder::new(
                    &app,
                    label,
                    WebviewUrl::External(entry.parse().map_err(|_| "SERVICE_WEB_INVALID".to_string())?),
                )
                .title(title)
                .inner_size(1020.0, 740.0)
                .incognito(true)
                .on_navigation(move |url| {
                    if url.scheme() != "https" || !url.username().is_empty() || url.password().is_some() {
                        return false;
                    }
                    let host = url.host_str().unwrap_or_default();
                    if is_cloud {
                        matches!(host, "cloud.tsinghua.edu.cn" | "id.tsinghua.edu.cn" | "auth.tsinghua.edu.cn")
                    } else {
                        host == "yuketang.cn" || host.ends_with(".yuketang.cn") ||
                            host == "xuetangx.com" || host.ends_with(".xuetangx.com") ||
                            host == "open.weixin.qq.com"
                    }
                })
                .build()
                .map_err(|_| "SERVICE_WEB_OPEN_FAILED".to_string())?;
                Ok(None)
            }
            "read" => {
                let login = app.get_webview_window(label).ok_or_else(|| "SERVICE_WEB_WINDOW_CLOSED".to_string())?;
                let url = cookie_origin.parse().map_err(|_| "SERVICE_WEB_INVALID".to_string())?;
                let cookies = login.cookies_for_url(url).map_err(|_| "SERVICE_WEB_COOKIE_FAILED".to_string())?;
                if cookies.is_empty() {
                    return Err("SERVICE_WEB_SESSION_REQUIRED".into());
                }
                Ok(Some(cookies.iter().map(|cookie| format!("{}={}", cookie.name(), cookie.value())).collect::<Vec<_>>().join("; ")))
            }
            "close" => {
                if let Some(login) = app.get_webview_window(label) {
                    login.close().map_err(|_| "SERVICE_WEB_CLOSE_FAILED".to_string())?;
                }
                Ok(None)
            }
            _ => Err("SERVICE_WEB_INVALID".into()),
        }
    }
}

fn pilot_data_dir(app: &tauri::App) -> PathBuf {
    if let Ok(custom) = std::env::var("PILOT_DATA_DIR") {
        let trimmed = custom.trim();
        if !trimmed.is_empty() {
            return PathBuf::from(trimmed);
        }
    }
    #[cfg(target_os = "macos")]
    if let Ok(home) = std::env::var("HOME") {
        return PathBuf::from(home)
            .join("Library")
            .join("Application Support")
            .join("PilotTHU");
    }
    #[cfg(target_os = "windows")]
    if let Ok(appdata) = std::env::var("APPDATA") {
        return PathBuf::from(appdata).join("PilotTHU");
    }
    #[cfg(target_os = "linux")]
    {
        if let Ok(xdg) = std::env::var("XDG_DATA_HOME") {
            let trimmed = xdg.trim();
            if !trimmed.is_empty() {
                return PathBuf::from(trimmed).join("pilotthu");
            }
        }
        if let Ok(home) = std::env::var("HOME") {
            return PathBuf::from(home)
                .join(".local")
                .join("share")
                .join("pilotthu");
        }
    }
    app.path()
        .app_data_dir()
        .unwrap_or_else(|_| std::env::temp_dir().join("PilotTHU"))
}

#[cfg(any(desktop, target_os = "android"))]
mod sidecar {
    use serde::Deserialize;
    use std::io::{BufRead, BufReader};
    use std::path::Path;
    #[cfg(desktop)]
    use std::path::PathBuf;
    use std::process::{Child, Command, Stdio};
    use std::sync::{mpsc, Mutex};
    use std::time::{Duration, Instant};
    #[cfg(desktop)]
    use tauri::Manager;

    pub struct ReadyInfo {
        pub port: u16,
        pub nonce: String,
    }

    #[derive(Deserialize)]
    struct ReadyLine {
        ready: bool,
        port: u16,
        nonce: String,
    }

    pub struct SidecarState(pub Mutex<Option<Child>>);

    impl SidecarState {
        pub fn stop(&self) {
            let mut guard = match self.0.lock() {
                Ok(g) => g,
                Err(_) => return,
            };
            if let Some(mut child) = guard.take() {
                // Closing stdin triggers graceful shutdown via --watch-parent-stdin.
                drop(child.stdin.take());
                let deadline = Instant::now() + Duration::from_millis(1500);
                while Instant::now() < deadline {
                    if let Ok(Some(_)) = child.try_wait() {
                        return;
                    }
                    std::thread::sleep(Duration::from_millis(50));
                }
                let _ = child.kill();
                let _ = child.wait();
            }
        }
    }

    #[cfg(desktop)]
    fn is_executable(path: &Path) -> bool {
        path.is_file()
    }

    #[cfg(desktop)]
    fn find_node_binary() -> Option<PathBuf> {
        if let Ok(explicit) = std::env::var("PILOT_NODE") {
            let p = PathBuf::from(explicit.trim());
            if is_executable(&p) {
                return Some(p);
            }
        }
        let bin_name = if cfg!(windows) { "node.exe" } else { "node" };
        if let Ok(path_env) = std::env::var("PATH") {
            for dir in std::env::split_paths(&path_env) {
                let candidate = dir.join(bin_name);
                if is_executable(&candidate) {
                    return Some(candidate);
                }
            }
        }
        #[cfg(target_os = "macos")]
        {
            for p in ["/opt/homebrew/bin/node", "/usr/local/bin/node", "/opt/local/bin/node"] {
                let path = PathBuf::from(p);
                if is_executable(&path) {
                    return Some(path);
                }
            }
            if let Ok(home) = std::env::var("HOME") {
                let nvm_dir = PathBuf::from(home).join(".nvm/versions/node");
                if let Ok(entries) = std::fs::read_dir(nvm_dir) {
                    let mut versions: Vec<PathBuf> = entries
                        .flatten()
                        .map(|e| e.path().join("bin/node"))
                        .filter(|p| is_executable(p))
                        .collect();
                    versions.sort();
                    if let Some(latest) = versions.pop() {
                        return Some(latest);
                    }
                }
            }
        }
        #[cfg(target_os = "linux")]
        {
            for p in ["/usr/bin/node", "/usr/local/bin/node"] {
                let path = PathBuf::from(p);
                if is_executable(&path) {
                    return Some(path);
                }
            }
        }
        #[cfg(target_os = "windows")]
        {
            if let Ok(pf) = std::env::var("ProgramFiles") {
                let path = PathBuf::from(pf).join("nodejs").join("node.exe");
                if is_executable(&path) {
                    return Some(path);
                }
            }
        }
        None
    }

    #[cfg(desktop)]
    fn resolve_runtime_paths(app: &tauri::App) -> Result<(PathBuf, PathBuf), String> {
        let workspace = Path::new(env!("CARGO_MANIFEST_DIR")).parent();
        if tauri::is_dev() {
            if let Some(root) = workspace {
                let server = root.join("server/index.mjs");
                if server.is_file() {
                    return Ok((server, root.join("dist")));
                }
            }
        }
        let mut roots = Vec::new();
        if let Ok(res_dir) = app.path().resource_dir() {
            roots.push(res_dir.clone());
            roots.push(res_dir.join("_up_"));
        }
        let manifest_parent = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .parent()
            .map(Path::to_path_buf);
        if let Some(parent) = manifest_parent {
            roots.push(parent);
        }
        for root in roots {
            let server = root.join("server").join("index.mjs");
            let dist = root.join("dist");
            if server.is_file() && dist.join("index.html").is_file() {
                return Ok((server, dist));
            }
        }
        Err("未找到内嵌的 PilotTHU 独立后端或前端产物 (server/index.mjs, dist/index.html)。".to_string())
    }

    #[cfg(desktop)]
    pub fn spawn_backend(app: &tauri::App, data_dir: &Path) -> Result<(Child, ReadyInfo), String> {
        let node = find_node_binary().ok_or_else(|| {
            "未检测到 Node.js (需要 20.19+ 或 22.12+)。请安装 Node.js 或设置 PILOT_NODE 环境变量后重新打开 PilotTHU。".to_string()
        })?;
        let (server_script, dist_dir) = resolve_runtime_paths(app)?;
        spawn_backend_from(&node, &server_script, &dist_dir, data_dir, tauri::is_dev())
    }

    pub fn spawn_backend_from(
        node: &Path,
        server_script: &Path,
        dist_dir: &Path,
        data_dir: &Path,
        dev: bool,
    ) -> Result<(Child, ReadyInfo), String> {
        let mut cmd = Command::new(node);
        cmd.arg(server_script);
        if dev {
            cmd.args(["--vite-port", "17420"]);
        }
        cmd.arg("--data-dir")
            .arg(data_dir)
            .arg("--port")
            .arg("17421")
            .arg("--static-dir")
            .arg(dist_dir)
            .arg("--watch-parent-stdin")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());

        #[cfg(target_os = "windows")]
        {
            use std::os::windows::process::CommandExt;
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            cmd.creation_flags(CREATE_NO_WINDOW);
        }

        let mut child = cmd
            .spawn()
            .map_err(|e| format!("无法启动 PilotTHU 独立后端进程: {e}"))?;

        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| "后端标准输出管道初始化失败".to_string())?;
        let stderr = child.stderr.take();

        if let Some(err_pipe) = stderr {
            std::thread::spawn(move || {
                let reader = BufReader::new(err_pipe);
                for line in reader.lines().map_while(Result::ok) {
                    eprintln!("{line}");
                }
            });
        }

        let (tx, rx) = mpsc::channel::<Result<ReadyInfo, String>>();
        std::thread::spawn(move || {
            let mut reader = BufReader::new(stdout);
            let mut line = String::new();
            let mut sent = false;
            loop {
                line.clear();
                match reader.read_line(&mut line) {
                    Ok(0) => {
                        if !sent {
                            let _ = tx.send(Err("PilotTHU 后端在就绪前已退出".to_string()));
                        }
                        break;
                    }
                    Ok(_) => {
                        if !sent {
                            let trimmed = line.trim();
                            if trimmed.starts_with('{') {
                                if let Ok(parsed) = serde_json::from_str::<ReadyLine>(trimmed) {
                                    if parsed.ready && parsed.port > 0 && !parsed.nonce.is_empty() {
                                        sent = true;
                                        let _ = tx.send(Ok(ReadyInfo {
                                            port: parsed.port,
                                            nonce: parsed.nonce,
                                        }));
                                    }
                                }
                            }
                        }
                    }
                    Err(e) => {
                        if !sent {
                            let _ = tx.send(Err(format!("读取后端启动信号失败: {e}")));
                        }
                        break;
                    }
                }
            }
        });

        // The Android runtime can need longer on its first launch, especially
        // when ARM libraries are translated by the system.
        let ready_timeout = if cfg!(target_os = "android") { 60 } else { 20 };
        match rx.recv_timeout(Duration::from_secs(ready_timeout)) {
            Ok(Ok(info)) => Ok((child, info)),
            Ok(Err(msg)) => {
                let _ = child.kill();
                let _ = child.wait();
                Err(msg)
            }
            Err(_) => {
                let _ = child.kill();
                let _ = child.wait();
                Err(format!("等待 PilotTHU 独立后端就绪超时 ({ready_timeout} 秒)"))
            }
        }
    }

    #[cfg(desktop)]
    pub fn error_page_url(message: &str) -> url::Url {
        let escaped = message
            .replace('&', "&amp;")
            .replace('<', "&lt;")
            .replace('>', "&gt;");
        let html = format!(
            "<!doctype html><html lang='zh-CN'><meta charset='utf-8'><title>PilotTHU</title>\
            <style>body{{margin:0;height:100vh;display:flex;align-items:center;justify-content:center;\
            font-family:-apple-system,BlinkMacSystemFont,sans-serif;background:#f7f8fa;color:#181a1f;}}\
            main{{max-width:440px;padding:28px;border-radius:16px;background:#fff;\
            box-shadow:0 8px 30px rgba(0,0,0,0.06);}}h1{{margin:0 0 10px;font-size:18px;font-weight:600;}}\
            p{{margin:0;font-size:14px;line-height:1.6;color:#525866;}}</style>\
            <main><h1>PilotTHU 启动未完成</h1><p>{escaped}</p></main></html>"
        );
        use base64::Engine;
        let encoded = base64::engine::general_purpose::STANDARD.encode(html.as_bytes());
        url::Url::parse(&format!("data:text/html;charset=utf-8;base64,{encoded}"))
            .expect("valid diagnostic data URL")
    }
}

#[cfg(target_os = "android")]
struct AndroidBackend {
    port: std::sync::Arc<std::sync::atomic::AtomicU16>,
    startup: tokio::sync::Mutex<()>,
    data_dir: PathBuf,
}

#[cfg(target_os = "android")]
fn android_backend_url(window: &tauri::WebviewWindow) -> Option<url::Url> {
    let current = window.url().ok()?;
    let state = window.state::<AndroidBackend>();
    let port = state.port.load(std::sync::atomic::Ordering::Acquire);
    (window.label() == "main" && port != 0 && current.scheme() == "http" &&
        current.host_str() == Some("127.0.0.1") && current.port() == Some(port)).then_some(current)
}

#[tauri::command]
async fn pilot_save_android_file(
    window: tauri::WebviewWindow,
    path: String,
    name: String,
) -> Result<bool, String> {
    #[cfg(target_os = "android")]
    {
        let base = android_backend_url(&window).ok_or("ANDROID_FILE_ACCESS_DENIED")?;
        let target = base.join(&path).map_err(|_| "ANDROID_FILE_URL_INVALID")?;
        if target.origin() != base.origin() || !target.path().starts_with("/__pilot/file/") {
            return Err("ANDROID_FILE_URL_INVALID".into());
        }
        #[derive(serde::Deserialize)]
        struct Reply { value: bool }
        let result: Reply = tauri_plugin_pilot_device::call(
            &window, "saveBackendFile", serde_json::json!({ "url": target.as_str(), "name": name }),
        ).await.map_err(|_| "ANDROID_FILE_SAVE_FAILED".to_string())?;
        Ok(result.value)
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = (window, path, name);
        Err("ANDROID_FILE_UNAVAILABLE".into())
    }
}

#[tauri::command]
async fn pilot_start_android_backend(window: tauri::WebviewWindow) -> Result<(), String> {
    #[cfg(target_os = "android")]
    {
        use std::sync::atomic::Ordering;
        if window.label() != "main" || window.url().ok().and_then(|url| url.host_str().map(str::to_owned)).as_deref() != Some("tauri.localhost") {
            return Err("ANDROID_BACKEND_START_DENIED".into());
        }
        let state = window.state::<AndroidBackend>();
        let _startup = state.startup.lock().await;
        if state.port.load(Ordering::Acquire) != 0 {
            return Ok(());
        }
        #[derive(serde::Deserialize)]
        struct Prepared {
            node: PathBuf,
            runtime: PathBuf,
        }
        let prepared: Prepared = tauri_plugin_pilot_device::call(&window, "prepareBackend", serde_json::json!({}))
            .await.map_err(|_| "ANDROID_BACKEND_PREPARE_FAILED".to_string())?;
        let data_dir = state.data_dir.clone();
        let (child, ready) = tauri::async_runtime::spawn_blocking(move || {
            sidecar::spawn_backend_from(&prepared.node, &prepared.runtime.join("server/index.mjs"),
                &prepared.runtime.join("dist"), &data_dir, false)
        }).await.map_err(|_| "ANDROID_BACKEND_START_FAILED".to_string())?
            .map_err(|error| {
                eprintln!("PilotTHU Android backend: {error}");
                error
            })?;
        let process = window.state::<sidecar::SidecarState>();
        if let Ok(mut active) = process.0.lock() {
            *active = Some(child);
        } else {
            return Err("ANDROID_BACKEND_START_FAILED".into());
        }
        let boot = format!("http://127.0.0.1:{}/__pilot/boot?nonce={}", ready.port, ready.nonce);
        state.port.store(ready.port, Ordering::Release);
        let boot_url = url::Url::parse(&boot).map_err(|_| "ANDROID_BACKEND_START_FAILED")?;
        if window.navigate(boot_url).is_err() {
            state.port.store(0, Ordering::Release);
            process.stop();
            return Err("ANDROID_BACKEND_START_FAILED".into());
        }
        Ok(())
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = window;
        Err("ANDROID_BACKEND_UNAVAILABLE".into())
    }
}

fn is_internal_url(url: &url::Url, desktop_port: Option<u16>) -> bool {
    match url.scheme() {
        "tauri" | "about" | "data" | "blob" => true,
        "http" | "https" => {
            let host = url.host_str().unwrap_or("").to_ascii_lowercase();
            if host == "tauri.localhost" {
                return true;
            }
            if let Some(port) = desktop_port {
                if url.scheme() == "http"
                    && (host == "127.0.0.1" || host == "localhost")
                    && url.port() == Some(port)
                {
                    return true;
                }
            }
            false
        }
        _ => false,
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default();
    #[cfg(target_os = "android")]
    let builder = builder.plugin(tauri_plugin_pilot_device::init());
    let builder = builder
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(tauri::generate_handler![
            pilot_platform_info,
            pilot_start_android_backend,
            pilot_save_android_file,
            pilot_service_web,
            mobile_http::pilot_native_fetch,
            mobile_http::pilot_native_clear_session,
            mobile_http::pilot_native_seed_campus_cookie,
            speech::pilot_speech_supported,
            speech::pilot_speech_authorize,
            speech::pilot_speech_start,
            speech::pilot_speech_poll,
            speech::pilot_speech_stop,
            device_permissions::pilot_location_status,
            device_permissions::pilot_location_read,
            device_permissions::pilot_notification_permission,
            device_permissions::pilot_notification_test,
            device_permissions::pilot_permission_settings,
            device_permissions::pilot_android_sync,
            device_permissions::pilot_android_take_target,
            device_permissions::pilot_android_capsule_status,
            device_permissions::pilot_android_credentials
        ])
        .setup(|app| {
            let data_dir = pilot_data_dir(app);
            let _ = std::fs::create_dir_all(&data_dir);
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                let _ = std::fs::set_permissions(&data_dir, std::fs::Permissions::from_mode(0o700));
            }
            app.manage(MobileHttpBridge::new(&data_dir));

            #[cfg(target_os = "android")]
            let android_port = {
                use std::sync::{atomic::AtomicU16, Arc, Mutex};
                let port = Arc::new(AtomicU16::new(0));
                app.manage(AndroidBackend {
                    port: port.clone(),
                    startup: tokio::sync::Mutex::new(()),
                    data_dir: data_dir.clone(),
                });
                app.manage(sidecar::SidecarState(Mutex::new(None)));
                port
            };

            #[cfg(desktop)]
            let (initial_url, bound_port) = match sidecar::spawn_backend(app, &data_dir) {
                Ok((child, info)) => {
                    app.manage(sidecar::SidecarState(std::sync::Mutex::new(Some(child))));
                    let boot = format!("http://127.0.0.1:{}/__pilot/boot?nonce={}", info.port, info.nonce);
                    (
                        WebviewUrl::External(url::Url::parse(&boot).expect("valid boot URL")),
                        Some(info.port),
                    )
                }
                Err(msg) => {
                    app.manage(sidecar::SidecarState(std::sync::Mutex::new(None)));
                    (WebviewUrl::External(sidecar::error_page_url(&msg)), None)
                }
            };

            #[cfg(mobile)]
            let (initial_url, bound_port): (WebviewUrl, Option<u16>) =
                (WebviewUrl::App("index.html".into()), None);

            let nav_handle = app.handle().clone();
            let mut win_builder = WebviewWindowBuilder::new(app, "main", initial_url)
                .on_navigation(move |url| {
                    #[cfg(target_os = "android")]
                    let bound_port = Some(android_port.load(std::sync::atomic::Ordering::Acquire)).filter(|port| *port != 0);
                    if is_internal_url(url, bound_port) {
                        true
                    } else if url.scheme() == "http" || url.scheme() == "https" {
                        let _ = nav_handle.opener().open_url(url.as_str(), None::<&str>);
                        false
                    } else {
                        false
                    }
                });

            #[cfg(desktop)]
            {
                win_builder = win_builder
                    .title("PilotTHU")
                    .inner_size(1040.0, 620.0)
                    .min_inner_size(400.0, 520.0)
                    .visible(true)
                    .focused(true)
                    .center();
            }

            #[cfg(target_os = "macos")]
            {
                win_builder = win_builder
                    .title_bar_style(tauri::TitleBarStyle::Overlay)
                    .hidden_title(true);
            }

            let window = win_builder.build()?;
            #[cfg(desktop)]
            {
                let _ = window.show();
                let _ = window.set_focus();
            }
            Ok(())
        });

    let app = builder
        .build(tauri::generate_context!())
        .expect("error while building PilotTHU application");

    app.run(|_app_handle, _event| {
        #[cfg(any(desktop, target_os = "android"))]
        if let tauri::RunEvent::Exit = _event {
            if let Some(state) = _app_handle.try_state::<sidecar::SidecarState>() {
                state.stop();
            }
        }
    });
}
