//! The user's API keys (ElevenLabs, Anthropic), kept in the operating system's credential store:
//! Windows Credential Manager, macOS Keychain, Secret Service on Linux. Never in a project, never sent
//! to the WebView (only "saved, ending in 1234"), never in logs or error messages.

use serde::Serialize;

use crate::error::{AppError, AppResult};

const CREDENTIAL_SERVICE: &str = "app.toonix.studio";

/// The credential store entry name. Debug builds can use another one (the end-to-end tests do, so a
/// real key is never touched).
fn credential_service() -> String {
    #[cfg(debug_assertions)]
    if let Ok(name) = std::env::var("TOONIX_CREDENTIAL_SERVICE") {
        if !name.is_empty() {
            return name;
        }
    }
    CREDENTIAL_SERVICE.into()
}

/// Keys are printable ASCII without spaces, of a sane length. Nothing else is checked locally.
pub fn validate_key<'a>(key: &'a str, service: &str) -> AppResult<&'a str> {
    let key = key.trim();
    if key.len() < 10 || key.len() > 300 || !key.chars().all(|c| c.is_ascii_graphic()) {
        return Err(AppError::InvalidInput(format!(
            "That does not look like an API key. Paste the key from your {service} account."
        )));
    }
    Ok(key)
}

/// The last four characters, for "saved key ending in …1234".
pub fn key_hint(key: &str) -> String {
    let tail: String = key
        .chars()
        .rev()
        .take(4)
        .collect::<Vec<_>>()
        .into_iter()
        .rev()
        .collect();
    format!("…{tail}")
}

#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct KeyStatus {
    pub configured: bool,
    pub hint: Option<String>,
}

fn entry(account: &str) -> AppResult<keyring::Entry> {
    keyring::Entry::new(&credential_service(), account)
        .map_err(|_| AppError::Unavailable("The system credential store is not available.".into()))
}

pub fn read(account: &str) -> AppResult<Option<String>> {
    match entry(account)?.get_password() {
        Ok(key) => Ok(Some(key)),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(_) => Err(AppError::Unavailable(
            "The system credential store could not be read.".into(),
        )),
    }
}

pub fn save(account: &str, key: &str) -> AppResult<KeyStatus> {
    entry(account)?.set_password(key).map_err(|_| {
        AppError::Unavailable("The key could not be saved in the system credential store.".into())
    })?;
    Ok(KeyStatus {
        configured: true,
        hint: Some(key_hint(key)),
    })
}

pub fn clear(account: &str) -> AppResult<()> {
    match entry(account)?.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(_) => Err(AppError::Unavailable(
            "The key could not be removed from the system credential store.".into(),
        )),
    }
}

pub fn status(account: &str) -> AppResult<KeyStatus> {
    let key = read(account)?;
    Ok(KeyStatus {
        configured: key.is_some(),
        hint: key.as_deref().map(key_hint),
    })
}

/// Runs a credential-store call off the async runtime (the stores can block).
pub async fn blocking<T: Send + 'static>(
    f: impl FnOnce() -> AppResult<T> + Send + 'static,
) -> AppResult<T> {
    tauri::async_runtime::spawn_blocking(f)
        .await
        .map_err(|e| AppError::Unavailable(e.to_string()))?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keys_are_checked_and_hinted_without_revealing_them() {
        assert!(validate_key("short", "X").is_err());
        assert!(validate_key("has spaces in the middle", "X").is_err());
        assert_eq!(
            validate_key("  sk_1234567890abcd  ", "X").unwrap(),
            "sk_1234567890abcd"
        );
        assert_eq!(key_hint("sk_1234567890abcd"), "…abcd");
    }
}
