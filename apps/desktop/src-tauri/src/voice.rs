//! Voice providers. ElevenLabs today, behind a small provider interface so others can be added.
//!
//! The API key is the user's own. It is kept in the operating system's credential store (Windows
//! Credential Manager, macOS Keychain, Secret Service on Linux), never in the project, never sent to the
//! WebView and never written to logs or error messages. Every network call is made here, with
//! arguments validated before anything leaves the machine.

use std::collections::BTreeMap;
use std::path::Path;
use std::time::Duration;

use serde::{Deserialize, Serialize};

use crate::assets::{store_audio_bytes, ImportedFile};
use crate::error::{AppError, AppResult};
use crate::project::resolve_project_dir;
use crate::secrets::{self, KeyStatus};

const ELEVENLABS_URL: &str = "https://api.elevenlabs.io";
const MAX_TEXT: usize = 5000;

/// Where requests go. Only debug builds can point elsewhere (a local mock server in tests), so a release
/// build can never be made to send the key to another host.
fn base_url() -> String {
    #[cfg(debug_assertions)]
    if let Ok(url) = std::env::var("TOONIX_ELEVENLABS_URL") {
        if url.starts_with("http://127.0.0.1:") {
            return url.trim_end_matches('/').to_string();
        }
    }
    ELEVENLABS_URL.into()
}

/// The voice services Toonix can use. The window, the commands and the project only name a provider;
/// each variant knows its own requests. Adding a service is a new variant and its request functions.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Provider {
    ElevenLabs,
}

impl Provider {
    pub fn parse(name: &str) -> AppResult<Self> {
        match name {
            "elevenlabs" => Ok(Self::ElevenLabs),
            _ => Err(AppError::InvalidInput(format!(
                "Unknown voice provider \"{name}\"."
            ))),
        }
    }

    /// The account name of its key in the credential store.
    pub fn key_name(self) -> &'static str {
        match self {
            Self::ElevenLabs => "elevenlabs",
        }
    }

    pub async fn account(self, key: &str) -> AppResult<Account> {
        match self {
            Self::ElevenLabs => fetch_account(&base_url(), key).await,
        }
    }

    pub async fn voices(self, key: &str) -> AppResult<Vec<VoiceInfo>> {
        match self {
            Self::ElevenLabs => fetch_voices(&base_url(), key).await,
        }
    }

    pub async fn speech(self, key: &str, request: &SpeechRequest) -> AppResult<Vec<u8>> {
        match self {
            Self::ElevenLabs => synthesize(&base_url(), key, request).await,
        }
    }
}

fn require_key(provider: Provider) -> AppResult<String> {
    secrets::read(provider.key_name())?.ok_or_else(|| {
        AppError::Auth("Add your ElevenLabs API key in Settings → Voices first.".into())
    })
}

#[tauri::command]
pub async fn voice_key_status(provider: String) -> AppResult<KeyStatus> {
    let provider = Provider::parse(&provider)?;
    secrets::blocking(move || secrets::status(provider.key_name())).await
}

#[tauri::command]
pub async fn voice_key_set(provider: String, key: String) -> AppResult<KeyStatus> {
    let provider = Provider::parse(&provider)?;
    let key = secrets::validate_key(&key, "ElevenLabs")?.to_string();
    secrets::blocking(move || secrets::save(provider.key_name(), &key)).await
}

#[tauri::command]
pub async fn voice_key_clear(provider: String) -> AppResult<()> {
    let provider = Provider::parse(&provider)?;
    secrets::blocking(move || secrets::clear(provider.key_name())).await
}

// ----------------------------------------------------------------------------------------- Requests

fn client(timeout: Duration) -> AppResult<reqwest::Client> {
    reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(10))
        .timeout(timeout)
        .user_agent(concat!("Toonix/", env!("CARGO_PKG_VERSION")))
        .build()
        .map_err(|_| AppError::Unavailable("The network client could not start.".into()))
}

/// Turns a failed response into a message the user can act on. Uses the provider's own message when it
/// sends one (they never contain the key).
pub fn http_error(status: u16, body: &str) -> AppError {
    let detail = serde_json::from_str::<serde_json::Value>(body)
        .ok()
        .and_then(|v| {
            let d = v.get("detail")?;
            d.get("message")
                .and_then(|m| m.as_str())
                .or_else(|| d.as_str())
                .map(|s| s.chars().take(300).collect::<String>())
        });
    let say = |fallback: &str| detail.clone().unwrap_or_else(|| fallback.to_string());
    match status {
        401 => AppError::Auth(say("ElevenLabs refused the API key. Check it in Settings → Voices.")),
        403 => AppError::Auth(say("This API key is not allowed to do that.")),
        402 | 429 => AppError::RateLimited(say(
            "ElevenLabs says the quota or rate limit is used up. Try again later or check your plan.",
        )),
        404 => AppError::NotFound(say("ElevenLabs does not know that voice.")),
        400 | 422 => AppError::InvalidInput(say("ElevenLabs could not use that request.")),
        _ => AppError::Provider(say(&format!("ElevenLabs answered with an error ({status})."))),
    }
}

fn network_error(err: reqwest::Error) -> AppError {
    if err.is_timeout() {
        AppError::Network("ElevenLabs took too long to answer. Try again.".into())
    } else {
        AppError::Network("Could not reach ElevenLabs. Check the internet connection.".into())
    }
}

async fn get_json<T: for<'de> Deserialize<'de>>(base: &str, key: &str, path: &str) -> AppResult<T> {
    let response = client(Duration::from_secs(20))?
        .get(format!("{base}{path}"))
        .header("xi-api-key", key)
        .send()
        .await
        .map_err(network_error)?;
    let status = response.status().as_u16();
    let body = response.text().await.map_err(network_error)?;
    if !(200..300).contains(&status) {
        return Err(http_error(status, &body));
    }
    serde_json::from_str(&body)
        .map_err(|_| AppError::Provider("ElevenLabs sent an answer Toonix could not read.".into()))
}

// ------------------------------------------------------------------------------------------ Account

#[derive(Debug, Deserialize)]
struct Subscription {
    tier: Option<String>,
    character_count: Option<u64>,
    character_limit: Option<u64>,
    next_character_count_reset_unix: Option<i64>,
}

#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Account {
    pub tier: String,
    pub characters_used: u64,
    pub character_limit: u64,
    pub resets_at: Option<i64>,
}

pub async fn fetch_account(base: &str, key: &str) -> AppResult<Account> {
    let sub: Subscription = get_json(base, key, "/v1/user/subscription").await?;
    Ok(Account {
        tier: sub.tier.unwrap_or_else(|| "unknown".into()),
        characters_used: sub.character_count.unwrap_or(0),
        character_limit: sub.character_limit.unwrap_or(0),
        resets_at: sub.next_character_count_reset_unix,
    })
}

/// Tests the saved key and reports the plan's usage.
#[tauri::command]
pub async fn voice_account(provider: String) -> AppResult<Account> {
    let provider = Provider::parse(&provider)?;
    let key = tauri::async_runtime::spawn_blocking(move || require_key(provider))
        .await
        .map_err(|e| AppError::Unavailable(e.to_string()))??;
    provider.account(&key).await
}

// ------------------------------------------------------------------------------------------- Voices

#[derive(Debug, Deserialize)]
struct VoicesResponse {
    voices: Vec<RawVoice>,
}

#[derive(Debug, Deserialize)]
struct RawVoice {
    voice_id: String,
    name: Option<String>,
    category: Option<String>,
    description: Option<String>,
    labels: Option<BTreeMap<String, serde_json::Value>>,
    preview_url: Option<String>,
}

#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct VoiceInfo {
    pub id: String,
    pub name: String,
    pub category: String,
    pub description: String,
    pub labels: BTreeMap<String, String>,
    pub preview_url: Option<String>,
}

pub async fn fetch_voices(base: &str, key: &str) -> AppResult<Vec<VoiceInfo>> {
    let raw: VoicesResponse = get_json(base, key, "/v1/voices").await?;
    let mut voices: Vec<VoiceInfo> = raw
        .voices
        .into_iter()
        .filter(|v| valid_voice_id(&v.voice_id))
        .map(|v| VoiceInfo {
            name: v
                .name
                .unwrap_or_else(|| v.voice_id.clone())
                .chars()
                .take(200)
                .collect(),
            id: v.voice_id,
            category: v.category.unwrap_or_default(),
            description: v
                .description
                .unwrap_or_default()
                .chars()
                .take(500)
                .collect(),
            labels: v
                .labels
                .unwrap_or_default()
                .into_iter()
                .filter_map(|(k, val)| val.as_str().map(|s| (k, s.to_string())))
                .collect(),
            preview_url: v.preview_url.filter(|u| allowed_preview(u)),
        })
        .collect();
    voices.sort_by_key(|v| v.name.to_lowercase());
    Ok(voices)
}

#[tauri::command]
pub async fn voice_list(provider: String) -> AppResult<Vec<VoiceInfo>> {
    let provider = Provider::parse(&provider)?;
    let key = tauri::async_runtime::spawn_blocking(move || require_key(provider))
        .await
        .map_err(|e| AppError::Unavailable(e.to_string()))??;
    provider.voices(&key).await
}

pub fn valid_voice_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 64 && id.chars().all(|c| c.is_ascii_alphanumeric())
}

/// Voice previews are public sample files on ElevenLabs' storage; nothing else is fetched.
pub fn allowed_preview(url: &str) -> bool {
    let Some(rest) = url.strip_prefix("https://") else {
        #[cfg(debug_assertions)]
        if let Some(base) = std::env::var("TOONIX_ELEVENLABS_URL")
            .ok()
            .filter(|b| b.starts_with("http://127.0.0.1:"))
        {
            return url.starts_with(&format!("{}/", base.trim_end_matches('/')));
        }
        return false;
    };
    let host = rest.split(['/', '?', '#']).next().unwrap_or("");
    host == "storage.googleapis.com" || host == "elevenlabs.io" || host.ends_with(".elevenlabs.io")
}

/// Downloads a voice's public preview sample (no key is sent) for playing in the window.
#[tauri::command]
pub async fn voice_preview(url: String) -> AppResult<tauri::ipc::Response> {
    if !allowed_preview(&url) {
        return Err(AppError::InvalidInput(
            "That preview address is not an ElevenLabs sample.".into(),
        ));
    }
    let response = client(Duration::from_secs(20))?
        .get(&url)
        .send()
        .await
        .map_err(network_error)?;
    let status = response.status().as_u16();
    if !(200..300).contains(&status) {
        return Err(AppError::Provider(format!(
            "The preview could not be downloaded ({status})."
        )));
    }
    let bytes = response.bytes().await.map_err(network_error)?;
    if bytes.len() > 10 * 1024 * 1024 {
        return Err(AppError::TooLarge("The preview is too large.".into()));
    }
    Ok(tauri::ipc::Response::new(bytes.to_vec()))
}

// --------------------------------------------------------------------------------------- Generation

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SpeechRequest {
    pub voice_id: String,
    pub text: String,
    pub model_id: String,
    pub stability: f64,
    pub similarity: f64,
    pub style: f64,
    pub speaker_boost: bool,
    pub speed: f64,
    /// Name for the stored audio (e.g. "Boy — Wait, what?").
    pub name: String,
}

pub fn validate_request(r: &SpeechRequest) -> AppResult<()> {
    if !valid_voice_id(&r.voice_id) {
        return Err(AppError::InvalidInput("That voice ID is not valid.".into()));
    }
    let text = r.text.trim();
    if text.is_empty() {
        return Err(AppError::InvalidInput("There is no text to speak.".into()));
    }
    if text.chars().count() > MAX_TEXT {
        return Err(AppError::InvalidInput(format!(
            "A line can be up to {MAX_TEXT} characters to generate."
        )));
    }
    if r.model_id.is_empty()
        || r.model_id.len() > 64
        || !r
            .model_id
            .chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '_')
    {
        return Err(AppError::InvalidInput("That model is not valid.".into()));
    }
    let unit = |v: f64| (0.0..=1.0).contains(&v);
    if !unit(r.stability)
        || !unit(r.similarity)
        || !unit(r.style)
        || !(0.7..=1.2).contains(&r.speed)
    {
        return Err(AppError::InvalidInput(
            "A speech setting is out of range.".into(),
        ));
    }
    Ok(())
}

pub async fn synthesize(base: &str, key: &str, r: &SpeechRequest) -> AppResult<Vec<u8>> {
    validate_request(r)?;
    let body = serde_json::json!({
        "text": r.text.trim(),
        "model_id": r.model_id,
        "voice_settings": {
            "stability": r.stability,
            "similarity_boost": r.similarity,
            "style": r.style,
            "use_speaker_boost": r.speaker_boost,
            "speed": r.speed,
        },
    });
    let response = client(Duration::from_secs(120))?
        .post(format!(
            "{base}/v1/text-to-speech/{}?output_format=mp3_44100_128",
            r.voice_id
        ))
        .header("xi-api-key", key)
        .header("accept", "audio/mpeg")
        .json(&body)
        .send()
        .await
        .map_err(network_error)?;
    let status = response.status().as_u16();
    if !(200..300).contains(&status) {
        let text = response.text().await.unwrap_or_default();
        return Err(http_error(status, &text));
    }
    Ok(response.bytes().await.map_err(network_error)?.to_vec())
}

/// Generates speech for a line and stores it in the project's audio folder. Returns the stored file;
/// the window adds it to the library and the timeline as one undo step.
#[tauri::command]
pub async fn voice_generate(
    project: String,
    provider: String,
    request: SpeechRequest,
) -> AppResult<ImportedFile> {
    let provider = Provider::parse(&provider)?;
    validate_request(&request)?;
    let dir = resolve_project_dir(Path::new(&project))?;
    let key = tauri::async_runtime::spawn_blocking(move || require_key(provider))
        .await
        .map_err(|e| AppError::Unavailable(e.to_string()))??;
    let bytes = provider.speech(&key, &request).await?;
    let name = request.name;
    tauri::async_runtime::spawn_blocking(move || store_audio_bytes(&dir, &bytes, &name))
        .await
        .map_err(|e| AppError::Unavailable(e.to_string()))?
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{BufRead, BufReader, Read, Write};
    use std::net::TcpListener;
    use std::sync::mpsc;
    use std::thread;

    /// A one-request HTTP server. Returns its address and a receiver for the request it saw.
    fn serve_once(
        status: u16,
        content_type: &str,
        body: Vec<u8>,
    ) -> (String, mpsc::Receiver<String>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = format!("http://{}", listener.local_addr().unwrap());
        let (tx, rx) = mpsc::channel();
        let content_type = content_type.to_string();
        thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let mut reader = BufReader::new(stream.try_clone().unwrap());
            let mut head = String::new();
            let mut length = 0usize;
            loop {
                let mut line = String::new();
                reader.read_line(&mut line).unwrap();
                if line.to_ascii_lowercase().starts_with("content-length:") {
                    length = line[15..].trim().parse().unwrap_or(0);
                }
                if line == "\r\n" || line.is_empty() {
                    break;
                }
                head.push_str(&line);
            }
            let mut payload = vec![0u8; length];
            reader.read_exact(&mut payload).unwrap();
            head.push_str(&String::from_utf8_lossy(&payload));
            let _ = tx.send(head);
            let response = format!(
                "HTTP/1.1 {status} X\r\ncontent-type: {content_type}\r\ncontent-length: {}\r\nconnection: close\r\n\r\n",
                body.len()
            );
            stream.write_all(response.as_bytes()).unwrap();
            stream.write_all(&body).unwrap();
        });
        (addr, rx)
    }

    fn request(text: &str) -> SpeechRequest {
        SpeechRequest {
            voice_id: "abc123".into(),
            text: text.into(),
            model_id: "eleven_multilingual_v2".into(),
            stability: 0.5,
            similarity: 0.75,
            style: 0.0,
            speaker_boost: true,
            speed: 1.0,
            name: "Boy line".into(),
        }
    }

    #[test]
    fn providers_are_parsed() {
        assert_eq!(Provider::parse("elevenlabs").unwrap(), Provider::ElevenLabs);
        assert!(Provider::parse("other").is_err());
    }

    #[test]
    fn requests_are_validated_before_anything_is_sent() {
        assert!(validate_request(&request("Wait, what?")).is_ok());
        assert!(validate_request(&request("   ")).is_err());
        assert!(validate_request(&request(&"a".repeat(5001))).is_err());
        let mut bad = request("Hi");
        bad.voice_id = "../../v1/user".into();
        assert!(validate_request(&bad).is_err());
        let mut fast = request("Hi");
        fast.speed = 2.0;
        assert!(validate_request(&fast).is_err());
        let mut model = request("Hi");
        model.model_id = "Eleven?".into();
        assert!(validate_request(&model).is_err());
    }

    #[test]
    fn errors_say_what_to_do_and_use_the_providers_message() {
        let e = http_error(
            401,
            r#"{"detail":{"status":"invalid_api_key","message":"Invalid API key"}}"#,
        );
        assert_eq!(
            (e.code(), e.to_string().as_str()),
            ("auth", "Invalid API key")
        );
        assert_eq!(http_error(429, "").code(), "rate_limited");
        assert_eq!(http_error(402, "").code(), "rate_limited");
        assert_eq!(
            http_error(422, r#"{"detail":"text too long"}"#).to_string(),
            "text too long"
        );
        assert_eq!(http_error(500, "oops").code(), "provider");
    }

    #[test]
    fn only_elevenlabs_samples_are_fetched_for_previews() {
        assert!(allowed_preview(
            "https://storage.googleapis.com/eleven-public-prod/x.mp3"
        ));
        assert!(allowed_preview("https://api.elevenlabs.io/v1/x.mp3"));
        assert!(!allowed_preview(
            "https://storage.googleapis.com.evil.com/x.mp3"
        ));
        assert!(!allowed_preview("http://storage.googleapis.com/x.mp3"));
        assert!(!allowed_preview("file:///C:/Windows/win.ini"));
    }

    #[tokio::test]
    async fn generates_speech_with_the_key_in_a_header_only() {
        let audio = b"ID3\x03\x00\x00\x00\x00\x00\x00fake mp3".to_vec();
        let (base, seen) = serve_once(200, "audio/mpeg", audio.clone());
        let bytes = synthesize(&base, "sk_secret_key_123", &request("Wait, what?"))
            .await
            .unwrap();
        assert_eq!(bytes, audio);
        let req = seen.recv().unwrap();
        assert!(req.starts_with("POST /v1/text-to-speech/abc123?output_format=mp3_44100_128"));
        assert!(req.contains("xi-api-key: sk_secret_key_123"));
        assert!(req.contains(r#""text":"Wait, what?""#));
        assert!(req.contains(r#""similarity_boost":0.75"#));
        // The key is not in the URL or the body.
        assert_eq!(req.matches("sk_secret_key_123").count(), 1);

        let dir = tempfile::tempdir().unwrap();
        let stored = store_audio_bytes(dir.path(), &bytes, "Boy — Wait, what?").unwrap();
        assert!(stored.file.starts_with("assets/audio/") && stored.file.ends_with(".mp3"));
        assert_eq!(stored.mime, "audio/mpeg");
        assert!(dir.path().join(&stored.file).is_file());
        assert!(
            store_audio_bytes(dir.path(), &bytes, "again")
                .unwrap()
                .reused
        );
        assert!(store_audio_bytes(dir.path(), b"<html>not audio</html>", "x").is_err());
    }

    #[tokio::test]
    async fn lists_voices_and_reads_the_account() {
        let voices = br#"{"voices":[
            {"voice_id":"b2","name":"Bella","category":"premade","labels":{"accent":"american","age":"young"},"preview_url":"https://storage.googleapis.com/p/b.mp3"},
            {"voice_id":"a1","name":"Adam","category":"premade","labels":{},"preview_url":"https://evil.example/p.mp3"},
            {"voice_id":"../bad","name":"Bad"}
        ]}"#;
        let (base, _) = serve_once(200, "application/json", voices.to_vec());
        let list = fetch_voices(&base, "sk_secret_key_123").await.unwrap();
        assert_eq!(
            list.iter().map(|v| v.name.as_str()).collect::<Vec<_>>(),
            ["Adam", "Bella"]
        );
        assert_eq!(list[0].preview_url, None);
        assert_eq!(
            list[1].labels.get("accent").map(String::as_str),
            Some("american")
        );

        let sub = br#"{"tier":"creator","character_count":1200,"character_limit":100000,"next_character_count_reset_unix":1767225600}"#;
        let (base, _) = serve_once(200, "application/json", sub.to_vec());
        let account = fetch_account(&base, "sk_secret_key_123").await.unwrap();
        assert_eq!(account.tier, "creator");
        assert_eq!(
            (account.characters_used, account.character_limit),
            (1200, 100000)
        );

        let (base, _) = serve_once(
            401,
            "application/json",
            br#"{"detail":{"message":"Invalid API key"}}"#.to_vec(),
        );
        let err = fetch_account(&base, "sk_wrong_key_000").await.unwrap_err();
        assert_eq!(err.code(), "auth");
        assert!(!err.to_string().contains("sk_wrong_key_000"));
    }
}
