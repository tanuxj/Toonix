//! Other AI providers for the assistant: anything that speaks the OpenAI-style chat API (OpenAI, xAI
//! Grok, DeepSeek, Google Gemini, Mistral, Groq, OpenRouter, and local servers such as Ollama or
//! LM Studio).
//!
//! The window keeps one conversation format (Anthropic-style messages and tools). This module turns a
//! request into `chat/completions` and the answer back into the same message shape, so the assistant's
//! loop, tools, confirmations and undo work the same whichever provider answers. Keys stay here: they
//! are read from the OS credential store per request, sent only in the `Authorization` header to the
//! provider's own host, and never returned to the window, logged, or put in errors.

use std::time::Duration;

use reqwest::{StatusCode, Url};
use serde::Serialize;
use serde_json::{json, Map, Value};

use crate::assistant::{validate, AssistantRequest};
use crate::error::{AppError, AppResult};
use crate::secrets::{self, KeyStatus};

/// `(id, name, API base)` of the ready-made providers. "custom" is the user's own address.
const PROVIDERS: &[(&str, &str, &str)] = &[
    ("openai", "OpenAI", "https://api.openai.com/v1"),
    ("xai", "xAI Grok", "https://api.x.ai/v1"),
    ("deepseek", "DeepSeek", "https://api.deepseek.com"),
    (
        "gemini",
        "Google Gemini",
        "https://generativelanguage.googleapis.com/v1beta/openai",
    ),
    ("mistral", "Mistral", "https://api.mistral.ai/v1"),
    ("groq", "Groq", "https://api.groq.com/openai/v1"),
    ("openrouter", "OpenRouter", "https://openrouter.ai/api/v1"),
];
const CUSTOM: &str = "custom";

/// A resolved provider: where requests go, what to call it in messages, and where its key is kept.
struct Target {
    id: String,
    name: String,
    base: String,
}

impl Target {
    fn account(&self) -> String {
        format!("llm-{}", self.id)
    }
}

/// A custom address must be https, or http to this computer (Ollama, LM Studio, llama.cpp), with no
/// login, query or fragment in it.
pub fn clean_base_url(raw: &str) -> AppResult<String> {
    let bad = |m: &str| Err(AppError::InvalidInput(m.into()));
    let raw = raw.trim();
    if raw.is_empty() || raw.len() > 300 {
        return bad("Enter the provider's address, for example http://localhost:11434/v1.");
    }
    let Ok(url) = Url::parse(raw) else {
        return bad("That address is not valid. Use something like https://api.example.com/v1.");
    };
    let local = matches!(
        url.host_str(),
        Some("localhost" | "127.0.0.1" | "[::1]" | "::1")
    );
    match url.scheme() {
        "https" => {}
        "http" if local => {}
        _ => {
            return bad(
                "The address must start with https:// (http:// is only allowed for this computer).",
            )
        }
    }
    if url.host_str().is_none()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
    {
        return bad("The address must be a plain URL without a login, query or fragment.");
    }
    Ok(raw.trim_end_matches('/').to_string())
}

fn target(provider: &str, base_url: Option<&str>) -> AppResult<Target> {
    if provider == CUSTOM {
        return Ok(Target {
            id: CUSTOM.into(),
            name: "The provider".into(),
            base: clean_base_url(base_url.unwrap_or(""))?,
        });
    }
    PROVIDERS
        .iter()
        .find(|(id, _, _)| *id == provider)
        .map(|(id, name, base)| Target {
            id: (*id).into(),
            name: (*name).into(),
            base: (*base).into(),
        })
        .ok_or_else(|| AppError::InvalidInput("Unknown AI provider.".into()))
}

fn valid_model(model: &str) -> AppResult<&str> {
    let model = model.trim();
    let ok = !model.is_empty()
        && model.len() <= 120
        && model
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || "._:/-@".contains(c));
    if ok {
        Ok(model)
    } else {
        Err(AppError::InvalidInput(
            "Enter the model name, for example gpt-5 or deepseek-chat.".into(),
        ))
    }
}

async fn read_key(target: &Target) -> AppResult<Option<String>> {
    let account = target.account();
    secrets::blocking(move || secrets::read(&account)).await
}

fn http() -> AppResult<reqwest::Client> {
    reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(15))
        .timeout(Duration::from_secs(300))
        // A redirect could carry the key to another host.
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|_| AppError::Unavailable("The network client could not start.".into()))
}

// ------------------------------------------------------------------------------------------ Keys

#[tauri::command]
pub async fn llm_key_status(provider: String) -> AppResult<KeyStatus> {
    let account = target(&provider, Some("https://placeholder.invalid"))?.account();
    secrets::blocking(move || secrets::status(&account)).await
}

#[tauri::command]
pub async fn llm_key_set(provider: String, key: String) -> AppResult<KeyStatus> {
    let target = target(&provider, Some("https://placeholder.invalid"))?;
    let key = secrets::validate_key(&key, &format!("{} account", target.name))?.to_string();
    let account = target.account();
    secrets::blocking(move || secrets::save(&account, &key)).await
}

#[tauri::command]
pub async fn llm_key_clear(provider: String) -> AppResult<()> {
    let account = target(&provider, Some("https://placeholder.invalid"))?.account();
    secrets::blocking(move || secrets::clear(&account)).await
}

// ------------------------------------------------------------------------------ Errors and replies

/// The provider's own message from an error body (`{"error":{"message":…}}` or `{"error":"…"}`).
fn api_message(body: &str) -> Option<String> {
    let value: Value = serde_json::from_str(body).ok()?;
    let error = value.get("error").unwrap_or(&value);
    let text = error
        .get("message")
        .and_then(Value::as_str)
        .or_else(|| error.as_str())?;
    Some(text.chars().take(300).collect())
}

fn status_error(target: &Target, status: StatusCode, body: &str) -> AppError {
    let message = api_message(body);
    let said = message.clone().unwrap_or_default();
    match status.as_u16() {
        401 | 403 => AppError::Auth(format!(
            "{} refused the API key{}. Check it in Settings → Assistant.",
            target.name,
            if said.is_empty() {
                String::new()
            } else {
                format!(" ({said})")
            }
        )),
        402 | 429 | 503 | 529 => AppError::RateLimited(format!(
            "{} is busy, out of credit or the rate limit was reached{}",
            target.name,
            if said.is_empty() {
                ".".into()
            } else {
                format!(": {said}")
            }
        )),
        404 => AppError::NotFound(if said.is_empty() {
            format!("{} does not know that model or address.", target.name)
        } else {
            said
        }),
        _ => AppError::Provider(if said.is_empty() {
            format!("{} returned an error ({}).", target.name, status.as_u16())
        } else {
            said
        }),
    }
}

fn network_error(target: &Target, err: &reqwest::Error) -> AppError {
    if err.is_timeout() {
        AppError::Network(format!(
            "{} took too long to answer. Try again.",
            target.name
        ))
    } else {
        AppError::Network(format!(
            "Could not reach {}. Check the internet connection{}.",
            target.name,
            if target.id == CUSTOM {
                " and the address"
            } else {
                ""
            }
        ))
    }
}

/// Plain text of a `tool_result` block's content (a string, or a list of text blocks).
fn result_text(content: &Value) -> String {
    match content {
        Value::String(s) => s.clone(),
        Value::Array(blocks) => blocks
            .iter()
            .filter_map(|b| b.get("text").and_then(Value::as_str))
            .collect::<Vec<_>>()
            .join("\n"),
        _ => String::new(),
    }
}

/// Anthropic-style messages -> chat messages. Tool results become `tool` messages right after the
/// assistant message that made the calls; thinking blocks (other providers' own) are dropped.
pub fn chat_messages(system: &str, messages: &[Value]) -> Vec<Value> {
    let mut out = vec![json!({"role": "system", "content": system})];
    for message in messages {
        let role = message
            .get("role")
            .and_then(Value::as_str)
            .unwrap_or("user");
        let blocks: Vec<Value> = match message.get("content") {
            Some(Value::String(text)) => vec![json!({"type": "text", "text": text})],
            Some(Value::Array(blocks)) => blocks.clone(),
            _ => Vec::new(),
        };
        if role == "assistant" {
            let mut text = String::new();
            let mut calls = Vec::new();
            for block in &blocks {
                match block.get("type").and_then(Value::as_str) {
                    Some("text") => {
                        if let Some(t) = block.get("text").and_then(Value::as_str) {
                            if !text.is_empty() {
                                text.push('\n');
                            }
                            text.push_str(t);
                        }
                    }
                    Some("tool_use") => calls.push(json!({
                        "id": block.get("id").cloned().unwrap_or(Value::Null),
                        "type": "function",
                        "function": {
                            "name": block.get("name").cloned().unwrap_or(Value::Null),
                            "arguments": block.get("input").map_or("{}".to_string(), Value::to_string),
                        }
                    })),
                    _ => {}
                }
            }
            let mut msg = Map::new();
            msg.insert("role".into(), json!("assistant"));
            msg.insert(
                "content".into(),
                if text.is_empty() {
                    Value::Null
                } else {
                    json!(text)
                },
            );
            if !calls.is_empty() {
                msg.insert("tool_calls".into(), Value::Array(calls));
            }
            out.push(Value::Object(msg));
        } else {
            let mut texts = Vec::new();
            for block in &blocks {
                match block.get("type").and_then(Value::as_str) {
                    Some("tool_result") => {
                        let mut text = result_text(block.get("content").unwrap_or(&Value::Null));
                        if block.get("is_error").and_then(Value::as_bool) == Some(true) {
                            text = format!("Error: {text}");
                        }
                        out.push(json!({
                            "role": "tool",
                            "tool_call_id": block.get("tool_use_id").cloned().unwrap_or(Value::Null),
                            "content": text,
                        }));
                    }
                    Some("text") => {
                        if let Some(t) = block.get("text").and_then(Value::as_str) {
                            texts.push(t.to_string());
                        }
                    }
                    _ => {}
                }
            }
            if !texts.is_empty() {
                out.push(json!({"role": "user", "content": texts.join("\n\n")}));
            }
        }
    }
    out
}

fn chat_tools(tools: &[Value]) -> Vec<Value> {
    tools
        .iter()
        .map(|t| {
            json!({
                "type": "function",
                "function": {
                    "name": t.get("name"),
                    "description": t.get("description"),
                    "parameters": t.get("input_schema"),
                }
            })
        })
        .collect()
}

pub fn chat_body(model: &str, request: &AssistantRequest) -> Value {
    let mut body = json!({
        "model": model,
        "messages": chat_messages(&request.system, &request.messages),
    });
    if !request.tools.is_empty() {
        body["tools"] = Value::Array(chat_tools(&request.tools));
    }
    body
}

/// A chat completion -> the assistant message shape the window already understands.
pub fn assistant_reply(body: &Value) -> AppResult<Value> {
    let choice = body
        .get("choices")
        .and_then(Value::as_array)
        .and_then(|c| c.first())
        .ok_or_else(|| {
            AppError::Provider("The provider sent an answer Toonix could not read.".into())
        })?;
    let message = choice.get("message").unwrap_or(&Value::Null);
    let mut content = Vec::new();
    if let Some(text) = message.get("content").and_then(Value::as_str) {
        if !text.trim().is_empty() {
            content.push(json!({"type": "text", "text": text}));
        }
    }
    let mut has_calls = false;
    for call in message
        .get("tool_calls")
        .and_then(Value::as_array)
        .map_or(&[][..], Vec::as_slice)
    {
        let function = call.get("function").unwrap_or(&Value::Null);
        let raw = function
            .get("arguments")
            .and_then(Value::as_str)
            .unwrap_or("");
        // Bad arguments still go to the window, which rejects them and tells the model what was wrong.
        let input = if raw.trim().is_empty() {
            json!({})
        } else {
            serde_json::from_str::<Value>(raw)
                .ok()
                .filter(Value::is_object)
                .unwrap_or_else(
                    || json!({"_unreadable_arguments": raw.chars().take(200).collect::<String>()}),
                )
        };
        content.push(json!({
            "type": "tool_use",
            "id": call.get("id").and_then(Value::as_str).unwrap_or("call"),
            "name": function.get("name").and_then(Value::as_str).unwrap_or(""),
            "input": input,
        }));
        has_calls = true;
    }
    let stop_reason = match choice.get("finish_reason").and_then(Value::as_str) {
        _ if has_calls => "tool_use",
        Some("length") => "max_tokens",
        Some("content_filter") => "refusal",
        _ => "end_turn",
    };
    Ok(json!({
        "id": body.get("id").and_then(Value::as_str).unwrap_or("chat"),
        "role": "assistant",
        "content": content,
        "stop_reason": stop_reason,
    }))
}

// ---------------------------------------------------------------------------------------- Commands

#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct LlmConnection {
    /// How many models the provider lists (0 when it does not list them).
    pub models: usize,
    /// Whether the chosen model is among them (true when the list is unavailable).
    pub model_found: bool,
}

/// Looks the provider up (`GET /models`, free) with the saved key and checks the chosen model.
#[tauri::command]
pub async fn llm_test(
    provider: String,
    base_url: Option<String>,
    model: String,
) -> AppResult<LlmConnection> {
    let target = target(&provider, base_url.as_deref())?;
    let model = valid_model(&model)?.to_string();
    let key = read_key(&target).await?;
    if key.is_none() && target.id != CUSTOM {
        return Err(AppError::Auth(format!(
            "Add your {} API key in Settings → Assistant first.",
            target.name
        )));
    }
    let mut req = http()?.get(format!("{}/models", target.base));
    if let Some(key) = &key {
        req = req.bearer_auth(key);
    }
    let response = req.send().await.map_err(|e| network_error(&target, &e))?;
    let status = response.status();
    let text = response
        .text()
        .await
        .map_err(|e| network_error(&target, &e))?;
    if !status.is_success() {
        return Err(status_error(&target, status, &text));
    }
    let listed: Vec<String> = serde_json::from_str::<Value>(&text)
        .ok()
        .and_then(|v| v.get("data").and_then(Value::as_array).cloned())
        .map(|items| {
            items
                .iter()
                .filter_map(|m| m.get("id").and_then(Value::as_str))
                // Gemini names models "models/gemini-…".
                .map(|id| id.trim_start_matches("models/").to_string())
                .collect()
        })
        .unwrap_or_default();
    Ok(LlmConnection {
        models: listed.len(),
        model_found: listed.is_empty() || listed.contains(&model),
    })
}

/// Sends the conversation to the chosen provider and returns its reply in the assistant message shape.
#[tauri::command]
pub async fn llm_send(
    provider: String,
    base_url: Option<String>,
    model: String,
    request: AssistantRequest,
) -> AppResult<Value> {
    validate(&request)?;
    let target = target(&provider, base_url.as_deref())?;
    let model = valid_model(&model)?.to_string();
    let key = read_key(&target).await?;
    if key.is_none() && target.id != CUSTOM {
        return Err(AppError::Auth(format!(
            "Add your {} API key in Settings → Assistant first.",
            target.name
        )));
    }
    let mut req = http()?
        .post(format!("{}/chat/completions", target.base))
        .json(&chat_body(&model, &request));
    if let Some(key) = &key {
        req = req.bearer_auth(key);
    }
    let response = req.send().await.map_err(|e| network_error(&target, &e))?;
    let status = response.status();
    let text = response
        .text()
        .await
        .map_err(|e| network_error(&target, &e))?;
    if !status.is_success() {
        return Err(status_error(&target, status, &text));
    }
    let body: Value = serde_json::from_str(&text).map_err(|_| {
        AppError::Provider(format!(
            "{} sent an answer Toonix could not read.",
            target.name
        ))
    })?;
    assistant_reply(&body)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Read, Write};
    use std::net::TcpListener;

    #[test]
    fn custom_addresses_are_checked() {
        assert_eq!(
            clean_base_url(" http://localhost:11434/v1/ ").unwrap(),
            "http://localhost:11434/v1"
        );
        assert!(clean_base_url("https://api.example.com/v1").is_ok());
        for bad in [
            "",
            "http://example.com/v1",
            "ftp://localhost/v1",
            "https://user:pw@example.com",
            "https://example.com/v1?key=1",
            "not a url",
        ] {
            assert!(clean_base_url(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn providers_resolve_and_models_are_checked() {
        for (id, _, base) in PROVIDERS {
            let t = target(id, None).unwrap();
            assert!(t.base.starts_with("https://") && t.base == *base);
            assert_eq!(t.account(), format!("llm-{id}"));
        }
        assert!(target("custom", None).is_err());
        assert!(target("nope", None).is_err());
        assert!(valid_model("gpt-5").is_ok() && valid_model("deepseek-chat").is_ok());
        assert!(valid_model("llama3.1:8b").is_ok() && valid_model("models/gemini-2.5-pro").is_ok());
        assert!(valid_model("").is_err() && valid_model("bad model").is_err());
    }

    #[test]
    fn a_conversation_becomes_chat_messages_and_back() {
        let messages = vec![
            json!({"role": "user", "content": [{"type": "text", "text": "<project/>"}, {"type": "text", "text": "Add a garden"}]}),
            json!({"role": "assistant", "content": [
                {"type": "thinking", "thinking": "x", "signature": "s"},
                {"type": "text", "text": "Adding it."},
                {"type": "tool_use", "id": "call_1", "name": "scene_create", "input": {"name": "Garden"}}
            ]}),
            json!({"role": "user", "content": [
                {"type": "tool_result", "tool_use_id": "call_1", "content": "ok"},
                {"type": "tool_result", "tool_use_id": "call_2", "content": "bad", "is_error": true}
            ]}),
        ];
        let chat = chat_messages("Be helpful", &messages);
        assert_eq!(chat[0], json!({"role": "system", "content": "Be helpful"}));
        assert_eq!(chat[1]["content"], "<project/>\n\nAdd a garden");
        assert_eq!(chat[2]["content"], "Adding it.");
        assert_eq!(chat[2]["tool_calls"][0]["id"], "call_1");
        assert_eq!(
            chat[2]["tool_calls"][0]["function"]["arguments"],
            "{\"name\":\"Garden\"}"
        );
        assert_eq!(
            chat[3],
            json!({"role": "tool", "tool_call_id": "call_1", "content": "ok"})
        );
        assert_eq!(chat[4]["content"], "Error: bad");

        let reply = assistant_reply(&json!({
            "id": "c1",
            "choices": [{"finish_reason": "tool_calls", "message": {
                "content": "On it.",
                "tool_calls": [
                    {"id": "a", "type": "function", "function": {"name": "scene_create", "arguments": "{\"name\":\"Gate\"}"}},
                    {"id": "b", "type": "function", "function": {"name": "scene_create", "arguments": "{oops"}}
                ]
            }}]
        }))
        .unwrap();
        assert_eq!(reply["stop_reason"], "tool_use");
        assert_eq!(
            reply["content"][0],
            json!({"type": "text", "text": "On it."})
        );
        assert_eq!(reply["content"][1]["input"], json!({"name": "Gate"}));
        assert!(reply["content"][2]["input"]["_unreadable_arguments"].is_string());

        let cut = assistant_reply(
            &json!({"choices": [{"finish_reason": "length", "message": {"content": "Hi"}}]}),
        )
        .unwrap();
        assert_eq!(cut["stop_reason"], "max_tokens");
        assert!(assistant_reply(&json!({"choices": []})).is_err());
    }

    #[test]
    fn errors_say_what_to_do_without_the_key() {
        let t = target("openai", None).unwrap();
        let auth = status_error(
            &t,
            StatusCode::UNAUTHORIZED,
            r#"{"error":{"message":"Incorrect API key"}}"#,
        );
        assert!(
            matches!(&auth, AppError::Auth(m) if m.contains("OpenAI") && m.contains("Incorrect API key"))
        );
        assert!(matches!(
            status_error(&t, StatusCode::TOO_MANY_REQUESTS, "{}"),
            AppError::RateLimited(_)
        ));
        assert!(
            matches!(status_error(&t, StatusCode::NOT_FOUND, r#"{"error":"no such model"}"#), AppError::NotFound(m) if m == "no such model")
        );
        assert!(matches!(
            status_error(&t, StatusCode::BAD_REQUEST, "<html>"),
            AppError::Provider(_)
        ));
    }

    /// Answers one HTTP request with `body`, returning what it received.
    fn serve_once(body: &'static str) -> (String, std::thread::JoinHandle<String>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!(
            "http://127.0.0.1:{}/v1",
            listener.local_addr().unwrap().port()
        );
        let handle = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let mut received = Vec::new();
            let mut buf = [0u8; 8192];
            loop {
                let n = stream.read(&mut buf).unwrap();
                received.extend_from_slice(&buf[..n]);
                let text = String::from_utf8_lossy(&received).to_string();
                if let Some(split) = text.find("\r\n\r\n") {
                    let length = text[..split]
                        .lines()
                        .find_map(|l| {
                            l.to_ascii_lowercase()
                                .strip_prefix("content-length:")
                                .map(|v| v.trim().parse::<usize>().unwrap())
                        })
                        .unwrap_or(0);
                    if received.len() >= split + 4 + length {
                        break;
                    }
                }
            }
            let response = format!(
                "HTTP/1.1 200 OK\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{}",
                body.len(),
                body
            );
            stream.write_all(response.as_bytes()).unwrap();
            String::from_utf8_lossy(&received).to_string()
        });
        (url, handle)
    }

    #[tokio::test]
    async fn a_custom_provider_gets_the_chat_request_and_answers_in_the_assistant_shape() {
        let (url, server) = serve_once(
            r#"{"id":"c9","choices":[{"finish_reason":"stop","message":{"content":"Done."}}]}"#,
        );
        let request = AssistantRequest {
            system: "Be helpful".into(),
            tools: vec![
                json!({"name": "scene_create", "description": "Make a scene", "input_schema": {"type": "object"}}),
            ],
            messages: vec![json!({"role": "user", "content": [{"type": "text", "text": "Hi"}]})],
            effort: "medium".into(),
        };
        let reply = llm_send("custom".into(), Some(url), "llama3.1:8b".into(), request)
            .await
            .unwrap();
        assert_eq!(reply["content"][0]["text"], "Done.");
        assert_eq!(reply["stop_reason"], "end_turn");
        let received = server.join().unwrap();
        assert!(received.starts_with("POST /v1/chat/completions "));
        assert!(received.contains("\"model\":\"llama3.1:8b\""));
        assert!(received.contains("\"type\":\"function\""));
        // No key saved for the custom provider: nothing is sent as Authorization.
        assert!(!received.to_ascii_lowercase().contains("authorization"));
    }

    #[tokio::test]
    async fn the_connection_test_lists_models() {
        let (url, server) = serve_once(r#"{"data":[{"id":"models/a"},{"id":"b"}]}"#);
        let ok = llm_test("custom".into(), Some(url.clone()), "a".into())
            .await
            .unwrap();
        assert_eq!(
            ok,
            LlmConnection {
                models: 2,
                model_found: true
            }
        );
        server.join().unwrap();
        let (url, server) = serve_once(r#"{"data":[{"id":"b"}]}"#);
        let missing = llm_test("custom".into(), Some(url), "zzz".into())
            .await
            .unwrap();
        assert!(!missing.model_found);
        server.join().unwrap();
    }
}
