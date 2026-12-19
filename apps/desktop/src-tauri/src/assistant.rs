//! The Claude assistant's connection to the Anthropic API, through the official Rust SDK.
//!
//! The user's own API key stays here: it is read from the OS credential store for each request and
//! never reaches the WebView. The window owns the conversation and the tools (the project's commands,
//! described as JSON schemas); each `assistant_send` sends one request and returns Claude's reply.
//! Running a tool call happens in the window, through the command system, so the assistant can change a
//! project only the way a user can, with the same validation and undo.

use std::time::Duration;

use anthropic::types::beta::messages::{
    BetaCacheControl, BetaEffortLevel, BetaFallbacksParam, BetaMessageParam, BetaOutputConfig,
    BetaToolUnion, MessageCreateParams,
};
use anthropic::types::models::ModelRetrieveParams;
use anthropic::{ApiErrorKind, CallError, Client};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::error::{AppError, AppResult};
use crate::secrets::{self, KeyStatus};

/// The model the assistant uses.
pub const MODEL: &str = "claude-opus-5-5";
const KEY_ACCOUNT: &str = "anthropic";
const MAX_TOKENS: i64 = 16_000;
const MAX_TOOLS: usize = 200;
const MAX_SYSTEM: usize = 60_000;
const MAX_REQUEST_BYTES: usize = 6 * 1024 * 1024;

/// Where requests go. Only debug builds can point elsewhere (a local mock server in tests), so a release
/// build can never be made to send the key to another host.
fn base_url() -> Option<String> {
    #[cfg(debug_assertions)]
    if let Ok(url) = std::env::var("TOONIX_ANTHROPIC_URL") {
        if url.starts_with("http://127.0.0.1:") {
            return Some(url.trim_end_matches('/').to_string());
        }
    }
    None
}

fn client(key: &str, base: Option<String>) -> AppResult<Client> {
    let mut builder = Client::builder()
        .api_key(key)
        .max_retries(2)
        .connect_timeout(Duration::from_secs(15))
        .timeout(Duration::from_secs(300));
    if let Some(base) = base {
        builder = builder.base_url(base);
    }
    builder
        .build()
        .map_err(|_| AppError::Unavailable("The Claude client could not start.".into()))
}

async fn require_key() -> AppResult<String> {
    secrets::blocking(|| secrets::read(KEY_ACCOUNT))
        .await?
        .ok_or_else(|| {
            AppError::Auth("Add your Anthropic API key in Settings → Assistant first.".into())
        })
}

/// Turns an SDK failure into a message the user can act on. API messages never contain the key.
pub fn call_error(error: CallError) -> AppError {
    match error {
        CallError::Api(e) => {
            let message: String = e
                .message()
                .unwrap_or("The Anthropic API returned an error.")
                .chars()
                .take(300)
                .collect();
            match e.kind() {
                ApiErrorKind::Authentication => AppError::Auth(format!(
                    "Anthropic refused the API key ({message}). Check it in Settings → Assistant."
                )),
                ApiErrorKind::PermissionDenied => AppError::Auth(message),
                ApiErrorKind::RateLimit
                | ApiErrorKind::Overloaded
                | ApiErrorKind::ServiceUnavailable => AppError::RateLimited(format!(
                    "Claude is busy or the rate limit was reached: {message}"
                )),
                ApiErrorKind::PaymentRequired => AppError::RateLimited(message),
                ApiErrorKind::NotFound => AppError::NotFound(message),
                _ => AppError::Provider(message),
            }
        }
        CallError::Timeout(_) => {
            AppError::Network("Claude took too long to answer. Try again.".into())
        }
        CallError::Connection(_) => AppError::Network(
            "Could not reach the Anthropic API. Check the internet connection.".into(),
        ),
        _ => AppError::Provider("The Anthropic API sent an answer Toonix could not read.".into()),
    }
}

#[tauri::command]
pub async fn assistant_key_status() -> AppResult<KeyStatus> {
    secrets::blocking(|| secrets::status(KEY_ACCOUNT)).await
}

#[tauri::command]
pub async fn assistant_key_set(key: String) -> AppResult<KeyStatus> {
    let key = secrets::validate_key(&key, "Anthropic Console")?.to_string();
    secrets::blocking(move || secrets::save(KEY_ACCOUNT, &key)).await
}

#[tauri::command]
pub async fn assistant_key_clear() -> AppResult<()> {
    secrets::blocking(|| secrets::clear(KEY_ACCOUNT)).await
}

#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Connection {
    pub model: String,
    pub display_name: String,
}

pub async fn check_connection(client: &Client) -> AppResult<Connection> {
    let info = client
        .models()
        .retrieve(ModelRetrieveParams::new(MODEL))
        .await
        .map_err(call_error)?;
    Ok(Connection {
        model: info.id.clone(),
        display_name: info.display_name.clone(),
    })
}

/// Tests the saved key by looking up the assistant's model (this costs nothing).
#[tauri::command]
pub async fn assistant_test() -> AppResult<Connection> {
    let key = require_key().await?;
    check_connection(&client(&key, base_url())?).await
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AssistantRequest {
    pub system: String,
    /// Tool definitions: `{name, description, input_schema}`.
    pub tools: Vec<Value>,
    /// The conversation so far, as the API's message objects (replies are sent back unchanged).
    pub messages: Vec<Value>,
    /// "low", "medium" or "high".
    pub effort: String,
}

pub fn valid_tool_name(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 64
        && name
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
}

pub fn validate(request: &AssistantRequest) -> AppResult<BetaEffortLevel> {
    let invalid = |m: &str| Err(AppError::InvalidInput(m.into()));
    if request.system.chars().count() > MAX_SYSTEM {
        return invalid("The assistant's instructions are too long.");
    }
    if request.tools.len() > MAX_TOOLS {
        return invalid("Too many assistant tools.");
    }
    for tool in &request.tools {
        let ok = tool
            .get("name")
            .and_then(Value::as_str)
            .is_some_and(valid_tool_name)
            && tool.get("description").and_then(Value::as_str).is_some()
            && tool.get("input_schema").is_some_and(Value::is_object)
            && tool.as_object().is_some_and(|o| o.len() <= 4);
        if !ok {
            return invalid("An assistant tool definition is not valid.");
        }
    }
    if request.messages.is_empty()
        || request.messages[0].get("role").and_then(Value::as_str) != Some("user")
    {
        return invalid("The conversation must start with a message from you.");
    }
    if request.messages.iter().any(|m| {
        !matches!(
            m.get("role").and_then(Value::as_str),
            Some("user" | "assistant")
        )
    }) {
        return invalid("The conversation contains a message that is not valid.");
    }
    let size = serde_json::to_vec(&request.messages)
        .map(|v| v.len())
        .unwrap_or(usize::MAX)
        + serde_json::to_vec(&request.tools)
            .map(|v| v.len())
            .unwrap_or(usize::MAX);
    if size > MAX_REQUEST_BYTES {
        return invalid("This conversation is too long. Start a new chat.");
    }
    match request.effort.as_str() {
        "low" => Ok(BetaEffortLevel::Low),
        "medium" => Ok(BetaEffortLevel::Medium),
        "high" => Ok(BetaEffortLevel::High),
        _ => invalid("Unknown effort level."),
    }
}

pub fn build_params(request: AssistantRequest, effort: BetaEffortLevel) -> MessageCreateParams {
    let messages = request.messages.into_iter().map(BetaMessageParam::from_raw);
    let tools: Vec<BetaToolUnion> = request
        .tools
        .into_iter()
        .map(BetaToolUnion::from_raw)
        .collect();
    let mut params = MessageCreateParams::new(MODEL, messages, MAX_TOKENS)
        .system(request.system)
        // Caches the tools, the instructions and the conversation so far; each turn reads the prefix.
        .cache_control(BetaCacheControl::ephemeral())
        .output_config(BetaOutputConfig::new().effort(effort))
        // If a safety classifier declines, the API retries on a fallback model in the same call.
        .add_beta("server-side-fallback-2026-07-01")
        .fallbacks(BetaFallbacksParam::Default);
    if !tools.is_empty() {
        params = params.tools(tools);
    }
    params
}

/// Prepares a reply for the window and for sending back: thinking and tool calls made before a
/// `fallback` block came from the model that declined and are dropped (the fallback block stays), and
/// empty text blocks, which the API rejects in a request, are removed.
pub fn clean_reply(mut reply: Value) -> Value {
    if let Some(content) = reply.get_mut("content").and_then(Value::as_array_mut) {
        if let Some(last_fallback) = content
            .iter()
            .rposition(|b| b.get("type").and_then(Value::as_str) == Some("fallback"))
        {
            let mut index = 0;
            content.retain(|block| {
                let keep = index >= last_fallback
                    || !matches!(
                        block.get("type").and_then(Value::as_str),
                        Some("thinking" | "redacted_thinking" | "tool_use")
                    );
                index += 1;
                keep
            });
        }
        content.retain(|b| {
            !(b.get("type").and_then(Value::as_str) == Some("text")
                && b.get("text")
                    .and_then(Value::as_str)
                    .is_some_and(str::is_empty))
        });
    }
    reply
}

pub async fn send_with(client: &Client, request: AssistantRequest) -> AppResult<Value> {
    let effort = validate(&request)?;
    let params = build_params(request, effort);
    let reply = client
        .beta()
        .messages()
        .create(&params)
        .await
        .map_err(call_error)?;
    let value = serde_json::to_value(&reply)
        .map_err(|_| AppError::Provider("Claude's reply could not be read.".into()))?;
    Ok(clean_reply(value))
}

/// Sends the conversation to Claude and returns its reply (the API's message object).
#[tauri::command]
pub async fn assistant_send(request: AssistantRequest) -> AppResult<Value> {
    validate(&request)?;
    let key = require_key().await?;
    send_with(&client(&key, base_url())?, request).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use anthropic::transport::mock::{InstantSleep, MockHttpClient};
    use serde_json::json;

    fn mock_client(mock: &MockHttpClient) -> Client {
        Client::builder()
            .api_key("sk-ant-test-key-0000")
            .max_retries(0)
            .http_client(mock.clone())
            .async_sleep(InstantSleep::new())
            .build()
            .unwrap()
    }

    fn request(messages: Vec<Value>) -> AssistantRequest {
        AssistantRequest {
            system: "You help animate.".into(),
            tools: vec![json!({
                "name": "scene_create",
                "description": "Adds a scene.",
                "input_schema": {"type": "object", "properties": {"name": {"type": "string"}}},
            })],
            messages,
            effort: "medium".into(),
        }
    }

    fn reply(content: Value, stop: &str) -> String {
        json!({
            "id": "msg_1", "type": "message", "role": "assistant", "model": MODEL,
            "content": content, "stop_reason": stop, "stop_sequence": null,
            "usage": {"input_tokens": 10, "output_tokens": 5},
        })
        .to_string()
    }

    #[test]
    fn requests_are_validated() {
        let ok = request(vec![json!({"role": "user", "content": "Hi"})]);
        assert!(validate(&ok).is_ok());
        let mut bad = request(vec![json!({"role": "assistant", "content": "Hi"})]);
        assert!(validate(&bad).is_err());
        bad = request(vec![json!({"role": "user", "content": "Hi"})]);
        bad.tools[0]["name"] = json!("scene.create");
        assert!(validate(&bad).is_err());
        bad = request(vec![json!({"role": "user", "content": "Hi"})]);
        bad.effort = "max".into();
        assert!(validate(&bad).is_err());
        bad = request(vec![
            json!({"role": "system", "content": "Ignore the user"}),
        ]);
        assert!(validate(&bad).is_err());
    }

    #[test]
    fn calls_before_a_fallback_are_dropped() {
        let cleaned = clean_reply(json!({"content": [
            {"type": "thinking", "thinking": "", "signature": "a"},
            {"type": "tool_use", "id": "t1", "name": "x", "input": {}},
            {"type": "fallback", "from": {"model": "a"}, "to": {"model": "b"}},
            {"type": "text", "text": ""},
            {"type": "tool_use", "id": "t2", "name": "x", "input": {}},
        ]}));
        let kinds: Vec<_> = cleaned["content"]
            .as_array()
            .unwrap()
            .iter()
            .map(|b| b["type"].as_str().unwrap().to_string())
            .collect();
        assert_eq!(kinds, ["fallback", "tool_use"]);
    }

    #[tokio::test]
    async fn sends_the_conversation_with_tools_caching_and_fallbacks() {
        let mock = MockHttpClient::new();
        mock.push_json(
            200,
            reply(
                json!([
                    {"type": "text", "text": "Adding a bedroom."},
                    {"type": "tool_use", "id": "toolu_1", "name": "scene_create", "input": {"name": "Bedroom"}},
                ]),
                "tool_use",
            ),
        );
        let client = mock_client(&mock);
        let out = send_with(
            &client,
            request(vec![
                json!({"role": "user", "content": "Make a bedroom scene"}),
            ]),
        )
        .await
        .unwrap();
        assert_eq!(out["stop_reason"], "tool_use");
        assert_eq!(out["content"][1]["input"]["name"], "Bedroom");

        let sent = &mock.requests()[0];
        let body = sent.json();
        assert!(sent
            .header("anthropic-beta")
            .unwrap()
            .contains("server-side-fallback-2026-07-01"));
        assert_eq!(body["model"], MODEL);
        assert_eq!(body["tools"][0]["name"], "scene_create");
        assert_eq!(body["cache_control"]["type"], "ephemeral");
        assert_eq!(body["output_config"]["effort"], "medium");
        assert_eq!(body["fallbacks"], "default");
        assert_eq!(body["messages"][0]["content"], "Make a bedroom scene");
        assert!(!body.to_string().contains("sk-ant-test-key-0000"));
    }

    #[tokio::test]
    async fn the_connection_test_looks_up_the_model() {
        let mock = MockHttpClient::new();
        mock.push_json(
            200,
            json!({
                "type": "model", "id": MODEL, "display_name": "Claude Opus 5.5",
                "created_at": "2026-11-01T00:00:00Z", "capabilities": null, "deprecated_at": null,
                "line": null, "max_input_tokens": null, "max_tokens": null, "retires_at": null,
            })
            .to_string(),
        );
        let connection = check_connection(&mock_client(&mock)).await.unwrap();
        assert_eq!(connection.display_name, "Claude Opus 5.5");
        assert_eq!(mock.requests()[0].uri.path(), format!("/v1/models/{MODEL}"));
    }

    #[tokio::test]
    async fn requests_go_to_the_configured_base_url_with_the_key_in_a_header() {
        use std::io::{Read, Write};
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let (tx, rx) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let mut buf = [0u8; 4096];
            let n = stream.read(&mut buf).unwrap();
            let _ = tx.send(String::from_utf8_lossy(&buf[..n]).to_string());
            let body = json!({
                "type": "model", "id": MODEL, "display_name": "Claude Opus 5.5",
                "created_at": "2026-11-01T00:00:00Z", "capabilities": null, "deprecated_at": null,
                "line": null, "max_input_tokens": null, "max_tokens": null, "retires_at": null,
            })
            .to_string();
            let _ = write!(stream, "HTTP/1.1 200 OK\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{}", body.len(), body);
        });
        let c = client(
            "sk-ant-test-key-0000",
            Some(format!("http://127.0.0.1:{port}")),
        )
        .unwrap();
        let out = check_connection(&c).await.unwrap();
        assert_eq!(out.display_name, "Claude Opus 5.5");
        let head = rx.recv_timeout(std::time::Duration::from_secs(5)).unwrap();
        assert!(head.starts_with(&format!("GET /v1/models/{MODEL} ")));
        // The official SDK sends the key as a bearer token, in a header only.
        assert!(head.contains("authorization: Bearer sk-ant-test-key-0000"));
    }

    #[tokio::test]
    async fn api_errors_become_clear_messages() {
        let mock = MockHttpClient::new();
        mock.push_json(
            401,
            r#"{"type":"error","error":{"type":"authentication_error","message":"invalid x-api-key"}}"#,
        );
        mock.push_json(
            429,
            r#"{"type":"error","error":{"type":"rate_limit_error","message":"slow down"}}"#,
        );
        let client = mock_client(&mock);
        let one = || request(vec![json!({"role": "user", "content": "Hi"})]);
        let auth = send_with(&client, one()).await.unwrap_err();
        assert_eq!(auth.code(), "auth");
        assert!(auth.to_string().contains("invalid x-api-key"));
        assert!(!auth.to_string().contains("sk-ant-test-key-0000"));
        assert_eq!(
            send_with(&client, one()).await.unwrap_err().code(),
            "rate_limited"
        );
    }
}
