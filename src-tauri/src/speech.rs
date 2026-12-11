#[cfg(target_os = "macos")]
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
        pub(super) fn pilotthu_speech_start() -> i32;
        pub(super) fn pilotthu_speech_poll() -> *mut c_char;
        pub(super) fn pilotthu_speech_free(text: *mut c_char);
        pub(super) fn pilotthu_speech_stop();
    }
}

#[tauri::command]
pub fn pilot_speech_supported() -> bool {
    #[cfg(target_os = "macos")]
    { unsafe { native::pilotthu_speech_supported() == 1 } }
    #[cfg(not(target_os = "macos"))]
    { false }
}

#[tauri::command]
pub async fn pilot_speech_authorize(window: tauri::WebviewWindow) -> Result<(), String> {
    if window.label() != "main" { return Err("VOICE_WINDOW_UNAVAILABLE".into()); }
    #[cfg(target_os = "macos")]
    {
        tauri::async_runtime::spawn_blocking(|| {
            match unsafe { native::pilotthu_speech_authorize() } {
                1 => Ok(()),
                0 => Err("VOICE_SPEECH_DENIED".into()),
                _ => Err("VOICE_MICROPHONE_DENIED".into()),
            }
        }).await.map_err(|_| "VOICE_UNAVAILABLE".to_string())?
    }
    #[cfg(not(target_os = "macos"))]
    { Err("VOICE_UNAVAILABLE".into()) }
}

#[tauri::command]
pub async fn pilot_speech_start(window: tauri::WebviewWindow) -> Result<(), String> {
    if window.label() != "main" { return Err("语音仅适用于主窗口".into()); }
    #[cfg(target_os = "macos")]
    {
        tauri::async_runtime::spawn_blocking(|| {
            let _speech = native::SPEECH.lock().map_err(|_| "语音服务暂不可用")?;
            match unsafe { native::pilotthu_speech_start() } {
                1 => Ok(()),
                0 => Err("VOICE_PERMISSION_REQUIRED".into()),
                _ => Err("语音识别暂时无法启动，请检查麦克风或系统语音服务".into()),
            }
        }).await.map_err(|_| "语音服务暂不可用".to_string())?
    }
    #[cfg(not(target_os = "macos"))]
    { Err("此平台暂不支持搜索语音输入".into()) }
}

#[tauri::command]
pub fn pilot_speech_poll(window: tauri::WebviewWindow) -> String {
    if window.label() != "main" { return String::new(); }
    #[cfg(target_os = "macos")]
    if let Ok(_speech) = native::SPEECH.try_lock() {
        unsafe {
            let text = native::pilotthu_speech_poll();
            if !text.is_null() {
                let result = std::ffi::CStr::from_ptr(text).to_string_lossy().into_owned();
                native::pilotthu_speech_free(text);
                return result;
            }
        }
    }
    String::new()
}

#[tauri::command]
pub async fn pilot_speech_stop(window: tauri::WebviewWindow) {
    if window.label() != "main" { return; }
    #[cfg(target_os = "macos")]
    let _ = tauri::async_runtime::spawn_blocking(|| {
        if let Ok(_speech) = native::SPEECH.lock() {
            unsafe { native::pilotthu_speech_stop(); }
        }
    }).await;
}
