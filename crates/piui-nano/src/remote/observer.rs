//! One explicitly opened headless status view. This module cannot dispatch
//! desktop, transfer or terminal commands and never persists a viewer grant.

use std::time::Duration;

use tokio::sync::{mpsc, watch};
use tokio::time::Instant;

use super::frames::{
    AppInfo, DeviceInfo, DropReason, Grant, HostMessage, MAX_IN_FLIGHT, MAX_REQUEST_ID,
    PAIRING_SECONDS, PROTOCOL, RefusalCode, ShellContracts, ViewerMessage, Welcome, split_result,
};
use super::link::{self, LinkEvent, LinkHandle, LinkSender, LinkState, Settings, ViewerProfile};
use super::pairing::{RawKey, decode_key, new_nonce, pairing_code, proof_message, verify_proof};
use crate::{AccountGeneration, NanoAccount, NanoAccountStateV1, NanoAccountStatusV1};

const READ_STATUS: &str = "headless_status_v1";

/// No login identifiers, codes or key material cross this console boundary.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Notice {
    Continue,
    Online,
    EnterCode,
    Closed,
}

enum Phase {
    Hello,
    Challenge(RawKey, String),
    Confirm(String),
    Viewing,
}

struct Session {
    viewer: String,
    phase: Phase,
    expires: Instant,
}

/// Owned by one interactive console. Dropping this object closes the link.
pub struct StatusViewer {
    account: NanoAccount,
    generation: AccountGeneration,
    device: DeviceInfo,
    workspace: String,
    account_events: watch::Receiver<NanoAccountStatusV1>,
    events: mpsc::Receiver<LinkEvent>,
    handle: Option<LinkHandle>,
    sender: LinkSender,
    session: Option<Session>,
}

impl StatusViewer {
    /// Called only by an explicit local command after the host signed in.
    pub fn open(
        account: &NanoAccount,
        generation: AccountGeneration,
        workspace: &str,
    ) -> Option<Self> {
        let settings = Settings::new(account.config().api_url(&["remote", "link"]));
        Self::open_with(account, generation, workspace, settings)
    }

    pub(super) fn open_with(
        account: &NanoAccount,
        generation: AccountGeneration,
        workspace: &str,
        mut settings: Settings,
    ) -> Option<Self> {
        let account_events = account.subscribe();
        let (current, status) = account.status_with_generation();
        if generation != current || !eligible(&status, workspace) {
            return None;
        }
        let device = status.device?;
        settings.profile = ViewerProfile::HeadlessStatus;
        // One viewer, bounded by the existing per-viewer request window.
        let (tx, events) = mpsc::channel(MAX_IN_FLIGHT);
        let (handle, sender) = link::spawn_with(account.clone(), generation, tx, settings);
        Some(Self {
            account: account.clone(),
            generation,
            device: DeviceInfo {
                id: device.id,
                name: device.name,
            },
            workspace: workspace.to_owned(),
            account_events,
            events,
            handle: Some(handle),
            sender,
            session: None,
        })
    }

    fn current(&self) -> bool {
        let (generation, status) = self.account.status_with_generation();
        self.handle.is_some()
            && self.generation == generation
            && eligible(&status, &self.workspace)
            && status
                .device
                .is_some_and(|device| device.id == self.device.id)
    }

    fn close(&mut self) -> Notice {
        self.session = None;
        self.handle = None;
        Notice::Closed
    }

    /// Local approval is valid for just this signed challenge and relay session.
    /// A wrong or stale code closes the offer rather than opening another try.
    pub fn approve(&mut self, code: &str) -> bool {
        if self.current()
            && let Some(session) = &mut self.session
            && let Phase::Confirm(expected) = &session.phase
            && code == expected
            && Instant::now() < session.expires
        {
            let welcome = HostMessage::Welcome(Welcome {
                proto: PROTOCOL,
                device: self.device.clone(),
                app: AppInfo {
                    version: env!("CARGO_PKG_VERSION").to_owned(),
                },
                grant: Grant::Once,
                // An old viewer must show its version warning, never the desktop shell.
                shell: ShellContracts {
                    workspace: 0,
                    composer: 0,
                    settings: 0,
                    history: 0,
                    models: 0,
                },
                commands: vec![READ_STATUS.to_owned()],
                channels: Vec::new(),
            });
            if self.sender.send(&session.viewer, &welcome) {
                session.phase = Phase::Viewing;
                return true;
            }
        }
        self.close();
        false
    }

    /// No view ever survives a disconnect, logout, workspace switch or admission timeout.
    /// Only the console owner supplies the live count, never the browser.
    pub async fn advance(&mut self, open_transfers: impl FnOnce() -> usize) -> Notice {
        if !self.current() {
            return self.close();
        }
        let deadline = self.session.as_ref().and_then(|session| {
            (!matches!(session.phase, Phase::Viewing)).then_some(session.expires)
        });
        let event = tokio::select! {
            event = self.events.recv() => event,
            changed = self.account_events.changed() => {
                return if changed.is_ok() && self.current() { Notice::Continue } else { self.close() };
            }
            () = async {
                if let Some(deadline) = deadline { tokio::time::sleep_until(deadline).await }
                else { std::future::pending().await }
            } => return self.close(),
        };
        if !self.current() || deadline.is_some_and(|due| Instant::now() >= due) {
            return self.close();
        }
        match event {
            Some(LinkEvent::State(LinkState::Connecting)) => Notice::Continue,
            Some(LinkEvent::State(LinkState::Online)) => Notice::Online,
            Some(LinkEvent::ViewerOpen(viewer)) => {
                if let Some(active) = &self.session {
                    if active.viewer == viewer {
                        return self.close();
                    }
                    self.sender.drop_viewer(&viewer, DropReason::Denied);
                } else {
                    self.session = Some(Session {
                        viewer,
                        phase: Phase::Hello,
                        expires: Instant::now() + Duration::from_secs(PAIRING_SECONDS),
                    });
                }
                Notice::Continue
            }
            Some(LinkEvent::Message { viewer, body }) => {
                let Some(session) = self.session.as_mut().filter(|s| s.viewer == viewer) else {
                    self.sender.drop_viewer(&viewer, DropReason::Denied);
                    return Notice::Continue;
                };
                let Some((message, notice)) = session.answer(&self.device.id, body, open_transfers)
                else {
                    return self.close();
                };
                if self.sender.send(&viewer, &message) {
                    notice
                } else {
                    self.close()
                }
            }
            Some(LinkEvent::Malformed { viewer } | LinkEvent::ViewerClose(viewer))
                if self
                    .session
                    .as_ref()
                    .is_none_or(|session| session.viewer != viewer) =>
            {
                Notice::Continue
            }
            _ => self.close(),
        }
    }
}

fn eligible(status: &NanoAccountStatusV1, workspace: &str) -> bool {
    status.state == NanoAccountStateV1::SignedIn
        && status.selected_workspace_id.as_deref() == Some(workspace)
        && status.workspaces.iter().any(|item| item.id == workspace)
        && status
            .capabilities
            .as_ref()
            .is_some_and(|caps| caps.remote_access)
}

impl Session {
    fn answer(
        &mut self,
        device: &str,
        message: ViewerMessage,
        open_transfers: impl FnOnce() -> usize,
    ) -> Option<(HostMessage, Notice)> {
        match (&self.phase, message) {
            (
                Phase::Hello,
                ViewerMessage::Hello {
                    proto: PROTOCOL,
                    key,
                    ..
                },
            ) => {
                let nonce = new_nonce()?;
                self.phase = Phase::Challenge(decode_key(&key)?, nonce.clone());
                Some((HostMessage::Challenge { nonce }, Notice::Continue))
            }
            (Phase::Challenge(key, nonce), ViewerMessage::Proof { sig }) => {
                let proof = proof_message(device, &self.viewer, nonce);
                if !verify_proof(key, proof.as_bytes(), &sig) {
                    return None;
                }
                let code = pairing_code(key, nonce)?;
                self.phase = Phase::Confirm(code.clone());
                self.expires = Instant::now() + Duration::from_secs(PAIRING_SECONDS);
                Some((
                    HostMessage::Approval {
                        code,
                        expires_in: PAIRING_SECONDS,
                        profile: Some(ViewerProfile::HeadlessStatus.header()),
                    },
                    Notice::EnterCode,
                ))
            }
            (Phase::Viewing, ViewerMessage::Req { id, cmd, args }) if id <= MAX_REQUEST_ID => {
                let response = if cmd != READ_STATUS {
                    HostMessage::refusal(id, RefusalCode::NotAllowed)
                } else if !args.as_object().is_some_and(|fields| fields.is_empty()) {
                    HostMessage::refusal(id, RefusalCode::Invalid)
                } else {
                    let value =
                        serde_json::json!({ "protocol": 1, "openTransfers": open_transfers() });
                    split_result(id, true, &value.to_string())
                        .into_iter()
                        .next()?
                };
                Some((response, Notice::Continue))
            }
            _ => None,
        }
    }
}
