#![cfg(target_os = "android")]

use serde::de::DeserializeOwned;
use serde_json::Value;
use tauri::plugin::{Builder, PluginHandle, TauriPlugin};
use tauri::{Manager, Runtime};

struct Device<R: Runtime>(PluginHandle<R>);

pub fn init<R: Runtime>() -> TauriPlugin<R> {
    Builder::new("pilot-device")
        .setup(|app, api| {
            let handle = api.register_android_plugin("app.pilotthu.device", "PilotDevicePlugin")?;
            app.manage(Device(handle));
            Ok(())
        })
        .build()
}

pub async fn call<R: Runtime, T: DeserializeOwned>(
    app: &impl Manager<R>,
    command: &str,
    args: Value,
) -> Result<T, String> {
    let handle = app.state::<Device<R>>().0.clone();
    handle
        .run_mobile_plugin_async(command, args)
        .await
        .map_err(|err| err.to_string())
}
