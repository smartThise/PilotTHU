// WinRT toast registration follows OneTHU's Windows notification bridge.
use std::future::IntoFuture;
use windows::core::{HSTRING, PCWSTR};
use windows::Data::Xml::Dom::XmlDocument;
use windows::Devices::Geolocation::{GeolocationAccessStatus, Geolocator};
use windows::Foundation::TimeSpan;
use windows::Security::Authorization::AppCapabilityAccess::{
    AppCapability, AppCapabilityAccessStatus,
};
use windows::Win32::System::Com::{CoInitializeEx, CoUninitialize, COINIT_MULTITHREADED};
use windows::Win32::System::Registry::{
    RegCloseKey, RegCreateKeyExW, RegSetValueExW, HKEY, HKEY_CURRENT_USER, KEY_WRITE,
    REG_OPTION_NON_VOLATILE, REG_SZ,
};
use windows::UI::Notifications::{
    NotificationSetting, ToastNotification, ToastNotificationManager, ToastNotifier,
};

const AUMID: &str = "app.pilotthu.client";

fn with_notifier<T>(f: impl FnOnce(ToastNotifier) -> windows::core::Result<T>) -> Option<T> {
    fn wide(s: &str) -> Vec<u16> {
        s.encode_utf16().chain(std::iter::once(0)).collect()
    }
    let initialized = unsafe { CoInitializeEx(None, COINIT_MULTITHREADED).is_ok() };
    let result = (|| {
        let mut key = HKEY::default();
        let sub = wide(&format!(r"Software\Classes\AppUserModelId\{AUMID}"));
        let result = unsafe {
            RegCreateKeyExW(
                HKEY_CURRENT_USER,
                PCWSTR(sub.as_ptr()),
                None,
                PCWSTR::null(),
                REG_OPTION_NON_VOLATILE,
                KEY_WRITE,
                None,
                &mut key,
                None,
            )
        };
        if result.0 != 0 {
            return None;
        }
        let name = wide("DisplayName");
        let display = wide("PilotTHU");
        let bytes =
            unsafe { std::slice::from_raw_parts(display.as_ptr().cast::<u8>(), display.len() * 2) };
        let result =
            unsafe { RegSetValueExW(key, PCWSTR(name.as_ptr()), None, REG_SZ, Some(bytes)) };
        let _ = unsafe { RegCloseKey(key) };
        if result.0 != 0 {
            return None;
        }
        let notifier =
            ToastNotificationManager::CreateToastNotifierWithId(&HSTRING::from(AUMID)).ok()?;
        f(notifier).ok()
    })();
    if initialized {
        unsafe { CoUninitialize() };
    }
    result
}

pub fn notification_status() -> &'static str {
    match with_notifier(|notifier| notifier.Setting()) {
        Some(NotificationSetting::Enabled) => "granted",
        Some(NotificationSetting::DisabledByGroupPolicy) => "restricted",
        Some(_) => "denied",
        None => "unavailable",
    }
}

pub fn notification_test() -> bool {
    with_notifier(|notifier| {
        if notifier.Setting()? != NotificationSetting::Enabled { return Ok(false); }
        let document = XmlDocument::new()?;
        document.LoadXml(&HSTRING::from(
            "<toast><visual><binding template=\"ToastGeneric\"><text>PilotTHU</text><text>本地通知已就绪 · Local notifications are ready.</text></binding></visual></toast>"
        ))?;
        let toast = ToastNotification::CreateToastNotification(&document)?;
        toast.SetTag(&HSTRING::from("pilot-test"))?;
        notifier.Show(&toast)?;
        Ok(true)
    }).unwrap_or(false)
}

// Windows requires that the consent request be initiated from the foreground UI thread.
pub async fn location_read(window: tauri::WebviewWindow) -> Result<[f64; 2], String> {
    let (send, receive) = tokio::sync::oneshot::channel();
    window
        .run_on_main_thread(move || {
            let _ = send.send(Geolocator::RequestAccessAsync());
        })
        .map_err(|_| "unavailable")?;
    let request = receive
        .await
        .map_err(|_| "unavailable")?
        .map_err(|_| "unavailable")?;
    let access = tokio::time::timeout(std::time::Duration::from_secs(90), request.into_future())
        .await
        .map_err(|_| "prompt")?
        .map_err(|_| "unavailable")?;
    if access == GeolocationAccessStatus::Denied {
        return Err("denied".into());
    }
    if access != GeolocationAccessStatus::Allowed {
        return Err("unavailable".into());
    }
    tauri::async_runtime::spawn_blocking(|| {
        with_com(|| -> windows::core::Result<[f64; 2]> {
            let location = Geolocator::new()?
                .GetGeopositionAsyncWithAgeAndTimeout(
                    TimeSpan {
                        Duration: 600_000_000,
                    },
                    TimeSpan {
                        Duration: 120_000_000,
                    },
                )?
                .join()?
                .Coordinate()?
                .Point()?
                .Position()?;
            Ok([location.Latitude, location.Longitude])
        })
    })
    .await
    .map_err(|_| "unavailable")?
    .map_err(|error| {
        if error.code().0 as u32 == 0x80070005 {
            "denied".into()
        } else {
            "unavailable".into()
        }
    })
}

fn with_com<T>(call: impl FnOnce() -> T) -> T {
    let initialized = unsafe { CoInitializeEx(None, COINIT_MULTITHREADED).is_ok() };
    let result = call();
    if initialized {
        unsafe { CoUninitialize() };
    }
    result
}

pub fn capability(name: &str) -> Option<AppCapabilityAccessStatus> {
    with_com(|| {
        AppCapability::Create(&HSTRING::from(name))
            .and_then(|capability| capability.CheckAccess())
            .ok()
    })
}

pub fn location_status() -> &'static str {
    match capability("location") {
        Some(AppCapabilityAccessStatus::Allowed) => "granted",
        Some(
            AppCapabilityAccessStatus::DeniedBySystem | AppCapabilityAccessStatus::DeniedByUser,
        ) => "denied",
        _ => "prompt",
    }
}

use std::sync::{Arc, Mutex};
use windows::Foundation::TypedEventHandler;
use windows::Globalization::Language;
use windows::Media::SpeechRecognition::{
    SpeechContinuousRecognitionResultGeneratedEventArgs, SpeechContinuousRecognitionSession,
    SpeechRecognitionHypothesisGeneratedEventArgs, SpeechRecognitionResultStatus, SpeechRecognizer,
};

#[derive(Default)]
struct DictationText {
    final_text: String,
    partial: String,
}

struct Dictation {
    recognizer: SpeechRecognizer,
    session: SpeechContinuousRecognitionSession,
    result_token: i64,
    hypothesis_token: i64,
    text: Arc<Mutex<DictationText>>,
}

static DICTATION: Mutex<Option<Dictation>> = Mutex::new(None);

pub fn voice_supported() -> bool {
    with_com(|| SpeechRecognizer::SystemSpeechLanguage().is_ok())
}

pub fn voice_authorize() -> Result<bool, String> {
    match capability("microphone") {
        Some(
            AppCapabilityAccessStatus::DeniedBySystem | AppCapabilityAccessStatus::DeniedByUser,
        ) => Err("VOICE_MICROPHONE_DENIED".into()),
        _ => Ok(false),
    }
}

fn voice_error(error: windows::core::Error) -> String {
    match error.code().0 as u32 {
        0x80045509 => "VOICE_SPEECH_DENIED",
        0x80070005 => "VOICE_MICROPHONE_DENIED",
        _ => "VOICE_UNAVAILABLE",
    }
    .into()
}

pub fn voice_start(language: Option<String>) -> Result<(), String> {
    with_com(|| -> windows::core::Result<()> {
        let mut state = DICTATION
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if let Some(old) = state.take() {
            let _ = old.session.RemoveResultGenerated(old.result_token);
            let _ = old
                .recognizer
                .RemoveHypothesisGenerated(old.hypothesis_token);
            let _ = old.session.CancelAsync().and_then(|action| action.join());
        }

        let recognizer = match language {
            Some(language) => Language::CreateLanguage(&HSTRING::from(language))
                .and_then(|lang| SpeechRecognizer::Create(&lang))
                .or_else(|_| SpeechRecognizer::new())?,
            None => SpeechRecognizer::new()?,
        };
        if recognizer.CompileConstraintsAsync()?.join()?.Status()?
            != SpeechRecognitionResultStatus::Success
        {
            return Err(windows::core::Error::from_hresult(windows::core::HRESULT(
                0x80004005u32 as i32,
            )));
        }

        let session = recognizer.ContinuousRecognitionSession()?;
        let text = Arc::new(Mutex::new(DictationText::default()));
        let partial_text = Arc::clone(&text);
        let hypothesis_token =
            recognizer.HypothesisGenerated(&TypedEventHandler::<
                SpeechRecognizer,
                SpeechRecognitionHypothesisGeneratedEventArgs,
            >::new(move |_, args| {
                if let (Some(args), Ok(mut text)) = (args.as_ref(), partial_text.lock()) {
                    text.partial = args.Hypothesis()?.Text()?.to_string_lossy();
                }
                Ok(())
            }))?;
        let result_text = Arc::clone(&text);
        let result_token = session.ResultGenerated(&TypedEventHandler::<
            SpeechContinuousRecognitionSession,
            SpeechContinuousRecognitionResultGeneratedEventArgs,
        >::new(move |_, args| {
            if let (Some(args), Ok(mut text)) = (args.as_ref(), result_text.lock()) {
                let result = args.Result()?;
                if result.Status()? == SpeechRecognitionResultStatus::Success {
                    let phrase = result.Text()?.to_string_lossy();
                    if !text.final_text.is_empty() {
                        text.final_text.push(' ');
                    }
                    text.final_text.push_str(&phrase);
                    text.partial.clear();
                }
            }
            Ok(())
        }))?;
        session.StartAsync()?.join()?;
        *state = Some(Dictation {
            recognizer,
            session,
            result_token,
            hypothesis_token,
            text,
        });
        Ok(())
    })
    .map_err(voice_error)
}

pub fn voice_poll() -> String {
    let Ok(state) = DICTATION.lock() else {
        return String::new();
    };
    let Some(state) = state.as_ref() else {
        return String::new();
    };
    let Ok(text) = state.text.lock() else {
        return String::new();
    };
    [text.final_text.as_str(), text.partial.as_str()]
        .into_iter()
        .filter(|value| !value.is_empty())
        .collect::<Vec<_>>()
        .join(" ")
}

pub fn voice_stop() {
    with_com(|| {
        if let Ok(state) = DICTATION.lock() {
            if let Some(dictation) = state.as_ref() {
                let _ = dictation
                    .session
                    .StopAsync()
                    .and_then(|action| action.join());
            }
        }
    });
}
