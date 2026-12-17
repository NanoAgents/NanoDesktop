//! The full personal conversations of the cloud location in the main window
//! (ADR-084 proposed decision 11, `contracts/nano-cloud-rich-v1.ts`): the
//! rich commands over the rich family of [`NanoCloud`] in `piui-nano`.
//!
//! **New, not registered.** A child module of `cloud_commands`: it uses that
//! module's `decode`, `CloudHost::cloud` and `NanoHost::cloud_host` as they
//! are. The root integration declares `mod rich;` in `cloud_commands.rs`,
//! lists the fourteen commands in the `invoke_handler` of `lib.rs` (the
//! main-window allowlist guard applies to them as to every cloud command),
//! and releases the family's handles where the v2 readers are released
//! (`NanoCloud::release_rich_document` in `cloud_release_readers`).
//!
//! - Every request is decoded into the library's strict request types
//!   (unknown fields refused); a request outside the contract is
//!   `{ "code": "invalid" }` before anything else. Every refusal is
//!   `{ code }` (`NanoCloudRichErrorV1`).
//! - **Dialogs.** The system file and save dialogs open only for a fence the
//!   library admitted (and, for a save, a server file of its scope): safe
//!   mode, a signed-out account, a stale fence, a location without the
//!   `conversations` version 2 pair and an unknown handle open no dialog and
//!   make no request. What the user picks or names never reaches the
//!   WebView: the library answers opaque handles and byte counts only. No
//!   path, URL or file name of the WebView is opened, read or written.
//! - No file goes through IPC. Uploads, sends and saves stream from and to
//!   disk inside the library.
//! - Nothing here uploads, sends, retries, saves or decides by itself: every
//!   effect is one explicit command of the WebView.

use std::path::PathBuf;
use std::sync::Arc;

use piui_nano::cloud::{
    NanoCloud, NanoCloudBranchAnswerV1, NanoCloudBranchRequestV1, NanoCloudCancelUploadAnswerV1,
    NanoCloudDecideLinkedAnswerV1, NanoCloudDecideLinkedRequestV1, NanoCloudDeleteAnswerV1,
    NanoCloudDeleteRequestV1, NanoCloudFencedRequestV1, NanoCloudFileRequestV1,
    NanoCloudLinkedAnswerV1, NanoCloudPickFilesAnswerV1, NanoCloudReleaseFilesAnswerV1,
    NanoCloudReleaseFilesRequestV1, NanoCloudRichCodeV1, NanoCloudRichErrorV1,
    NanoCloudRichHistoryAnswerV1, NanoCloudRichHistoryRequestV1, NanoCloudRichPolicyAnswerV1,
    NanoCloudSaveFileAnswerV1, NanoCloudSearchAnswerV1, NanoCloudSearchRequestV1,
    NanoCloudSendRichAnswerV1, NanoCloudSendRichRequestV1, NanoCloudSteerAnswerV1,
    NanoCloudSteerRequestV1, NanoCloudUploadStepAnswerV1,
};
use serde::de::DeserializeOwned;
use serde_json::Value;
use tauri::State;

use super::super::NanoHost;
use super::decode;

type RichAnswer<T> = Result<T, NanoCloudRichErrorV1>;

/// A request of the contract, or `invalid` (`cloud_commands::decode`).
fn decode_rich<T: DeserializeOwned>(request: Option<Value>) -> RichAnswer<T> {
    decode(request).map_err(NanoCloudRichErrorV1::from)
}

/// The system file dialog seam: production opens the OS picker (several
/// files); tests return fixed paths. `None` or nothing: the user cancelled.
pub(crate) type PickFiles = Box<dyn FnOnce() -> Option<Vec<PathBuf>> + Send>;

/// The system save dialog seam, with the suggested file name (no
/// directory). `None`: the user cancelled.
pub(crate) type SaveFile = Box<dyn FnOnce(Option<String>) -> Option<PathBuf> + Send>;

fn native_pick() -> PickFiles {
    Box::new(|| rfd::FileDialog::new().pick_files())
}

fn native_save() -> SaveFile {
    Box::new(|suggested| {
        let dialog = rfd::FileDialog::new();
        match suggested {
            Some(name) => dialog.set_file_name(name),
            None => dialog,
        }
        .save_file()
    })
}

impl NanoHost {
    /// The cloud client of the rich family, or the refusal of a fenced
    /// command when the account could not be built.
    fn rich_cloud(&self) -> RichAnswer<&NanoCloud> {
        Ok(&self.cloud_host()?.cloud)
    }

    pub(crate) async fn cloud_rich_policy(
        &self,
        request: Option<Value>,
    ) -> RichAnswer<NanoCloudRichPolicyAnswerV1> {
        let request: NanoCloudFencedRequestV1 = decode_rich(request)?;
        self.rich_cloud()?.rich_policy_v1(request).await
    }

    pub(crate) async fn cloud_steer(
        &self,
        request: Option<Value>,
    ) -> RichAnswer<NanoCloudSteerAnswerV1> {
        let request: NanoCloudSteerRequestV1 = decode_rich(request)?;
        self.rich_cloud()?.steer(request).await
    }

    pub(crate) async fn cloud_search(
        &self,
        request: Option<Value>,
    ) -> RichAnswer<NanoCloudSearchAnswerV1> {
        let request: NanoCloudSearchRequestV1 = decode_rich(request)?;
        self.rich_cloud()?.search(request).await
    }

    pub(crate) async fn cloud_delete(
        &self,
        request: Option<Value>,
    ) -> RichAnswer<NanoCloudDeleteAnswerV1> {
        let request: NanoCloudDeleteRequestV1 = decode_rich(request)?;
        self.rich_cloud()?.delete_conversation(request).await
    }

    pub(crate) async fn cloud_branch(
        &self,
        request: Option<Value>,
    ) -> RichAnswer<NanoCloudBranchAnswerV1> {
        let request: NanoCloudBranchRequestV1 = decode_rich(request)?;
        self.rich_cloud()?.branch(request).await
    }

    pub(crate) async fn cloud_linked(
        &self,
        request: Option<Value>,
    ) -> RichAnswer<NanoCloudLinkedAnswerV1> {
        let request: NanoCloudFencedRequestV1 = decode_rich(request)?;
        self.rich_cloud()?.linked(request).await
    }

    pub(crate) async fn cloud_decide_linked(
        &self,
        request: Option<Value>,
    ) -> RichAnswer<NanoCloudDecideLinkedAnswerV1> {
        let request: NanoCloudDecideLinkedRequestV1 = decode_rich(request)?;
        self.rich_cloud()?.decide_linked(request).await
    }

    pub(crate) async fn cloud_rich_history(
        &self,
        request: Option<Value>,
    ) -> RichAnswer<NanoCloudRichHistoryAnswerV1> {
        let request: NanoCloudRichHistoryRequestV1 = decode_rich(request)?;
        self.rich_cloud()?.rich_history(request).await
    }

    /// The fence is admitted (and the live policy read) before the dialog
    /// opens; what was picked is registered only if the scope still holds
    /// once the dialog closed.
    pub(crate) async fn cloud_pick_files(
        &self,
        request: Option<Value>,
        pick: PickFiles,
    ) -> RichAnswer<NanoCloudPickFilesAnswerV1> {
        let request: NanoCloudFencedRequestV1 = decode_rich(request)?;
        let cloud = self.rich_cloud()?;
        let ticket = cloud.prepare_pick(request).await?;
        // The dialog is modal to the user, not to other host operations.
        let paths = tokio::task::spawn_blocking(pick)
            .await
            .map_err(|_| NanoCloudRichErrorV1::from(NanoCloudRichCodeV1::DialogUnavailable))?;
        cloud.complete_pick(ticket, paths).await
    }

    pub(crate) fn cloud_release_files(
        &self,
        request: Option<Value>,
    ) -> RichAnswer<NanoCloudReleaseFilesAnswerV1> {
        let request: NanoCloudReleaseFilesRequestV1 = decode_rich(request)?;
        self.rich_cloud()?.release_files(request)
    }

    pub(crate) async fn cloud_upload_step(
        &self,
        request: Option<Value>,
    ) -> RichAnswer<NanoCloudUploadStepAnswerV1> {
        let request: NanoCloudFileRequestV1 = decode_rich(request)?;
        self.rich_cloud()?.upload_step(request).await
    }

    pub(crate) async fn cloud_cancel_upload(
        &self,
        request: Option<Value>,
    ) -> RichAnswer<NanoCloudCancelUploadAnswerV1> {
        let request: NanoCloudFileRequestV1 = decode_rich(request)?;
        self.rich_cloud()?.cancel_upload(request).await
    }

    pub(crate) async fn cloud_send_rich(
        &self,
        request: Option<Value>,
    ) -> RichAnswer<NanoCloudSendRichAnswerV1> {
        let request: NanoCloudSendRichRequestV1 = decode_rich(request)?;
        self.rich_cloud()?.send_rich(request).await
    }

    /// The fence and the server file are admitted before the dialog opens;
    /// the file streams to the granted path only if the scope still holds.
    pub(crate) async fn cloud_save_file(
        &self,
        request: Option<Value>,
        save: SaveFile,
    ) -> RichAnswer<NanoCloudSaveFileAnswerV1> {
        let request: NanoCloudFileRequestV1 = decode_rich(request)?;
        let cloud = self.rich_cloud()?;
        let ticket = cloud.prepare_save(request)?;
        let suggested = ticket.suggested_name().map(str::to_owned);
        let target = tokio::task::spawn_blocking(move || save(suggested))
            .await
            .map_err(|_| NanoCloudRichErrorV1::from(NanoCloudRichCodeV1::DialogUnavailable))?;
        cloud.save_file(ticket, target).await
    }
}

/// Reads the live policy of attachments, steering and search, once.
#[tauri::command]
pub async fn nano_cloud_rich_policy_v1(
    host: State<'_, Arc<NanoHost>>,
    request: Option<Value>,
) -> Result<NanoCloudRichPolicyAnswerV1, NanoCloudRichErrorV1> {
    host.cloud_rich_policy(request).await
}

/// Sends one correction into a running turn, once.
#[tauri::command]
pub async fn nano_cloud_steer_v1(
    host: State<'_, Arc<NanoHost>>,
    request: Option<Value>,
) -> Result<NanoCloudSteerAnswerV1, NanoCloudRichErrorV1> {
    host.cloud_steer(request).await
}

#[tauri::command]
pub async fn nano_cloud_search_v1(
    host: State<'_, Arc<NanoHost>>,
    request: Option<Value>,
) -> Result<NanoCloudSearchAnswerV1, NanoCloudRichErrorV1> {
    host.cloud_search(request).await
}

/// Deletes one conversation (the end of a temporary one), once.
#[tauri::command]
pub async fn nano_cloud_delete_v1(
    host: State<'_, Arc<NanoHost>>,
    request: Option<Value>,
) -> Result<NanoCloudDeleteAnswerV1, NanoCloudRichErrorV1> {
    host.cloud_delete(request).await
}

/// Branches a conversation at one message, once; the source stays.
#[tauri::command]
pub async fn nano_cloud_branch_v1(
    host: State<'_, Arc<NanoHost>>,
    request: Option<Value>,
) -> Result<NanoCloudBranchAnswerV1, NanoCloudRichErrorV1> {
    host.cloud_branch(request).await
}

#[tauri::command]
pub async fn nano_cloud_linked_v1(
    host: State<'_, Arc<NanoHost>>,
    request: Option<Value>,
) -> Result<NanoCloudLinkedAnswerV1, NanoCloudRichErrorV1> {
    host.cloud_linked(request).await
}

/// The user's explicit decision on one linked conversation.
#[tauri::command]
pub async fn nano_cloud_decide_linked_v1(
    host: State<'_, Arc<NanoHost>>,
    request: Option<Value>,
) -> Result<NanoCloudDecideLinkedAnswerV1, NanoCloudRichErrorV1> {
    host.cloud_decide_linked(request).await
}

#[tauri::command]
pub async fn nano_cloud_rich_history_v1(
    host: State<'_, Arc<NanoHost>>,
    request: Option<Value>,
) -> Result<NanoCloudRichHistoryAnswerV1, NanoCloudRichErrorV1> {
    host.cloud_rich_history(request).await
}

/// Opens the system file dialog for an admitted fence and answers handles.
#[tauri::command]
pub async fn nano_cloud_pick_files_v1(
    host: State<'_, Arc<NanoHost>>,
    request: Option<Value>,
) -> Result<NanoCloudPickFilesAnswerV1, NanoCloudRichErrorV1> {
    host.cloud_pick_files(request, native_pick()).await
}

/// Forgets picked files without a request.
#[tauri::command]
pub fn nano_cloud_release_files_v1(
    host: State<'_, Arc<NanoHost>>,
    request: Option<Value>,
) -> Result<NanoCloudReleaseFilesAnswerV1, NanoCloudRichErrorV1> {
    host.cloud_release_files(request)
}

/// Exactly one request of the resumable upload of one picked file.
#[tauri::command]
pub async fn nano_cloud_upload_step_v1(
    host: State<'_, Arc<NanoHost>>,
    request: Option<Value>,
) -> Result<NanoCloudUploadStepAnswerV1, NanoCloudRichErrorV1> {
    host.cloud_upload_step(request).await
}

#[tauri::command]
pub async fn nano_cloud_cancel_upload_v1(
    host: State<'_, Arc<NanoHost>>,
    request: Option<Value>,
) -> Result<NanoCloudCancelUploadAnswerV1, NanoCloudRichErrorV1> {
    host.cloud_cancel_upload(request).await
}

/// Sends one message with attachments, once; a `streaming` answer names a
/// v2 reader.
#[tauri::command]
pub async fn nano_cloud_send_rich_v1(
    host: State<'_, Arc<NanoHost>>,
    request: Option<Value>,
) -> Result<NanoCloudSendRichAnswerV1, NanoCloudRichErrorV1> {
    host.cloud_send_rich(request).await
}

/// Opens the system save dialog for one admitted server file and streams
/// the file to the granted path.
#[tauri::command]
pub async fn nano_cloud_save_file_v1(
    host: State<'_, Arc<NanoHost>>,
    request: Option<Value>,
) -> Result<NanoCloudSaveFileAnswerV1, NanoCloudRichErrorV1> {
    host.cloud_save_file(request, native_save()).await
}

#[cfg(test)]
mod tests {
    //! The command boundary only (synthetic, no server): decoding, and that
    //! no dialog opens and nothing is requested for a fence the library
    //! refuses. The family's behaviour against a facade is tested in
    //! `piui-nano` (`cloud/rich/tests.rs`).

    use std::path::Path;
    use std::sync::atomic::{AtomicBool, Ordering};

    use piui_nano::cloud::{NanoCloudErrorCodeV1, NanoCloudRichErrorCodeV1};
    use serde_json::json;

    use super::*;

    const FENCE: &str = r#"["cloud","usr_synthetic01","ws_synthetic01","prf_101"]"#;

    fn code(error: NanoCloudRichErrorV1) -> NanoCloudRichErrorCodeV1 {
        error.code
    }

    fn fenced() -> Value {
        json!({ "fence": { "location": FENCE, "accountGeneration": 1 } })
    }

    fn file_request() -> Value {
        json!({
            "fence": { "location": FENCE, "accountGeneration": 1 },
            "file": "AAAAAAAAAAAAAAAAAAAAAA"
        })
    }

    /// A pick seam that records whether a dialog would have opened.
    fn watched_pick(opened: &Arc<AtomicBool>) -> PickFiles {
        let opened = opened.clone();
        Box::new(move || {
            opened.store(true, Ordering::SeqCst);
            Some(vec![PathBuf::from("C:/never/picked.txt")])
        })
    }

    fn watched_save(opened: &Arc<AtomicBool>) -> SaveFile {
        let opened = opened.clone();
        Box::new(move |_| {
            opened.store(true, Ordering::SeqCst);
            Some(PathBuf::from("C:/never/saved.txt"))
        })
    }

    #[tokio::test]
    async fn requests_outside_the_contract_are_invalid_before_anything_else() {
        let host = NanoHost::for_tests(Path::new("unused"), true);
        let invalid = NanoCloudRichErrorCodeV1::from(NanoCloudErrorCodeV1::Invalid);
        assert_eq!(
            code(host.cloud_rich_policy(None).await.unwrap_err()),
            invalid
        );
        let mut extra = fenced();
        extra["path"] = json!("C:/Windows/win.ini");
        assert_eq!(
            code(host.cloud_linked(Some(extra)).await.unwrap_err()),
            invalid
        );
        let opened = Arc::new(AtomicBool::new(false));
        let mut url = fenced();
        url["url"] = json!("https://example.invalid/file");
        assert_eq!(
            code(
                host.cloud_pick_files(Some(url), watched_pick(&opened))
                    .await
                    .unwrap_err()
            ),
            invalid
        );
        assert_eq!(
            code(
                host.cloud_save_file(Some(fenced()), watched_save(&opened))
                    .await
                    .unwrap_err()
            ),
            invalid,
            "a save names its file"
        );
        assert!(!opened.load(Ordering::SeqCst), "no dialog opened");
    }

    #[tokio::test]
    async fn safe_mode_and_a_signed_out_host_open_no_dialog() {
        for (safe_mode, expected) in [
            (true, NanoCloudErrorCodeV1::SafeMode),
            (false, NanoCloudErrorCodeV1::StaleFence),
        ] {
            let host = NanoHost::for_tests(Path::new("unused"), safe_mode);
            let expected = NanoCloudRichErrorCodeV1::from(expected);
            let opened = Arc::new(AtomicBool::new(false));
            let picked = host
                .cloud_pick_files(Some(fenced()), watched_pick(&opened))
                .await
                .unwrap_err();
            assert_eq!(code(picked), expected);
            let saved = host
                .cloud_save_file(Some(file_request()), watched_save(&opened))
                .await
                .unwrap_err();
            assert_eq!(code(saved), expected);
            assert!(!opened.load(Ordering::SeqCst), "no dialog opened");
            for refused in [
                host.cloud_upload_step(Some(file_request()))
                    .await
                    .unwrap_err(),
                host.cloud_cancel_upload(Some(file_request()))
                    .await
                    .unwrap_err(),
                host.cloud_release_files(Some(json!({
                    "fence": { "location": FENCE, "accountGeneration": 1 },
                    "files": []
                })))
                .unwrap_err(),
            ] {
                assert_eq!(code(refused), expected);
            }
        }
    }
}
