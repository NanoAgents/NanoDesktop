//! `nano_chat_title_v1` (ADR-102): a short name for a chat, written by the
//! model of the signed-in Nano account.
//!
//! The WebView sends the first replies of a chat as text and receives one
//! line. The host picks the mode, builds the prompt and holds every
//! credential; nothing here logs a prompt or an answer. Safe mode and a
//! signed-out account make no Nano network call.

use std::sync::Arc;

use piui_nano::NanoError;
use piui_nano::chat_title::ChatTitleInput;
use serde::Serialize;
use tauri::State;

use super::NanoHost;
use super::commands::NanoCommandError;

/// `nano_chat_title_v1` request: `{ messages: [{ role, text }], currentTitle? }`.
pub type NanoChatTitleRequestV1 = ChatTitleInput;

/// `nano_chat_title_v1` answer.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NanoChatTitleAnswerV1 {
    pub title: String,
}

impl NanoHost {
    /// Names a conversation. The text exists only in this call.
    pub(crate) async fn chat_title(
        &self,
        request: NanoChatTitleRequestV1,
    ) -> Result<NanoChatTitleAnswerV1, NanoError> {
        let account = self.live_account()?;
        let title = account.chat_title(&request).await?;
        Ok(NanoChatTitleAnswerV1 { title })
    }
}

#[tauri::command]
pub async fn nano_chat_title_v1(
    host: State<'_, Arc<NanoHost>>,
    request: NanoChatTitleRequestV1,
) -> Result<NanoChatTitleAnswerV1, NanoCommandError> {
    Ok(host.chat_title(request).await?)
}

#[cfg(test)]
mod tests {
    use piui_nano::chat_title::{ChatTitleMessage, ChatTitleRole};
    use serde_json::json;

    use super::*;
    use crate::nano::tests::test_dir;

    fn request() -> NanoChatTitleRequestV1 {
        ChatTitleInput {
            messages: vec![ChatTitleMessage {
                role: ChatTitleRole::User,
                text: "слушай, смотри, не работает вход".to_owned(),
            }],
            current_title: None,
        }
    }

    #[test]
    fn the_request_rejects_unknown_fields_and_the_answer_is_camel_case() {
        let parsed: NanoChatTitleRequestV1 = serde_json::from_value(json!({
            "messages": [{ "role": "assistant", "text": "ok" }],
            "currentTitle": "Вход",
        }))
        .expect("request");
        assert_eq!(parsed.messages.len(), 1);
        assert_eq!(parsed.current_title.as_deref(), Some("Вход"));
        for bad in [
            json!({ "messages": [], "model": "smart" }),
            json!({ "messages": [{ "role": "system", "text": "x" }] }),
            json!({ "messages": [{ "role": "user", "text": "x", "extra": 1 }] }),
        ] {
            assert!(serde_json::from_value::<NanoChatTitleRequestV1>(bad).is_err());
        }
        assert_eq!(
            serde_json::to_value(NanoChatTitleAnswerV1 {
                title: "Вход".to_owned()
            })
            .expect("json"),
            json!({ "title": "Вход" })
        );
    }

    #[tokio::test]
    async fn safe_mode_and_a_signed_out_account_make_no_nano_call() {
        for (purpose, safe_mode, refusal) in [
            ("title-safe", true, NanoError::SafeMode),
            ("title-signed-out", false, NanoError::SignInRequired),
        ] {
            let directory = test_dir(purpose);
            let host = NanoHost::for_tests(&directory, safe_mode);
            assert_eq!(
                host.chat_title(request()).await.err(),
                Some(refusal),
                "{purpose}"
            );
            assert!(host.relay.get().is_none(), "{purpose}");
            let _ = std::fs::remove_dir_all(directory);
        }
    }
}
