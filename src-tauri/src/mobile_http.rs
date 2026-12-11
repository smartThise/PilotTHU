use base64::Engine;
use cookie_store::CookieStore;
use reqwest::header::{HeaderMap, HeaderName, HeaderValue, COOKIE, LOCATION, SET_COOKIE};
use reqwest::Method;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::Duration;
use url::Url;

const MAX_REDIRECTS: usize = 8;
const MAX_BODY_BYTES: usize = 10 * 1024 * 1024;
const ALLOWED_HTTPS_SUFFIXES: &[&str] = &[
    "tsinghua.edu.cn",
    "thusaac.com",
    "yuketang.cn",
    "rainclassroom.com",
];

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NativeFetchRequest {
    pub url: String,
    pub method: Option<String>,
    pub headers: Option<HashMap<String, String>>,
    pub body: Option<String>,
    pub body_base64: Option<String>,
    pub follow_redirects: Option<bool>,
    pub timeout_ms: Option<u64>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NativeFetchResponse {
    pub status: u16,
    pub url: String,
    pub headers: HashMap<String, String>,
    pub body: String,
    pub body_base64: Option<String>,
    pub session_generation: u64,
}

#[derive(Debug, Serialize, Deserialize)]
struct StoredCookieEntry {
    raw: String,
    request_url: String,
}

pub struct MobileHttpBridge {
    client: reqwest::Client,
    session: Mutex<CookieSession>,
    jar_path: PathBuf,
}

struct CookieSession {
    jar: CookieStore,
    generation: u64,
}

impl MobileHttpBridge {
    #[cfg(target_os = "android")]
    pub(crate) fn client(&self) -> &reqwest::Client {
        &self.client
    }

    pub fn new(data_dir: &Path) -> Self {
        let jar_path = data_dir.join("mobile-cookies.json");
        let jar = load_jar(&jar_path);
        let client = reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .timeout(Duration::from_secs(30))
            .build()
            .expect("failed to construct rustls reqwest client");
        Self {
            client,
            session: Mutex::new(CookieSession { jar, generation: 0 }),
            jar_path,
        }
    }

    pub async fn fetch(&self, req: NativeFetchRequest) -> Result<NativeFetchResponse, String> {
        let generation = self.session.lock().map_err(|_| "SESSION_UNAVAILABLE")?.generation;
        let mut current_url = Url::parse(req.url.trim()).map_err(|_| "INVALID_URL".to_string())?;
        let mut method = req
            .method
            .as_deref()
            .unwrap_or("GET")
            .trim()
            .to_uppercase()
            .parse::<Method>()
            .map_err(|_| "INVALID_METHOD".to_string())?;

        let mut payload_bytes: Option<Vec<u8>> = if let Some(b64) = req.body_base64.as_deref() {
            let decoded = base64::engine::general_purpose::STANDARD
                .decode(b64)
                .map_err(|_| "INVALID_BASE64_BODY".to_string())?;
            if decoded.len() > MAX_BODY_BYTES {
                return Err("REQUEST_BODY_TOO_LARGE".to_string());
            }
            Some(decoded)
        } else if let Some(text) = req.body {
            if text.len() > MAX_BODY_BYTES {
                return Err("REQUEST_BODY_TOO_LARGE".to_string());
            }
            Some(text.into_bytes())
        } else {
            None
        };

        let body_preview = payload_bytes
            .as_deref()
            .and_then(|b| std::str::from_utf8(b).ok())
            .unwrap_or("");
        validate_url_and_payload(&current_url, body_preview)?;

        let follow = req.follow_redirects.unwrap_or(true);
        let timeout = Duration::from_millis(req.timeout_ms.unwrap_or(20_000).clamp(1_500, 60_000));
        let mut extra_headers = HeaderMap::new();
        if let Some(map) = req.headers {
            for (k, v) in map {
                let lower = k.trim().to_ascii_lowercase();
                if lower == "cookie" || lower == "host" || lower == "content-length" {
                    continue;
                }
                if let (Ok(name), Ok(val)) = (
                    HeaderName::from_bytes(lower.as_bytes()),
                    HeaderValue::from_str(v.trim()),
                ) {
                    extra_headers.insert(name, val);
                }
            }
        }

        let mut redirects = 0usize;
        loop {
            let mut builder = self
                .client
                .request(method.clone(), current_url.clone())
                .timeout(timeout)
                .headers(extra_headers.clone());

            if let Some(cookie_header) = self.cookie_header_for(&current_url, generation)? {
                if let Ok(val) = HeaderValue::from_str(&cookie_header) {
                    builder = builder.header(COOKIE, val);
                }
            }
            if let Some(bytes) = payload_bytes.clone() {
                builder = builder.body(bytes);
            }

            let resp = builder
                .send()
                .await
                .map_err(|_| "NETWORK_REQUEST_FAILED".to_string())?;
            self.store_response_cookies(&current_url, resp.headers(), generation)?;

            let status = resp.status();
            if follow && status.is_redirection() {
                if redirects >= MAX_REDIRECTS {
                    return Err("TOO_MANY_REDIRECTS".to_string());
                }
                if let Some(loc) = resp.headers().get(LOCATION).and_then(|v| v.to_str().ok()) {
                    let next_url = current_url
                        .join(loc.trim())
                        .map_err(|_| "INVALID_REDIRECT_URL".to_string())?;
                    if status.as_u16() == 303
                        || ((status.as_u16() == 301 || status.as_u16() == 302)
                            && method == Method::POST)
                    {
                        method = Method::GET;
                        payload_bytes = None;
                        extra_headers.remove("content-type");
                    }
                    if next_url.origin() != current_url.origin() {
                        extra_headers.remove("authorization");
                    }
                    validate_url_and_payload(&next_url, payload_bytes.as_deref()
                        .and_then(|bytes| std::str::from_utf8(bytes).ok()).unwrap_or(""))?;
                    current_url = next_url;
                    redirects += 1;
                    continue;
                }
            }

            let mut out_headers = HashMap::new();
            for (name, val) in resp.headers() {
                let key = name.as_str().to_ascii_lowercase();
                if key == "set-cookie" {
                    continue;
                }
                if let Ok(s) = val.to_str() {
                    out_headers.insert(key, s.to_string());
                }
            }
            let bytes = resp
                .bytes()
                .await
                .map_err(|_| "NETWORK_BODY_FAILED".to_string())?;
            if bytes.len() > MAX_BODY_BYTES {
                return Err("RESPONSE_BODY_TOO_LARGE".to_string());
            }
            if self.session.lock().map_err(|_| "SESSION_UNAVAILABLE")?.generation != generation {
                return Err("AUTH_SESSION_CHANGED".into());
            }
            let (body, body_base64) = match String::from_utf8(bytes.to_vec()) {
                Ok(text) => (text, None),
                Err(_) => (
                    String::new(),
                    Some(base64::engine::general_purpose::STANDARD.encode(&bytes)),
                ),
            };
            return Ok(NativeFetchResponse {
                status: status.as_u16(),
                url: current_url.to_string(),
                headers: out_headers,
                body,
                body_base64,
                session_generation: generation,
            });
        }
    }

    fn cookie_header_for(&self, url: &Url, generation: u64) -> Result<Option<String>, String> {
        let guard = self.session.lock().map_err(|_| "SESSION_UNAVAILABLE")?;
        if guard.generation != generation {
            return Err("AUTH_SESSION_CHANGED".into());
        }
        let pairs: Vec<String> = guard
            .jar
            .get_request_values(url)
            .map(|(k, v)| format!("{k}={v}"))
            .collect();
        Ok((!pairs.is_empty()).then(|| pairs.join("; ")))
    }

    fn store_response_cookies(&self, url: &Url, headers: &HeaderMap, generation: u64) -> Result<(), String> {
        let mut guard = self.session.lock().map_err(|_| "SESSION_UNAVAILABLE")?;
        if guard.generation != generation {
            return Err("AUTH_SESSION_CHANGED".into());
        }
        let mut changed = false;
        for val in headers.get_all(SET_COOKIE) {
            if let Ok(raw) = val.to_str() {
                if guard.jar.parse(raw, url).is_ok() {
                    changed = true;
                }
            }
        }
        if changed {
            let _ = save_jar(&self.jar_path, &guard.jar);
        }
        Ok(())
    }

    fn clear(&self) -> Result<(), String> {
        let mut guard = self.session.lock().map_err(|_| "SESSION_UNAVAILABLE")?;
        guard.generation += 1;
        guard.jar.clear();
        save_jar(&self.jar_path, &guard.jar).map_err(|_| "SESSION_STORAGE_FAILED".into())
    }

    fn seed_campus_cookie(&self, url: &str, path: &str, pair: &str, generation: u64) -> Result<(), String> {
        let mut url = Url::parse(url).map_err(|_| "INVALID_URL")?;
        // A logical HTTP campus origin is accessed only through its scoped
        // HTTPS WebVPN path. Keep this mirror Secure as well.
        if url.scheme() == "http" {
            url.set_scheme("https").map_err(|_| "INVALID_URL")?;
        }
        validate_url(&url)?;
        let permitted = match url.host_str() {
            Some("webvpn.tsinghua.edu.cn") => {
                let mut parts = path.split('/');
                parts.next() == Some("")
                    && matches!(parts.next(), Some("http" | "https"))
                    && parts.next().is_some_and(|hex| hex.len() >= 32 && hex.bytes().all(|c| c.is_ascii_hexdigit()))
                    && parts.next() == Some("")
                    && parts.next().is_none()
            }
            Some("id.tsinghua.edu.cn" | "oauth.tsinghua.edu.cn") => false,
            Some(host) => host.ends_with(".tsinghua.edu.cn") && path == "/",
            None => false,
        };
        let name = pair.split_once('=').map(|(name, _)| name).unwrap_or("");
        if !permitted || url.path() != path || url.port().is_some() || url.query().is_some()
            || pair.len() > 8192 || !pair.bytes().all(|c| c.is_ascii_graphic() && c != b';')
            || name.is_empty() || matches!(name, "wengine_vpn_ticket" | "heartbeat" | "refresh") || name.starts_with("show_")
        {
            return Err("CAMPUS_COOKIE_REJECTED".into());
        }
        let mut guard = self.session.lock().map_err(|_| "SESSION_UNAVAILABLE")?;
        if guard.generation != generation {
            return Err("AUTH_SESSION_CHANGED".into());
        }
        guard.jar.parse(&format!("{pair}; Path={path}; Secure"), &url)
            .map_err(|_| "CAMPUS_COOKIE_REJECTED")?;
        save_jar(&self.jar_path, &guard.jar).map_err(|_| "SESSION_STORAGE_FAILED".into())
    }
}

pub fn validate_url(url: &Url) -> Result<(), String> {
    if !url.username().is_empty() || url.password().is_some() {
        return Err("URL_USERINFO_REJECTED".to_string());
    }
    let host = url
        .host_str()
        .ok_or_else(|| "URL_HOST_MISSING".to_string())?
        .to_ascii_lowercase();
    if url.scheme() == "http" && host == "166.111.236.164" && url.port() == Some(6080) {
        return Ok(());
    }
    if url.scheme() != "https" {
        return Err("HTTPS_REQUIRED".to_string());
    }
    let allowed = ALLOWED_HTTPS_SUFFIXES
        .iter()
        .any(|suffix| host == *suffix || host.ends_with(&format!(".{suffix}")));
    if !allowed {
        return Err("HOST_NOT_ALLOWED".to_string());
    }
    Ok(())
}

pub fn validate_url_and_payload(url: &Url, body_text: &str) -> Result<(), String> {
    validate_url(url)?;
    let has_id_pass = body_text.starts_with("i_pass=") || body_text.contains("&i_pass=");
    if has_id_pass && url.host_str().map(|h| h.eq_ignore_ascii_case("id.tsinghua.edu.cn")) != Some(true) {
        return Err("CREDENTIAL_TARGET_REJECTED".to_string());
    }
    Ok(())
}

fn load_jar(path: &Path) -> CookieStore {
    let mut store = CookieStore::default();
    let Ok(raw) = fs::read_to_string(path) else {
        return store;
    };
    let Ok(entries) = serde_json::from_str::<Vec<StoredCookieEntry>>(&raw) else {
        return store;
    };
    for entry in entries {
        if let Ok(url) = Url::parse(&entry.request_url) {
            let _ = store.parse(&entry.raw, &url);
        }
    }
    store
}

fn save_jar(path: &Path, store: &CookieStore) -> Result<(), std::io::Error> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let mut entries = Vec::new();
    for cookie in store.iter_unexpired() {
        let Some(domain) = cookie.domain.as_cow() else {
            continue;
        };
        let host = domain.trim_start_matches('.');
        if host.is_empty() {
            continue;
        }
        let scheme = if cookie.secure().unwrap_or(false) { "https" } else { "http" };
        let path_str: &str = &cookie.path;
        let request_url = format!("{scheme}://{host}{path_str}");
        entries.push(StoredCookieEntry {
            raw: cookie.to_string(),
            request_url,
        });
    }
    let json = serde_json::to_string(&entries).unwrap_or_else(|_| "[]".to_string());
    let tmp = path.with_extension("json.tmp");
    fs::write(&tmp, json)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(&tmp, fs::Permissions::from_mode(0o600));
    }
    fs::rename(&tmp, path)?;
    Ok(())
}

#[tauri::command]
pub async fn pilot_native_fetch(
    bridge: tauri::State<'_, MobileHttpBridge>,
    request: NativeFetchRequest,
) -> Result<NativeFetchResponse, String> {
    bridge.fetch(request).await
}

#[tauri::command]
pub fn pilot_native_clear_session(bridge: tauri::State<'_, MobileHttpBridge>) -> Result<(), String> {
    bridge.clear()
}

#[tauri::command]
pub fn pilot_native_seed_campus_cookie(
    bridge: tauri::State<'_, MobileHttpBridge>,
    url: String,
    path: String,
    pair: String,
    generation: u64,
) -> Result<(), String> {
    bridge.seed_campus_cookie(&url, &path, &pair, generation)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn allows_tsinghua_https_hosts() {
        assert!(validate_url(&Url::parse("https://learn.tsinghua.edu.cn/").unwrap()).is_ok());
        assert!(validate_url(&Url::parse("https://pro.yuketang.cn/api").unwrap()).is_ok());
        assert!(validate_url(&Url::parse("http://166.111.236.164:6080/").unwrap()).is_ok());
    }

    #[test]
    fn rejects_disallowed_hosts_and_plain_http() {
        assert_eq!(
            validate_url(&Url::parse("https://evil.example.com/").unwrap()),
            Err("HOST_NOT_ALLOWED".to_string())
        );
        assert_eq!(
            validate_url(&Url::parse("http://learn.tsinghua.edu.cn/").unwrap()),
            Err("HTTPS_REQUIRED".to_string())
        );
        assert_eq!(
            validate_url(&Url::parse("https://user:pass@id.tsinghua.edu.cn/").unwrap()),
            Err("URL_USERINFO_REJECTED".to_string())
        );
    }

    #[test]
    fn rejects_credential_post_off_identity_host() {
        let learn = Url::parse("https://learn.tsinghua.edu.cn/login").unwrap();
        let id = Url::parse("https://id.tsinghua.edu.cn/do/off/ui/auth/login/check").unwrap();
        assert_eq!(
            validate_url_and_payload(&learn, "i_user=2024&i_pass=secret"),
            Err("CREDENTIAL_TARGET_REJECTED".to_string())
        );
        assert!(validate_url_and_payload(&id, "i_user=2024&i_pass=secret").is_ok());
    }

    #[test]
    fn persists_cookie_jar_roundtrip() {
        let dir = std::env::temp_dir().join(format!("pilotthu-jar-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let jar_path = dir.join("mobile-cookies.json");
        let url = Url::parse("https://learn.tsinghua.edu.cn/f/wlxt/index").unwrap();

        let mut store = CookieStore::default();
        store
            .parse("SESSION=abc123; Path=/; Secure; HttpOnly; Max-Age=3600", &url)
            .unwrap();
        save_jar(&jar_path, &store).unwrap();

        let restored = load_jar(&jar_path);
        let vals: Vec<(&str, &str)> = restored.get_request_values(&url).collect();
        assert_eq!(vals, vec![("SESSION", "abc123")]);
        let _ = fs::remove_dir_all(&dir);
    }
}
