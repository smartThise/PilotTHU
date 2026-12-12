#[cfg(any(target_os = "macos", target_os = "ios"))]
mod apple {
    #[cfg_attr(target_os = "macos", link(name = "AppKit", kind = "framework"))]
    #[cfg_attr(target_os = "ios", link(name = "UIKit", kind = "framework"))]
    #[link(name = "CoreLocation", kind = "framework")]
    #[link(name = "UserNotifications", kind = "framework")]
    #[link(name = "pilotthu_permissions", kind = "static")]
    extern "C" {
        pub(super) fn pilotthu_location_status() -> i32;
        pub(super) fn pilotthu_location_read(latitude: *mut f64, longitude: *mut f64) -> i32;
        pub(super) fn pilotthu_notification_permission(request: bool) -> i32;
        pub(super) fn pilotthu_notification_test() -> bool;
        #[cfg(target_os = "macos")]
        pub(super) fn pilotthu_set_dock_badge(count: u32) -> bool;
        #[cfg(target_os = "ios")]
        pub(super) fn pilotthu_open_settings() -> bool;
    }
}

#[tauri::command]
pub async fn pilot_set_dock_badge(window: tauri::WebviewWindow, count: u32) -> Result<(), &'static str> {
    if window.label() != "main" {
        return Err("DOCK_BADGE_UNAVAILABLE");
    }
    #[cfg(target_os = "macos")]
    {
        let (reply, applied) = tokio::sync::oneshot::channel();
        window.run_on_main_thread(move || {
            let _ = reply.send(unsafe { apple::pilotthu_set_dock_badge(count) });
        }).map_err(|_| "DOCK_BADGE_UNAVAILABLE")?;
        if applied.await == Ok(true) {
            Ok(())
        } else {
            Err("DOCK_BADGE_UNAVAILABLE")
        }
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = count;
        Err("DOCK_BADGE_UNAVAILABLE")
    }
}

#[cfg(any(target_os = "macos", target_os = "ios"))]
fn status(code: i32) -> &'static str {
    match code {
        1 => "granted",
        0 => "prompt",
        -1 => "denied",
        -2 => "restricted",
        -3 => "services-off",
        _ => "unavailable",
    }
}

#[cfg(target_os = "android")]
#[derive(serde::Deserialize)]
struct AndroidStatus {
    status: String,
    position: Option<[f64; 2]>,
}

#[cfg(target_os = "android")]
#[derive(serde::Deserialize)]
pub(crate) struct AndroidValue<T> {
    pub(crate) value: T,
}

#[cfg(target_os = "android")]
async fn android_status(
    window: &tauri::WebviewWindow,
    command: &str,
    args: serde_json::Value,
) -> String {
    tauri_plugin_pilot_device::call::<_, AndroidStatus>(window, command, args)
        .await
        .map(|result| result.status)
        .unwrap_or_else(|_| "unavailable".into())
}

#[tauri::command]
pub async fn pilot_location_status(window: tauri::WebviewWindow) -> String {
    if window.label() != "main" {
        return "unavailable".into();
    }
    #[cfg(any(target_os = "macos", target_os = "ios"))]
    {
        tauri::async_runtime::spawn_blocking(|| {
            status(unsafe { apple::pilotthu_location_status() })
        })
        .await
        .unwrap_or("unavailable")
        .into()
    }
    #[cfg(target_os = "android")]
    {
        android_status(&window, "locationStatus", serde_json::json!({})).await
    }
    #[cfg(target_os = "windows")]
    {
        tauri::async_runtime::spawn_blocking(crate::device_windows::location_status)
            .await
            .unwrap_or("unavailable")
            .into()
    }
    #[cfg(not(any(
        target_os = "macos",
        target_os = "ios",
        target_os = "android",
        target_os = "windows"
    )))]
    {
        "unsupported".into()
    }
}

#[tauri::command]
pub async fn pilot_location_read(window: tauri::WebviewWindow) -> Result<[f64; 2], String> {
    if window.label() != "main" {
        return Err("unavailable".into());
    }
    #[cfg(any(target_os = "macos", target_os = "ios"))]
    {
        tauri::async_runtime::spawn_blocking(|| {
            let (mut latitude, mut longitude) = (0.0, 0.0);
            let rc = unsafe { apple::pilotthu_location_read(&mut latitude, &mut longitude) };
            if rc == 1 {
                Ok([latitude, longitude])
            } else {
                Err(status(rc).into())
            }
        })
        .await
        .map_err(|_| "unavailable".to_string())?
    }
    #[cfg(target_os = "android")]
    {
        let result: AndroidStatus =
            tauri_plugin_pilot_device::call(&window, "locationRead", serde_json::json!({}))
                .await
                .map_err(|_| "unavailable".to_string())?;
        result.position.ok_or(result.status)
    }
    #[cfg(target_os = "windows")]
    {
        crate::device_windows::location_read(window).await
    }
    #[cfg(not(any(
        target_os = "macos",
        target_os = "ios",
        target_os = "android",
        target_os = "windows"
    )))]
    {
        Err("unsupported".into())
    }
}

#[tauri::command]
pub async fn pilot_notification_permission(window: tauri::WebviewWindow, request: bool) -> String {
    if window.label() != "main" {
        return "unavailable".into();
    }
    #[cfg(any(target_os = "macos", target_os = "ios"))]
    {
        tauri::async_runtime::spawn_blocking(move || {
            status(unsafe { apple::pilotthu_notification_permission(request) })
        })
        .await
        .unwrap_or("unavailable")
        .into()
    }
    #[cfg(target_os = "android")]
    {
        android_status(
            &window,
            "notificationPermission",
            serde_json::json!({ "request": request }),
        )
        .await
    }
    #[cfg(target_os = "windows")]
    {
        let _ = request;
        tauri::async_runtime::spawn_blocking(crate::device_windows::notification_status)
            .await
            .unwrap_or("unavailable")
            .into()
    }
    #[cfg(not(any(
        target_os = "macos",
        target_os = "ios",
        target_os = "android",
        target_os = "windows"
    )))]
    {
        let _ = request;
        "unsupported".into()
    }
}

#[tauri::command]
pub async fn pilot_notification_test(window: tauri::WebviewWindow) -> bool {
    if window.label() != "main" {
        return false;
    }
    #[cfg(any(target_os = "macos", target_os = "ios"))]
    {
        tauri::async_runtime::spawn_blocking(|| unsafe { apple::pilotthu_notification_test() })
            .await
            .unwrap_or(false)
    }
    #[cfg(target_os = "android")]
    {
        tauri_plugin_pilot_device::call::<_, AndroidValue<bool>>(
            &window,
            "notificationTest",
            serde_json::json!({}),
        )
        .await
        .is_ok_and(|response| response.value)
    }
    #[cfg(target_os = "windows")]
    {
        tauri::async_runtime::spawn_blocking(crate::device_windows::notification_test)
            .await
            .unwrap_or(false)
    }
    #[cfg(not(any(
        target_os = "macos",
        target_os = "ios",
        target_os = "android",
        target_os = "windows"
    )))]
    {
        false
    }
}

#[tauri::command]
pub async fn pilot_permission_settings(window: tauri::WebviewWindow, kind: String) -> bool {
    if window.label() != "main"
        || !matches!(
            kind.as_str(),
            "location" | "notification" | "capsule" | "microphone" | "speech"
        )
    {
        return false;
    }
    #[cfg(target_os = "android")]
    {
        tauri_plugin_pilot_device::call::<_, AndroidValue<bool>>(
            &window,
            "openSettings",
            serde_json::json!({ "kind": kind }),
        )
        .await
        .is_ok_and(|response| response.value)
    }
    #[cfg(target_os = "ios")]
    {
        unsafe { apple::pilotthu_open_settings() }
    }
    #[cfg(target_os = "windows")]
    {
        use tauri_plugin_opener::OpenerExt;
        let page = match kind.as_str() {
            "location" => "ms-settings:privacy-location",
            "microphone" => "ms-settings:privacy-microphone",
            "speech" => "ms-settings:privacy-speech",
            _ => "ms-settings:notifications",
        };
        window.opener().open_url(page, None::<&str>).is_ok()
    }
    #[cfg(not(any(target_os = "android", target_os = "ios", target_os = "windows")))]
    {
        false
    }
}

#[tauri::command]
pub async fn pilot_android_sync(
    window: tauri::WebviewWindow,
    snapshot: serde_json::Value,
) -> Result<(), String> {
    if window.label() != "main" {
        return Err("unavailable".into());
    }
    #[cfg(target_os = "android")]
    {
        tauri_plugin_pilot_device::call(&window, "syncSurfaces", snapshot).await
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = snapshot;
        Ok(())
    }
}

#[tauri::command]
pub async fn pilot_android_take_target(window: tauri::WebviewWindow) -> Option<String> {
    if window.label() != "main" {
        return None;
    }
    #[cfg(target_os = "android")]
    {
        #[derive(serde::Deserialize)]
        struct Target {
            target: Option<String>,
        }
        tauri_plugin_pilot_device::call::<_, Target>(&window, "takeTarget", serde_json::json!({}))
            .await
            .ok()
            .and_then(|reply| reply.target)
    }
    #[cfg(not(target_os = "android"))]
    {
        None
    }
}

#[tauri::command]
pub async fn pilot_android_capsule_status(window: tauri::WebviewWindow) -> String {
    if window.label() != "main" {
        return "unavailable".into();
    }
    #[cfg(target_os = "android")]
    {
        android_status(&window, "capsuleStatus", serde_json::json!({})).await
    }
    #[cfg(not(target_os = "android"))]
    {
        "unsupported".into()
    }
}

#[tauri::command]
pub async fn pilot_android_credentials(
    window: tauri::WebviewWindow, action: String, value: Option<String>,
) -> Result<Option<String>, String> {
    #[cfg(target_os = "android")]
    {
        if window.label() != "main" || window.url().ok().and_then(|url| url.host_str().map(str::to_owned)).as_deref() != Some("tauri.localhost") {
            return Err("ANDROID_CREDENTIAL_ACCESS_DENIED".into());
        }
        let reply: AndroidValue<Option<String>> = tauri_plugin_pilot_device::call(
            &window, "campusCredentials", serde_json::json!({ "action": action, "value": value }),
        ).await.map_err(|_| "ANDROID_CREDENTIAL_STORAGE_FAILED".to_string())?;
        Ok(reply.value)
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = (window, action, value);
        Err("ANDROID_CREDENTIAL_STORAGE_UNAVAILABLE".into())
    }
}
