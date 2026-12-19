//! The error type every Tauri command returns.
//!
//! Errors cross the IPC boundary as `{ "code": "...", "message": "..." }` so the frontend can branch on
//! a stable code and show the human message. Messages must never contain secrets (API keys, tokens).

use serde::{Serialize, Serializer};

#[derive(Debug, thiserror::Error)]
pub enum AppError {
    #[error("{0}")]
    Io(#[from] std::io::Error),
    #[error("{0}")]
    Unavailable(String),
    #[error("{0}")]
    InvalidInput(String),
    #[error("{0}")]
    NotFound(String),
    #[error("{0}")]
    AlreadyExists(String),
    #[error("{0}")]
    TooLarge(String),
    /// A provider refused the credentials.
    #[error("{0}")]
    Auth(String),
    /// A provider's quota or rate limit was hit.
    #[error("{0}")]
    RateLimited(String),
    /// The provider could not be reached.
    #[error("{0}")]
    Network(String),
    /// The provider answered with an error of its own.
    #[error("{0}")]
    Provider(String),
}

impl AppError {
    pub fn code(&self) -> &'static str {
        match self {
            AppError::Io(_) => "io",
            AppError::Unavailable(_) => "unavailable",
            AppError::InvalidInput(_) => "invalid_input",
            AppError::NotFound(_) => "not_found",
            AppError::AlreadyExists(_) => "already_exists",
            AppError::TooLarge(_) => "too_large",
            AppError::Auth(_) => "auth",
            AppError::RateLimited(_) => "rate_limited",
            AppError::Network(_) => "network",
            AppError::Provider(_) => "provider",
        }
    }

    /// Wraps an I/O error with what we were doing, keeping the OS message.
    pub fn io(context: &str, err: std::io::Error) -> Self {
        AppError::Io(std::io::Error::new(err.kind(), format!("{context}: {err}")))
    }
}

impl Serialize for AppError {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        use serde::ser::SerializeStruct;
        let mut state = serializer.serialize_struct("AppError", 2)?;
        state.serialize_field("code", self.code())?;
        state.serialize_field("message", &self.to_string())?;
        state.end()
    }
}

pub type AppResult<T> = Result<T, AppError>;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn serializes_as_code_and_message() {
        let err = AppError::Unavailable("No documents folder".into());
        let json = serde_json::to_value(&err).unwrap();
        assert_eq!(
            json,
            serde_json::json!({ "code": "unavailable", "message": "No documents folder" })
        );
    }

    #[test]
    fn io_errors_keep_their_message() {
        let err: AppError =
            std::io::Error::new(std::io::ErrorKind::NotFound, "missing file").into();
        let json = serde_json::to_value(&err).unwrap();
        assert_eq!(json["code"], "io");
        assert_eq!(json["message"], "missing file");
    }

    #[test]
    fn io_context_is_prefixed() {
        let err = AppError::io(
            "Could not write project.json",
            std::io::Error::new(std::io::ErrorKind::PermissionDenied, "Access is denied."),
        );
        assert_eq!(
            err.to_string(),
            "Could not write project.json: Access is denied."
        );
    }
}
