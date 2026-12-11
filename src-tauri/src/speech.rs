#[cfg(any(target_os = "macos", target_os = "ios"))]
mod native {
    use std::ffi::c_char;
    use std::sync::Mutex;

    pub(super) static SPEECH: Mutex<()> = Mutex::new(());

    #[link(name = "AVFoundation", kind = "framework")]
    #[link(name = "Speech", kind = "framework")]
    #[link(name = "pilotthu_speech", kind = "static")]
    extern "C" {
        pub(super) fn pilotthu_speech_supported() -> i32;
        pub(super) fn pilotthu_speech_authorize() -> i32;
        pub(super) fn pilotthu_speech_start(language: *const c_char) -> i32;
        pub(super) fn pilotthu_speech_poll() -> *mut c_char;
        pub(super) fn pilotthu_speech_free(text: *mut c_char);
        pub(super) fn pilotthu_speech_stop();
    }
}

#[tauri::command]
pub async fn pilot_speech_supported(window: tauri::WebviewWindow) -> bool {
    if window.label() != "main" {
        return false;
    }
    #[cfg(target_os = "android")]
    {
        android_value(&window, "speechSupported", serde_json::json!({}))
            .await
            .unwrap_or(false)
    }
    #[cfg(any(target_os = "macos", target_os = "ios"))]
    {
        unsafe { native::pilotthu_speech_supported() == 1 }
    }
    #[cfg(target_os = "windows")]
    {
        tauri::async_runtime::spawn_blocking(crate::device_windows::voice_supported)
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
pub async fn pilot_speech_authorize(window: tauri::WebviewWindow) -> Result<bool, String> {
    if window.label() != "main" {
        return Err("VOICE_WINDOW_UNAVAILABLE".into());
    }
    #[cfg(any(target_os = "macos", target_os = "ios"))]
    {
        tauri::async_runtime::spawn_blocking(|| {
            match unsafe { native::pilotthu_speech_authorize() } {
                1 => Ok(false),
                2 => Ok(true),
                3 => Err("VOICE_PERMISSION_PENDING".into()),
                0 => Err("VOICE_SPEECH_DENIED".into()),
                _ => Err("VOICE_MICROPHONE_DENIED".into()),
            }
        })
        .await
        .map_err(|_| "VOICE_UNAVAILABLE".to_string())?
    }
    #[cfg(target_os = "android")]
    {
        #[derive(serde::Deserialize)]
        struct Status {
            status: String,
        }
        let reply: Status =
            tauri_plugin_pilot_device::call(&window, "speechAuthorize", serde_json::json!({}))
                .await?;
        match reply.status.as_str() {
            "granted" => Ok(false),
            "newly-granted" => Ok(true),
            "denied" => Err("VOICE_MICROPHONE_DENIED".into()),
            _ => Err("VOICE_UNAVAILABLE".into()),
        }
    }
    #[cfg(target_os = "windows")]
    {
        tauri::async_runtime::spawn_blocking(crate::device_windows::voice_authorize)
            .await
            .map_err(|_| "VOICE_UNAVAILABLE".to_string())?
    }
    #[cfg(not(any(
        target_os = "macos",
        target_os = "ios",
        target_os = "android",
        target_os = "windows"
    )))]
    {
        Err("VOICE_UNAVAILABLE".into())
    }
}

#[tauri::command]
pub async fn pilot_speech_start(
    window: tauri::WebviewWindow,
    language: Option<String>,
) -> Result<(), String> {
    if window.label() != "main" {
        return Err("语音仅适用于主窗口".into());
    }
    #[cfg(any(target_os = "macos", target_os = "ios"))]
    {
        tauri::async_runtime::spawn_blocking(move || {
            let _speech = native::SPEECH.lock().map_err(|_| "语音服务暂不可用")?;
            let language = std::ffi::CString::new(language.as_deref().unwrap_or("zh-CN"))
                .map_err(|_| "VOICE_UNAVAILABLE")?;
            match unsafe { native::pilotthu_speech_start(language.as_ptr()) } {
                1 => Ok(()),
                0 => Err("VOICE_PERMISSION_REQUIRED".into()),
                _ => Err("语音识别暂时无法启动，请检查麦克风或系统语音服务".into()),
            }
        })
        .await
        .map_err(|_| "语音服务暂不可用".to_string())?
    }
    #[cfg(target_os = "android")]
    {
        if android_value(
            &window,
            "speechStart",
            serde_json::json!({ "language": language }),
        )
        .await?
        {
            Ok(())
        } else {
            Err("VOICE_UNAVAILABLE".into())
        }
    }
    #[cfg(target_os = "windows")]
    {
        tauri::async_runtime::spawn_blocking(move || crate::device_windows::voice_start(language))
            .await
            .map_err(|_| "VOICE_UNAVAILABLE".to_string())?
    }
    #[cfg(not(any(
        target_os = "macos",
        target_os = "ios",
        target_os = "android",
        target_os = "windows"
    )))]
    {
        let _ = language;
        Err("此平台暂不支持搜索语音输入".into())
    }
}

#[tauri::command]
pub async fn pilot_speech_poll(window: tauri::WebviewWindow) -> String {
    if window.label() != "main" {
        return String::new();
    }
    #[cfg(any(target_os = "macos", target_os = "ios"))]
    if let Ok(_speech) = native::SPEECH.try_lock() {
        unsafe {
            let text = native::pilotthu_speech_poll();
            if !text.is_null() {
                let result = std::ffi::CStr::from_ptr(text)
                    .to_string_lossy()
                    .into_owned();
                native::pilotthu_speech_free(text);
                return result;
            }
        }
    }
    #[cfg(target_os = "android")]
    {
        android_value(&window, "speechPoll", serde_json::json!({}))
            .await
            .unwrap_or_default()
    }
    #[cfg(target_os = "windows")]
    {
        crate::device_windows::voice_poll()
    }
    #[cfg(not(any(target_os = "android", target_os = "windows")))]
    {
        String::new()
    }
}

#[tauri::command]
pub async fn pilot_speech_stop(window: tauri::WebviewWindow) {
    if window.label() != "main" {
        return;
    }
    #[cfg(target_os = "windows")]
    let _ = tauri::async_runtime::spawn_blocking(crate::device_windows::voice_stop).await;
    #[cfg(target_os = "android")]
    let _ = tauri_plugin_pilot_device::call::<_, ()>(&window, "speechStop", serde_json::json!({}))
        .await;
    #[cfg(any(target_os = "macos", target_os = "ios"))]
    let _ = tauri::async_runtime::spawn_blocking(|| {
        if let Ok(_speech) = native::SPEECH.lock() {
            unsafe {
                native::pilotthu_speech_stop();
            }
        }
    })
    .await;
}

#[cfg(target_os = "android")]
async fn android_value<T: serde::de::DeserializeOwned>(
    window: &tauri::WebviewWindow,
    command: &str,
    args: serde_json::Value,
) -> Result<T, String> {
    tauri_plugin_pilot_device::call::<_, crate::device_permissions::AndroidValue<T>>(
        window, command, args,
    )
    .await
    .map(|reply| reply.value)
}
