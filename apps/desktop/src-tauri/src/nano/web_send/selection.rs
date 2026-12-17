//! Consent and recovery for a selected continuation copy.
//!
//! The journal belongs to one device, server, workspace and local chat. It
//! contains opaque ids and hashes, never the messages, a path, a ZIP or a token.
//! A lost reply leaves a frozen attempt. Rebuild those rows from the original
//! and use its key only if the whole archive still matches.

use std::collections::HashSet;
use std::fs::{self, File};
use std::path::Path;
use std::sync::OnceLock;

use piui_nano::context_transfers::{ImportKey, ImportWorkspaceId, TransferId};
use piui_runtime::workspace_runtime::{BlockKind, BlockStatus, NativeBlock};
use serde::{Deserialize, Serialize};
use sha2::{Digest as _, Sha256};
use uuid::Uuid;

use super::{NanoHost, NanoWebSendError as Error, prepare_folder};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PreviewRequest {
    pub session_id: String,
    pub workspace_id: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ReceiptRequest {
    pub session_id: String,
    pub workspace_id: String,
    pub ticket: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Selection {
    pub ticket: String,
    pub messages: Vec<String>,
    pub intent: Intent,
}

#[derive(Debug, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "kebab-case")]
pub(super) enum Intent {
    Copy,
    Retry,
    Separate,
}

#[derive(Serialize)]
pub(super) struct Row {
    pub id: String,
    role: &'static str,
    text: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Pending {
    pub messages: Vec<String>,
    pub attachment_ids: Vec<String>,
    pub unavailable: bool,
    pub can_check: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Preview {
    pub(super) ticket: String,
    pub(super) messages: Vec<Row>,
    pub(super) pending: Option<Pending>,
    pub(super) previous_transfer_id: Option<TransferId>,
}

fn hash(value: impl Serialize) -> Result<String, Error> {
    let bytes = serde_json::to_vec(&value).map_err(|_| Error::Unavailable)?;
    Ok(format!("{:x}", Sha256::digest(&bytes)))
}

#[derive(PartialEq, Eq)]
pub(super) struct Owner {
    pub scope: String,
    pub profile: String,
    pub epoch: String,
}

impl Owner {
    pub fn current(nano: &NanoHost, session: &str, workspace: &str) -> Result<Self, Error> {
        // A preview cannot be replayed in another process, including a
        // fresh sign-in on the same device. Only a saved attempt can resume.
        static PROCESS: OnceLock<Uuid> = OnceLock::new();
        let before = nano.window_epoch().ok_or(Error::Unavailable)?;
        let status = nano.status();
        let chosen = status
            .workspaces
            .iter()
            .find(|row| row.id == workspace)
            .ok_or(Error::WorkspaceNotAllowed)?;
        let profile = chosen
            .profile_id
            .as_deref()
            .filter(|p| piui_nano::cloud::is_profile_id(p))
            .ok_or(Error::ProfileUnavailable)?;
        let device = status.device.as_ref().ok_or(Error::SignInRequired)?;
        let scope = hash((
            "context-copy-v1",
            status.server.origin,
            &device.id,
            workspace,
            session,
        ))?;
        let epoch = hash((
            PROCESS.get_or_init(Uuid::new_v4),
            before,
            &chosen.name,
            chosen.role,
        ))?;
        if nano.window_epoch() != Some(before) {
            return Err(Error::SelectionChanged);
        }
        Ok(Self {
            scope,
            profile: profile.to_owned(),
            epoch,
        })
    }

    pub fn ensure(&self, nano: &NanoHost, session: &str, workspace: &str) -> Result<(), Error> {
        if self != &Self::current(nano, session, workspace)? {
            return Err(Error::SelectionChanged);
        }
        Ok(())
    }

    fn row(&self, block: &NativeBlock) -> Result<Option<Row>, Error> {
        let role = match block.kind {
            BlockKind::User => "user",
            BlockKind::Assistant => "assistant",
            _ => return Ok(None),
        };
        if block.status != BlockStatus::Complete || block.truncated == Some(true) {
            return Ok(None);
        }
        let Some(text) = block.text.as_deref().filter(|text| !text.trim().is_empty()) else {
            return Ok(None);
        };
        Ok(Some(Row {
            id: hash((&self.scope, &self.profile, &block.id, role, text))?,
            role,
            text: text.to_owned(),
        }))
    }

    pub fn preview(&self, folder: &Path, blocks: &[NativeBlock]) -> Result<Preview, Error> {
        let journal = Journal::load(folder, self)?;
        self.describe(blocks, &journal)
    }

    fn describe(&self, blocks: &[NativeBlock], journal: &Journal) -> Result<Preview, Error> {
        let messages = blocks
            .iter()
            .filter_map(|block| self.row(block).transpose())
            .collect::<Result<Vec<_>, _>>()?;
        let available: HashSet<_> = messages.iter().map(|m| &m.id).collect();
        if available.len() != messages.len() {
            return Err(Error::SelectionChanged);
        }
        let ticket = hash((
            &self.scope,
            &self.profile,
            &self.epoch,
            journal,
            messages.iter().map(|r| &r.id).collect::<Vec<_>>(),
        ))?;
        let pending = journal.pending.as_ref().map(|attempt| {
            let same = attempt.profile == self.profile;
            Pending {
                can_check: same,
                messages: if same {
                    attempt.messages.clone()
                } else {
                    Vec::new()
                },
                attachment_ids: if same {
                    attempt.attachments.clone()
                } else {
                    Vec::new()
                },
                unavailable: !same || !attempt.messages.iter().all(|id| available.contains(id)),
            }
        });
        let previous_transfer_id = journal
            .latest
            .as_ref()
            .filter(|link| link.profile == self.profile)
            .map(|link| link.id.clone());
        Ok(Preview {
            ticket,
            messages,
            pending,
            previous_transfer_id,
        })
    }

    pub fn receipt(
        &self,
        folder: &Path,
        blocks: &[NativeBlock],
        ticket: &str,
        workspace: &ImportWorkspaceId,
    ) -> Result<(Journal, ImportKey, u64), Error> {
        let journal = Journal::load(folder, self)?;
        let pending = journal.pending.as_ref().ok_or(Error::SelectionChanged)?;
        if pending.profile != self.profile || self.describe(blocks, &journal)?.ticket != ticket {
            return Err(Error::SelectionChanged);
        }
        let key =
            ImportKey::for_snapshot(workspace, &pending.sha256).map_err(|_| Error::Unavailable)?;
        if key.as_str() != pending.key {
            return Err(Error::Unavailable);
        }
        let count = pending.attachments.len() as u64;
        Ok((journal, key, count))
    }

    /// Preserve native chronological order. A missing message, duplicate id,
    /// changed preview or an attempt to add content on retry fails as a unit.
    pub fn select(
        &self,
        folder: &Path,
        blocks: &mut Vec<NativeBlock>,
        choice: &Selection,
        attachments: &[String],
    ) -> Result<Plan, Error> {
        let journal = Journal::load(folder, self)?;
        let preview = self.describe(blocks, &journal)?;
        if preview.ticket != choice.ticket {
            return Err(Error::SelectionChanged);
        }
        match (&journal.pending, &choice.intent) {
            (None, Intent::Copy) | (Some(_), Intent::Separate) => {}
            (Some(prior), Intent::Retry)
                if prior.profile == self.profile
                    && prior.messages == choice.messages
                    && prior.attachments == attachments => {}
            _ => return Err(Error::SelectionChanged),
        }
        if choice.messages.is_empty() {
            return Err(Error::NothingToSend);
        }
        let requested: HashSet<_> = choice.messages.iter().collect();
        if requested.len() != choice.messages.len() {
            return Err(Error::Invalid);
        }
        let mut ordered = Vec::new();
        let mut chosen = Vec::new();
        for block in std::mem::take(blocks) {
            if let Some(row) = self.row(&block)?
                && requested.contains(&row.id)
            {
                ordered.push(row.id);
                chosen.push(block);
            }
        }
        if ordered != choice.messages {
            return Err(Error::SelectionChanged);
        }
        *blocks = chosen;
        Ok(Plan {
            journal,
            attempt: Attempt {
                profile: self.profile.clone(),
                messages: ordered,
                attachments: attachments.to_vec(),
                sha256: String::new(),
                key: String::new(),
            },
            retry: choice.intent == Intent::Retry,
        })
    }
}

#[derive(Deserialize, Serialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
struct Attempt {
    profile: String,
    messages: Vec<String>,
    attachments: Vec<String>,
    sha256: String,
    key: String,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Link {
    profile: String,
    id: TransferId,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Journal {
    version: u8,
    scope: String,
    pending: Option<Attempt>,
    latest: Option<Link>,
}

fn plain(meta: &std::fs::Metadata) -> bool {
    if meta.is_symlink() {
        return false;
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt as _;
        const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x400;
        if meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
            return false;
        }
    }
    true
}

fn receipts(folder: &Path) -> Result<std::path::PathBuf, Error> {
    let dir = folder.join("receipts");
    for path in [folder, &dir] {
        if fs::symlink_metadata(path).is_ok_and(|m| !m.is_dir() || !plain(&m)) {
            return Err(Error::Unavailable);
        }
        prepare_folder(path).map_err(|_| Error::Unavailable)?;
    }
    Ok(dir)
}

impl Journal {
    fn load(folder: &Path, owner: &Owner) -> Result<Self, Error> {
        let file = receipts(folder)?.join(format!("{}.json", owner.scope));
        match fs::symlink_metadata(&file) {
            Ok(meta) if meta.is_file() && plain(&meta) => {}
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                return Ok(Self {
                    version: 1,
                    scope: owner.scope.clone(),
                    pending: None,
                    latest: None,
                });
            }
            _ => return Err(Error::Unavailable),
        }
        let saved: Self =
            serde_json::from_reader(File::open(file).map_err(|_| Error::Unavailable)?)
                .map_err(|_| Error::Unavailable)?;
        if saved.version != 1 || saved.scope != owner.scope {
            return Err(Error::Unavailable);
        }
        Ok(saved)
    }

    fn save(&self, folder: &Path) -> Result<(), Error> {
        let dir = receipts(folder)?;
        let temp = tempfile::NamedTempFile::new_in(&dir).map_err(|_| Error::Unavailable)?;
        serde_json::to_writer(&temp, self).map_err(|_| Error::Unavailable)?;
        temp.as_file().sync_all().map_err(|_| Error::Unavailable)?;
        temp.persist(dir.join(format!("{}.json", self.scope)))
            .map_err(|_| Error::Unavailable)?;
        #[cfg(unix)]
        File::open(dir)
            .and_then(|d| d.sync_all())
            .map_err(|_| Error::Unavailable)?;
        Ok(())
    }

    pub fn finish(mut self, folder: &Path, transfer: Option<&TransferId>) -> Result<(), Error> {
        let attempt = self.pending.take().ok_or(Error::Unavailable)?;
        if let Some(id) = transfer {
            self.latest = Some(Link {
                profile: attempt.profile,
                id: id.clone(),
            });
        }
        self.save(folder)
    }
}

pub(super) struct Upload {
    pub journal: Journal,
    // Some(None) is an initial attempt, None is a retry of an ambiguous one.
    restore: Option<Option<Attempt>>,
}

impl Upload {
    pub fn refused(mut self, folder: &Path) -> Result<(), Error> {
        if let Some(previous) = self.restore {
            self.journal.pending = previous;
            self.journal.save(folder)?;
        }
        Ok(())
    }
}

pub(super) struct Plan {
    journal: Journal,
    attempt: Attempt,
    retry: bool,
}

impl Plan {
    pub fn begin(
        mut self,
        folder: &Path,
        workspace: &ImportWorkspaceId,
        sha256: &str,
    ) -> Result<(Upload, ImportKey), Error> {
        let derived = ImportKey::for_snapshot(workspace, sha256).map_err(|_| Error::Unavailable)?;
        self.attempt.sha256 = sha256.to_owned();
        self.attempt.key = derived.as_str().to_owned();
        if self.retry {
            let prior = self
                .journal
                .pending
                .as_ref()
                .ok_or(Error::SelectionChanged)?;
            if prior != &self.attempt {
                return Err(Error::SelectionChanged);
            }
            let key = ImportKey::parse(&prior.key).map_err(|_| Error::Unavailable)?;
            return Ok((
                Upload {
                    journal: self.journal,
                    restore: None,
                },
                key,
            ));
        }
        let restore = Some(self.journal.pending.replace(self.attempt));
        self.journal.save(folder)?;
        Ok((
            Upload {
                journal: self.journal,
                restore,
            },
            derived,
        ))
    }
}
