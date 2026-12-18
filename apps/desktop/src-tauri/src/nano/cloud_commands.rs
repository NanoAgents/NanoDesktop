//! The cloud conversations family in the main window (ADR-084,
//! `contracts/nano-cloud-v1.ts`, `contracts/nano-cloud-v2.ts`): the
//! `nano_cloud_*_v1` commands over [`NanoCloud`] of `piui-nano` and the
//! `piui://nano-cloud-v1` events of their streams ([`super::cloud_streams`]),
//! and the consumer-driven stream commands `nano_cloud_*_v2` (ADR-084
//! decision 10).
//!
//! - v2 has no event channel. A `streaming` answer of
//!   `nano_cloud_send_v2` or `nano_cloud_turn_events_v2` names a reader of
//!   the library (`NanoCloud::read_stream_v2`) registered before the answer
//!   exists; each frame is the answer of one `nano_cloud_read_stream_v2`, so
//!   no frame can precede the answer that names its stream and nothing
//!   reaches the WebView faster than it asks. The library drops a reader
//!   whose custody ends while nobody reads it; [`reader_release_plugin`]
//!   drops every reader when the main window's document is replaced.
//!   Streams of v1 and v2 never cross.
//!
//! - Only the main window on an app origin reaches these commands (the
//!   allowlist guard of `lib.rs`); no capability lists the `nano-cloud`
//!   window, and stream events go to the main window only.
//! - Every request is decoded here into the library's strict request types
//!   (unknown fields refused). A request outside the contract is refused with
//!   `{ "code": "invalid" }` before anything else, and the decoder's own
//!   message never reaches the WebView. Every refusal is `{ code }`.
//! - Answers and events carry the server's records with known fields only. No
//!   token, header, URL or server text reaches the WebView: credentials stay
//!   in `NanoAccount`.
//! - This module makes no network call of its own. Safe mode, a signed-out
//!   account, a stale fence and a request outside its rules make no Nano
//!   request (the gates of [`NanoCloud`], which also reads the meta document
//!   once per account generation and remembers a negative answer for it).
//! - Nothing here sends, retries, reconnects, stops or replays by itself.
//!   Which location the shell shows is the WebView's choice and calls none of
//!   these commands.

pub(crate) mod cases;
pub(crate) mod catalog;
pub(crate) mod graphs;
pub(crate) mod rich;

use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

use piui_nano::cloud::{
    NANO_CLOUD_EVENT_V1, NanoCloud, NanoCloudApprovalRequestV1, NanoCloudCloseStreamAnswerV1,
    NanoCloudCloseStreamAnswerV2, NanoCloudCloseStreamRequestV1, NanoCloudContextAnswerV1,
    NanoCloudContextAnswerV2, NanoCloudContextProtocolV2, NanoCloudConversationsAnswerV1,
    NanoCloudErrorCodeV1, NanoCloudErrorV1, NanoCloudErrorV2, NanoCloudFencedRequestV1,
    NanoCloudHistoryAnswerV1, NanoCloudHistoryRequestV1, NanoCloudHostFenceV1, NanoCloudProtocolV1,
    NanoCloudReadStreamAnswerV2, NanoCloudReadStreamRequestV2, NanoCloudSendAnswerV1,
    NanoCloudSendAnswerV2, NanoCloudSendRequestV1, NanoCloudStopRequestV1, NanoCloudStreamEventV1,
    NanoCloudTurnAnswerV1, NanoCloudTurnEventsAnswerV1, NanoCloudTurnEventsAnswerV2,
    NanoCloudTurnEventsRequestV1, NanoCloudTurnsAnswerV1,
};
use piui_nano::status::{NanoAccountStateV1, NanoAccountStatusV1};
use piui_nano::{AccountGeneration, NanoAccount};
use serde::de::DeserializeOwned;
use serde_json::Value;
use tauri::plugin::TauriPlugin;
use tauri::webview::PageLoadEvent;
use tauri::{AppHandle, Emitter, Manager, Runtime, State};

use super::cloud_streams::CloudStreams;
use super::{MAIN_WINDOW, NanoHost};

type Answer<T> = Result<T, NanoCloudErrorV1>;

fn refuse<T>(code: NanoCloudErrorCodeV1) -> Answer<T> {
    Err(NanoCloudErrorV1::from(code))
}

/// A request of the contract, or `invalid` for anything else (absent, not
/// the request's exact shape, unknown fields). Nothing of the input is kept.
fn decode<T: DeserializeOwned>(request: Option<Value>) -> Answer<T> {
    request
        .and_then(|value| serde_json::from_value(value).ok())
        .ok_or_else(|| NanoCloudErrorV1::from(NanoCloudErrorCodeV1::Invalid))
}

/// `NanoCloudContextRequestV1` (`Record<string, never>`): absent or `{}`.
fn context_request(request: Option<Value>) -> Answer<()> {
    match request {
        None => Ok(()),
        Some(Value::Object(fields)) if fields.is_empty() => Ok(()),
        Some(_) => refuse(NanoCloudErrorCodeV1::Invalid),
    }
}

const fn no_context() -> NanoCloudContextAnswerV1 {
    NanoCloudContextAnswerV1 {
        protocol: NanoCloudProtocolV1,
        context: None,
    }
}

/// The location the last context read adopted, for the host-local close.
#[derive(Clone)]
struct Adopted {
    fence: NanoCloudHostFenceV1,
    /// The account generation before the read: a read that raced an account
    /// change is never taken for the current location.
    generation: AccountGeneration,
    workspace: String,
}

/// Whether `status` still serves the cloud location of `workspace`: signed
/// in, that workspace selected and its entitlements with the cloud.
fn serves(status: &NanoAccountStatusV1, workspace: &str) -> bool {
    status.state == NanoAccountStateV1::SignedIn
        && status.selected_workspace_id.as_deref() == Some(workspace)
        && status.entitlements.as_ref().is_some_and(|entitlements| {
            entitlements.workspace_id == workspace && entitlements.features.cloud
        })
}

/// The cloud client, the open streams and the adopted location of one host.
pub(crate) struct CloudHost {
    cloud: NanoCloud,
    account: NanoAccount,
    safe_mode: bool,
    /// One context read at a time, so [`CloudHost::adopted`] follows the
    /// location the library adopted last.
    reading: tokio::sync::Mutex<()>,
    adopted: Mutex<Option<Adopted>>,
    streams: CloudStreams,
}

impl CloudHost {
    /// Makes no network call.
    pub(crate) fn new(account: NanoAccount, safe_mode: bool) -> Self {
        Self {
            cloud: NanoCloud::new(account.clone(), safe_mode),
            account,
            safe_mode,
            reading: tokio::sync::Mutex::new(()),
            adopted: Mutex::new(None),
            streams: CloudStreams::default(),
        }
    }

    fn adopted(&self) -> MutexGuard<'_, Option<Adopted>> {
        self.adopted.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// The open streams.
    #[cfg(test)]
    pub(crate) const fn streams(&self) -> &CloudStreams {
        &self.streams
    }

    async fn context(&self) -> Answer<NanoCloudContextAnswerV1> {
        let _one_read = self.reading.lock().await;
        let generation = self.account.generation();
        // A refusal leaves the library's location as it was, and this one too.
        let answer = self.cloud.context().await?;
        *self.adopted() = answer.context.as_ref().map(|context| Adopted {
            fence: NanoCloudHostFenceV1 {
                location: context.location.key(),
                account_generation: Some(context.account_generation),
            },
            generation,
            workspace: context.location.workspace_id.clone(),
        });
        Ok(answer)
    }

    async fn context_v2(&self) -> Answer<NanoCloudContextAnswerV2> {
        let _one_read = self.reading.lock().await;
        let generation = self.account.generation();
        let answer = self.cloud.context_v2().await?;
        *self.adopted() = answer.context.as_ref().map(|context| Adopted {
            fence: NanoCloudHostFenceV1 {
                location: context.location.key(),
                account_generation: Some(context.account_generation),
            },
            generation,
            workspace: context.location.workspace_id.clone(),
        });
        Ok(answer)
    }

    /// The fence rule of the library for the one command that makes no
    /// request: exactly the adopted location under the generation it was
    /// read in, while the account still serves it. `safe-mode` first.
    fn admit_local(&self, fence: &NanoCloudHostFenceV1) -> Answer<()> {
        if self.safe_mode {
            return refuse(NanoCloudErrorCodeV1::SafeMode);
        }
        let (generation, status) = self.account.status_with_generation();
        let current = self.adopted().clone().is_some_and(|adopted| {
            adopted.generation == generation
                && adopted.fence == *fence
                && serves(&status, &adopted.workspace)
        });
        if current {
            Ok(())
        } else {
            refuse(NanoCloudErrorCodeV1::StaleFence)
        }
    }

    fn close_stream(
        &self,
        request: NanoCloudCloseStreamRequestV1,
    ) -> Answer<NanoCloudCloseStreamAnswerV1> {
        if request.stream_id.trim().is_empty() {
            return refuse(NanoCloudErrorCodeV1::Invalid);
        }
        self.admit_local(&request.fence)?;
        let closed = self.streams.close(&request.stream_id, &request.fence);
        Ok(NanoCloudCloseStreamAnswerV1 {
            protocol: NanoCloudProtocolV1,
            fence: request.fence,
            closed,
        })
    }

    async fn send<E>(
        &self,
        request: NanoCloudSendRequestV1,
        emit: E,
    ) -> Answer<NanoCloudSendAnswerV1>
    where
        E: Fn(&NanoCloudStreamEventV1) + Send + 'static,
    {
        let document = self.streams.document();
        let result = self.cloud.send(request).await?;
        if let Some(stream) = result.stream {
            self.streams.start_for(document, stream, emit);
        }
        Ok(result.answer)
    }

    async fn turn_events<E>(
        &self,
        request: NanoCloudTurnEventsRequestV1,
        emit: E,
    ) -> Answer<NanoCloudTurnEventsAnswerV1>
    where
        E: Fn(&NanoCloudStreamEventV1) + Send + 'static,
    {
        let document = self.streams.document();
        let result = self.cloud.turn_events(request).await?;
        if let Some(stream) = result.stream {
            self.streams.start_for(document, stream, emit);
        }
        Ok(result.answer)
    }
}

impl NanoHost {
    pub(super) fn window_epoch(&self) -> Option<(u64, u64)> {
        self.cloud.as_ref().map(|host| host.cloud.window_epoch())
    }

    /// The account forwarder handles device and workspace changes. Profile
    /// replacement and authoritative workspace loss can also happen on a
    /// cloud request, without an account event.
    pub(super) fn observe_cloud_location(self: &Arc<Self>) {
        let Some(cloud) = &self.cloud else { return };
        let mut location = cloud.cloud.location_changes();
        let owner = Arc::downgrade(self);
        tauri::async_runtime::spawn(async move {
            while location.changed().await.is_ok() {
                let Some(host) = owner.upgrade() else { break };
                host.cloud_window.refresh(host.as_ref());
                host.retain_cloud_rich_custody();
            }
        });
    }

    /// The cloud host, or the refusal of a fenced command when the account
    /// could not be built (no cloud location exists then).
    fn cloud_host(&self) -> Answer<&CloudHost> {
        self.cloud.as_ref().ok_or_else(|| {
            NanoCloudErrorV1::from(if self.safe_mode {
                NanoCloudErrorCodeV1::SafeMode
            } else {
                NanoCloudErrorCodeV1::StaleFence
            })
        })
    }

    pub(crate) async fn cloud_context(
        &self,
        request: Option<Value>,
    ) -> Answer<NanoCloudContextAnswerV1> {
        context_request(request)?;
        match &self.cloud {
            Some(cloud) => cloud.context().await,
            None => Ok(no_context()),
        }
    }

    pub(crate) async fn cloud_context_v2(
        &self,
        request: Option<Value>,
    ) -> Answer<NanoCloudContextAnswerV2> {
        context_request(request)?;
        match &self.cloud {
            Some(cloud) => cloud.context_v2().await,
            None => Ok(NanoCloudContextAnswerV2 {
                protocol: NanoCloudContextProtocolV2,
                context: None,
            }),
        }
    }

    pub(crate) fn retain_cloud_rich_custody(&self) {
        if let Some(cloud) = &self.cloud {
            cloud.cloud.retain_rich_custody();
        }
    }

    pub(crate) async fn cloud_conversations(
        &self,
        request: Option<Value>,
    ) -> Answer<NanoCloudConversationsAnswerV1> {
        let request: NanoCloudFencedRequestV1 = decode(request)?;
        self.cloud_host()?.cloud.conversations(request).await
    }

    pub(crate) async fn cloud_history(
        &self,
        request: Option<Value>,
    ) -> Answer<NanoCloudHistoryAnswerV1> {
        let request: NanoCloudHistoryRequestV1 = decode(request)?;
        self.cloud_host()?.cloud.history(request).await
    }

    pub(crate) async fn cloud_send<E>(
        &self,
        request: Option<Value>,
        emit: E,
    ) -> Answer<NanoCloudSendAnswerV1>
    where
        E: Fn(&NanoCloudStreamEventV1) + Send + 'static,
    {
        let request: NanoCloudSendRequestV1 = decode(request)?;
        self.cloud_host()?.send(request, emit).await
    }

    pub(crate) async fn cloud_turn_events<E>(
        &self,
        request: Option<Value>,
        emit: E,
    ) -> Answer<NanoCloudTurnEventsAnswerV1>
    where
        E: Fn(&NanoCloudStreamEventV1) + Send + 'static,
    {
        let request: NanoCloudTurnEventsRequestV1 = decode(request)?;
        self.cloud_host()?.turn_events(request, emit).await
    }

    pub(crate) async fn cloud_turns(
        &self,
        request: Option<Value>,
    ) -> Answer<NanoCloudTurnsAnswerV1> {
        let request: NanoCloudFencedRequestV1 = decode(request)?;
        self.cloud_host()?.cloud.turns(request).await
    }

    pub(crate) async fn cloud_stop(&self, request: Option<Value>) -> Answer<NanoCloudTurnAnswerV1> {
        let request: NanoCloudStopRequestV1 = decode(request)?;
        self.cloud_host()?.cloud.stop(request).await
    }

    pub(crate) async fn cloud_approval(
        &self,
        request: Option<Value>,
    ) -> Answer<NanoCloudTurnAnswerV1> {
        let request: NanoCloudApprovalRequestV1 = decode(request)?;
        self.cloud_host()?.cloud.approval(request).await
    }

    pub(crate) fn cloud_close_stream(
        &self,
        request: Option<Value>,
    ) -> Answer<NanoCloudCloseStreamAnswerV1> {
        let request: NanoCloudCloseStreamRequestV1 = decode(request)?;
        self.cloud_host()?.close_stream(request)
    }

    pub(crate) async fn cloud_send_v2(
        &self,
        request: Option<Value>,
    ) -> Answer<NanoCloudSendAnswerV2> {
        let request: NanoCloudSendRequestV1 = decode(request)?;
        self.cloud_host()?.cloud.send_v2(request).await
    }

    pub(crate) async fn cloud_turn_events_v2(
        &self,
        request: Option<Value>,
    ) -> Answer<NanoCloudTurnEventsAnswerV2> {
        let request: NanoCloudTurnEventsRequestV1 = decode(request)?;
        self.cloud_host()?.cloud.turn_events_v2(request).await
    }

    pub(crate) async fn cloud_read_stream_v2(
        &self,
        request: Option<Value>,
    ) -> Result<NanoCloudReadStreamAnswerV2, NanoCloudErrorV2> {
        let request: NanoCloudReadStreamRequestV2 = decode(request)?;
        self.cloud_host()?.cloud.read_stream_v2(request).await
    }

    pub(crate) fn cloud_close_stream_v2(
        &self,
        request: Option<Value>,
    ) -> Answer<NanoCloudCloseStreamAnswerV2> {
        let request: NanoCloudCloseStreamRequestV1 = decode(request)?;
        self.cloud_host()?.cloud.close_stream_v2(request)
    }

    /// Drop every reader of the old main-window document, returning the count.
    pub(crate) fn cloud_release_readers(&self) -> usize {
        self.cloud.as_ref().map_or(0, |cloud| {
            cloud.cloud.release_rich_document();
            cloud.streams.release_document() + cloud.cloud.release_readers()
        })
    }
}

/// Whether a page load of the webview `label` replaces the document that
/// reads cloud streams: the main window's, as it starts loading. A
/// same-document navigation (a fragment, `history.pushState`) is no page
/// load.
pub(crate) fn releases_readers(label: &str, event: PageLoadEvent) -> bool {
    label == MAIN_WINDOW && event == PageLoadEvent::Started
}

/// Drops every cloud reader whenever the main window's document is replaced (a
/// reload or a navigation): the state that read them is gone, and so is
/// every read it waited for. A send or reconnect that answers after that
/// registers no reader (`NanoCloud::release_readers`), so no reader is left
/// holding its upstream response for nobody.
pub(crate) fn reader_release_plugin<R: Runtime>() -> TauriPlugin<R> {
    tauri::plugin::Builder::<R>::new("piui-nano-cloud-readers")
        .on_page_load(|webview, payload| {
            if releases_readers(webview.label(), payload.event())
                && let Some(host) = webview.try_state::<Arc<NanoHost>>()
            {
                host.cloud_release_readers();
            }
        })
        .build()
}

/// Hands each stream frame to the main window only.
fn main_window<R: Runtime>(app: AppHandle<R>) -> impl Fn(&NanoCloudStreamEventV1) + Send + 'static {
    move |event| {
        let _ = app.emit_to(MAIN_WINDOW, NANO_CLOUD_EVENT_V1, event);
    }
}

#[tauri::command]
pub async fn nano_cloud_context_v1(
    host: State<'_, Arc<NanoHost>>,
    request: Option<Value>,
) -> Result<NanoCloudContextAnswerV1, NanoCloudErrorV1> {
    host.cloud_context(request).await
}

#[tauri::command]
pub async fn nano_cloud_context_v2(
    host: State<'_, Arc<NanoHost>>,
    request: Option<Value>,
) -> Result<NanoCloudContextAnswerV2, NanoCloudErrorV1> {
    host.cloud_context_v2(request).await
}

#[tauri::command]
pub async fn nano_cloud_conversations_v1(
    host: State<'_, Arc<NanoHost>>,
    request: Option<Value>,
) -> Result<NanoCloudConversationsAnswerV1, NanoCloudErrorV1> {
    host.cloud_conversations(request).await
}

#[tauri::command]
pub async fn nano_cloud_history_v1(
    host: State<'_, Arc<NanoHost>>,
    request: Option<Value>,
) -> Result<NanoCloudHistoryAnswerV1, NanoCloudErrorV1> {
    host.cloud_history(request).await
}

/// Sends one message, once. A `streaming` answer's frames follow as
/// `piui://nano-cloud-v1` events to the main window.
#[tauri::command]
pub async fn nano_cloud_send_v1<R: Runtime>(
    app: AppHandle<R>,
    host: State<'_, Arc<NanoHost>>,
    request: Option<Value>,
) -> Result<NanoCloudSendAnswerV1, NanoCloudErrorV1> {
    host.cloud_send(request, main_window(app)).await
}

/// The explicit reconnect from a cursor; nothing calls it by itself.
#[tauri::command]
pub async fn nano_cloud_turn_events_v1<R: Runtime>(
    app: AppHandle<R>,
    host: State<'_, Arc<NanoHost>>,
    request: Option<Value>,
) -> Result<NanoCloudTurnEventsAnswerV1, NanoCloudErrorV1> {
    host.cloud_turn_events(request, main_window(app)).await
}

#[tauri::command]
pub async fn nano_cloud_turns_v1(
    host: State<'_, Arc<NanoHost>>,
    request: Option<Value>,
) -> Result<NanoCloudTurnsAnswerV1, NanoCloudErrorV1> {
    host.cloud_turns(request).await
}

#[tauri::command]
pub async fn nano_cloud_stop_v1(
    host: State<'_, Arc<NanoHost>>,
    request: Option<Value>,
) -> Result<NanoCloudTurnAnswerV1, NanoCloudErrorV1> {
    host.cloud_stop(request).await
}

#[tauri::command]
pub async fn nano_cloud_approval_v1(
    host: State<'_, Arc<NanoHost>>,
    request: Option<Value>,
) -> Result<NanoCloudTurnAnswerV1, NanoCloudErrorV1> {
    host.cloud_approval(request).await
}

/// Detaches the host's reader of one stream: no server request, the turn
/// continues.
#[tauri::command]
pub fn nano_cloud_close_stream_v1(
    host: State<'_, Arc<NanoHost>>,
    request: Option<Value>,
) -> Result<NanoCloudCloseStreamAnswerV1, NanoCloudErrorV1> {
    host.cloud_close_stream(request)
}

/// Sends one message, once. A `streaming` answer names a reader; its frames
/// are only ever answers of `nano_cloud_read_stream_v2`.
#[tauri::command]
pub async fn nano_cloud_send_v2(
    host: State<'_, Arc<NanoHost>>,
    request: Option<Value>,
) -> Result<NanoCloudSendAnswerV2, NanoCloudErrorV1> {
    host.cloud_send_v2(request).await
}

/// The explicit reconnect from a cursor; nothing calls it by itself.
#[tauri::command]
pub async fn nano_cloud_turn_events_v2(
    host: State<'_, Arc<NanoHost>>,
    request: Option<Value>,
) -> Result<NanoCloudTurnEventsAnswerV2, NanoCloudErrorV1> {
    host.cloud_turn_events_v2(request).await
}

/// The next frame of one stream, read from the server for this read only;
/// `read-pending` while another read of it is outstanding.
#[tauri::command]
pub async fn nano_cloud_read_stream_v2(
    host: State<'_, Arc<NanoHost>>,
    request: Option<Value>,
) -> Result<NanoCloudReadStreamAnswerV2, NanoCloudErrorV2> {
    host.cloud_read_stream_v2(request).await
}

/// Drops the host's reader of one stream: no server request, the turn
/// continues.
#[tauri::command]
pub fn nano_cloud_close_stream_v2(
    host: State<'_, Arc<NanoHost>>,
    request: Option<Value>,
) -> Result<NanoCloudCloseStreamAnswerV2, NanoCloudErrorV1> {
    host.cloud_close_stream_v2(request)
}
