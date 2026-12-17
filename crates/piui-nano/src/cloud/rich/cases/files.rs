//! CSV grants belong to this API and table only. They are never conversation
//! upload handles. The same document scope revokes both registries.
use std::path::PathBuf;

use reqwest::header::CONTENT_TYPE;
use sha2::{Digest, Sha256};

use super::super::{Partial, is_handle, transfer};
use super::{
    CaseAnswer, CaseIssue, Code, Inputs, MAX_INLINE_BYTES, NanoCloud, PickRequest, Picked,
    ReleaseRequest, Result, RichAdmitted, SaveRequest, Table, valid_digest, valid_id,
};

#[derive(Clone)]
pub(crate) struct CsvGrant {
    table: Table,
    path: PathBuf,
    stamp: transfer::Stamp,
    digest: [u8; 32],
}

impl CsvGrant {
    async fn read(self) -> Result<String> {
        let bytes = transfer::read_range(self.path, self.stamp, 0, self.stamp.size)
            .await
            .map_err(|_| CaseIssue::FileChanged)?;
        let actual: [u8; 32] = Sha256::digest(&bytes).into();
        if actual != self.digest {
            return Err(CaseIssue::FileChanged.into());
        }
        let text = std::str::from_utf8(&bytes).map_err(|_| CaseIssue::InvalidCase)?;
        Ok(text.strip_prefix('\u{feff}').unwrap_or(text).to_owned())
    }
}

/// Only issued after a document and a business family were admitted.
pub struct PickTicket {
    scope: RichAdmitted,
    table: Table,
}

/// File identity comes from the current server view. Neither the IPC request
/// nor the attachment name controls the suggested extension or target path.
pub struct SaveTicket {
    scope: RichAdmitted,
    request: SaveRequest,
    extension: &'static str,
    name: String,
}

impl SaveTicket {
    #[must_use]
    pub fn suggestion(&self) -> &str {
        &self.name
    }
    #[must_use]
    pub fn extension(&self) -> &'static str {
        self.extension
    }
}

#[derive(serde::Serialize)]
pub(super) struct Tables {
    tariffs: String,
    invoices: String,
}

impl NanoCloud {
    /// Authorize a native open dialog.
    ///
    /// # Errors
    /// No live business location for this fence.
    pub fn prepare_case_pick(&self, request: PickRequest) -> Result<PickTicket> {
        Ok(PickTicket {
            scope: self.case_scope(&request.fence)?,
            table: request.table,
        })
    }

    /// Register one native CSV selection with a content digest.
    ///
    /// # Errors
    /// The document changed, the selection is unreadable or exceeds service policy.
    pub async fn complete_case_pick(
        &self,
        ticket: PickTicket,
        path: Option<PathBuf>,
    ) -> Result<CaseAnswer<Option<Picked>>> {
        let PickTicket { scope, table } = ticket;
        let Some(path) = path else {
            return self.case_answer(scope, None);
        };
        if !self.rich_holds(&scope) {
            return Err(Code::StaleFence.into());
        }
        let name = path
            .file_name()
            .and_then(|s| s.to_str())
            .filter(|s| {
                !s.contains(['/', '\\'])
                    && !s.chars().any(char::is_control)
                    && s.to_ascii_lowercase().ends_with(".csv")
            })
            .ok_or(CaseIssue::InvalidCase)?
            .to_owned();
        let stamp = transfer::probe(path.clone())
            .await
            .ok_or(CaseIssue::FileUnavailable)?;
        if stamp.size == 0 {
            return Err(CaseIssue::InvalidCase.into());
        }
        if stamp.size > MAX_INLINE_BYTES as u64 {
            return Err(CaseIssue::FileTooLarge.into());
        }
        let digest = transfer::sha256(path.clone(), stamp)
            .await
            .map_err(|_| CaseIssue::FileUnavailable)?;
        let handle = {
            let mut inner = self.rich.lock();
            if !inner.registry.in_scope(&scope.scope) || !self.holds(&scope.admitted) {
                return Err(Code::StaleFence.into());
            }
            inner
                .registry
                .add_csv(CsvGrant {
                    table,
                    path,
                    stamp,
                    digest,
                })
                .ok_or(CaseIssue::FileUnavailable)?
        };
        self.case_answer(
            scope,
            Some(Picked {
                handle,
                name,
                size: stamp.size,
            }),
        )
    }

    /// Release a selection without submitting it.
    ///
    /// # Errors
    /// Invalid handle or stale fence.
    pub fn release_case_pick(&self, request: ReleaseRequest) -> Result<CaseAnswer<()>> {
        let scope = self.case_scope(&request.fence)?;
        if !is_handle(&request.handle) {
            return Err(Code::Invalid.into());
        }
        let mut inner = self.rich.lock();
        if inner.registry.in_scope(&scope.scope) {
            inner.registry.remove_csv(&request.handle);
        }
        drop(inner);
        self.case_answer(scope, ())
    }

    pub(super) async fn case_inputs(&self, scope: &RichAdmitted, inputs: Inputs) -> Result<Tables> {
        let (tariffs, invoices) = {
            let inner = self.rich.lock();
            if !inner.registry.in_scope(&scope.scope) {
                return Err(Code::StaleFence.into());
            }
            let get = |handle: &str, table| {
                inner
                    .registry
                    .csv(handle)
                    .filter(|grant| grant.table == table)
                    .cloned()
                    .ok_or(CaseIssue::FileChanged)
            };
            (
                get(&inputs.tariffs, Table::Tariffs)?,
                get(&inputs.invoices, Table::Invoices)?,
            )
        };
        if tariffs.stamp.size + invoices.stamp.size > MAX_INLINE_BYTES as u64 {
            return Err(CaseIssue::FileTooLarge.into());
        }
        let tables = Tables {
            tariffs: tariffs.read().await?,
            invoices: invoices.read().await?,
        };
        if !self.rich_holds(scope) {
            return Err(Code::StaleFence.into());
        }
        Ok(tables)
    }

    /// Before opening any save dialog check the case version, grant and digest.
    ///
    /// # Errors
    /// Missing file, stale owner or snapshot, or incompatible format.
    pub async fn prepare_case_save(&self, request: SaveRequest) -> Result<SaveTicket> {
        let scope = self.case_scope(&request.fence)?;
        valid_id(&request.file_id)?;
        if request.version == 0 || !valid_digest(&request.sha256) {
            return Err(Code::Invalid.into());
        }
        let view = self.current_case(&scope, &request.id).await?;
        let file = view
            .files
            .iter()
            .find(|file| {
                file.id == request.file_id
                    && file.sha256.eq_ignore_ascii_case(&request.sha256)
                    && view.card.version == request.version
            })
            .ok_or(CaseIssue::CaseChanged)?;
        let extension = match file.kind.as_str() {
            "tariffs" | "invoices" => "csv",
            "report" => "xlsx",
            _ => return Err(Code::UnsupportedServer.into()),
        };
        let name = format!("{}-{}.{}", file.kind, file.revision, extension);
        Ok(SaveTicket {
            scope,
            request,
            extension,
            name,
        })
    }

    /// Download only after the save dialog. Check SHA-256 before committing
    /// the private partial file under the document and account locks.
    ///
    /// # Errors
    /// Changed version, unavailable service, mismatched file, or lost custody.
    pub async fn complete_case_save(
        &self,
        ticket: SaveTicket,
        target: Option<PathBuf>,
    ) -> Result<CaseAnswer<bool>> {
        let SaveTicket {
            scope,
            request,
            extension,
            ..
        } = ticket;
        let Some(target) = target else {
            return self.case_answer(scope, false);
        };
        if !target
            .extension()
            .is_some_and(|ext| ext.eq_ignore_ascii_case(extension))
        {
            return Err(CaseIssue::FileUnavailable.into());
        }
        let mut url = self.case_url(
            &scope,
            &["business", "cases", &request.id, "files", &request.file_id],
        );
        url.query_pairs_mut()
            .append_pair("version", &request.version.to_string());
        let reply = self
            .rich_request(&scope, |http, token| {
                http.get(url.clone()).bearer_auth(token)
            })
            .await?;
        let mut response = self.case_response(&scope, reply)?;
        let expected_type = if extension == "csv" {
            "text/csv"
        } else {
            "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
        };
        if response.status().as_u16() != 200
            || !response
                .headers()
                .get(CONTENT_TYPE)
                .and_then(|h| h.to_str().ok())
                .and_then(|mime| mime.split(';').next())
                .is_some_and(|mime| mime.trim().eq_ignore_ascii_case(expected_type))
        {
            return Err(Code::UnsupportedServer.into());
        }
        let mut binding = self.rich_binding(&scope);
        let mut partial = Partial::create(target)
            .await
            .map_err(|_| CaseIssue::FileUnavailable)?;
        let mut digest = Sha256::new();
        loop {
            let next = tokio::select! {
                biased;
                () = binding.ended() => return Err(Code::StaleFence.into()),
                chunk = response.chunk() => chunk.map_err(|_| Code::Offline)?,
            };
            let Some(chunk) = next else {
                break;
            };
            if partial.written().saturating_add(chunk.len() as u64) > MAX_INLINE_BYTES as u64 {
                return Err(CaseIssue::FileTooLarge.into());
            }
            digest.update(&chunk);
            partial
                .write(chunk)
                .await
                .map_err(|_| CaseIssue::FileUnavailable)?;
        }
        if partial.written() == 0
            || !format!("{:x}", digest.finalize()).eq_ignore_ascii_case(&request.sha256)
        {
            return Err(CaseIssue::FileChanged.into());
        }
        partial
            .commit_while(self.held(&scope))
            .await
            .map_err(|_| CaseIssue::FileUnavailable)?
            .ok_or(Code::StaleFence)?;
        self.case_answer(scope, true)
    }
}
