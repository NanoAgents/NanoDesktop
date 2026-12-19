//! Read-only company cases and confirmed deep links for the isolated browser.
//! Only the account owner's device can request a launch. The main WebView
//! sends a typed id or a fixed choice and never receives a token, launch code or URL.

use reqwest::header::ACCEPT;
use serde::de::DeserializeOwned;
use serde::{Deserialize, Deserializer, Serialize};
use url::Url;

use super::{
    Admitted, Answer, NanoCloud, NanoCloudErrorCodeV1 as Code, NanoCloudErrorV1,
    NanoCloudFencedRequestV1, NanoCloudHostFenceV1, NanoCloudProtocolV1, Operation, Reply,
    json_body, refuse,
};
use crate::context_transfers::TransferId;
use crate::discovery::site_url;
use crate::net::{API_TIMEOUT, json_answer};

const TARGET_HEADER: &str = "X-Nano-Cloud-Target";

/// Canonical, non-empty Guid in the server's D format.
pub(super) fn is_guid(id: &str) -> bool {
    id.len() == 36
        && id != "00000000-0000-0000-0000-000000000000"
        && id.bytes().enumerate().all(|(index, byte)| match index {
            8 | 13 | 18 | 23 => byte == b'-',
            _ => byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte),
        })
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct NanoCloudCaseRequestV1 {
    pub fence: NanoCloudHostFenceV1,
    pub id: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum NanoCloudCaseResponsibilityV1 {
    Owner,
    Substitute,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum NanoCloudCaseKindV1 {
    Delivery,
    Work,
}

fn kind_opt<'de, D: Deserializer<'de>>(
    deserializer: D,
) -> Result<Option<NanoCloudCaseKindV1>, D::Error> {
    let value = Option::<String>::deserialize(deserializer)?;
    Ok(match value.as_deref() {
        Some("delivery") => Some(NanoCloudCaseKindV1::Delivery),
        Some("work") => Some(NanoCloudCaseKindV1::Work),
        _ => None,
    })
}

fn responsibility_opt<'de, D: Deserializer<'de>>(
    deserializer: D,
) -> Result<Option<NanoCloudCaseResponsibilityV1>, D::Error> {
    let value = Option::<String>::deserialize(deserializer)?;
    Ok(match value.as_deref() {
        Some("owner") => Some(NanoCloudCaseResponsibilityV1::Owner),
        Some("substitute") => Some(NanoCloudCaseResponsibilityV1::Substitute),
        _ => None,
    })
}

pub(super) fn normalize_card(card: &mut NanoCloudCaseCardV1) {
    if !card.can_decide
        || card.state != "review"
        || card
            .question
            .as_deref()
            .is_none_or(|value| value.trim().is_empty())
    {
        card.question = None;
    }
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NanoCloudCaseCardV1 {
    pub id: String,
    pub title: String,
    pub version: u32,
    pub revision: u32,
    pub state: String,
    pub updated_at_utc: String,
    pub can_decide: bool,
    pub independent: bool,
    #[serde(
        default,
        deserialize_with = "responsibility_opt",
        skip_serializing_if = "Option::is_none"
    )]
    pub responsibility: Option<NanoCloudCaseResponsibilityV1>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub question: Option<String>,
    #[serde(
        default,
        deserialize_with = "kind_opt",
        skip_serializing_if = "Option::is_none"
    )]
    pub kind: Option<NanoCloudCaseKindV1>,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NanoCloudCaseEventV1 {
    pub version: u32,
    pub at_utc: String,
    pub action: String,
    pub revision: u32,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NanoCloudCaseFileV1 {
    pub id: String,
    pub kind: String,
    pub name: String,
    pub revision: u32,
    pub sha256: String,
    pub at_utc: String,
}

/// Keep the decimal spelling from the .NET report. An intermediate f64 (even
/// inside serde_json::Value) can lose a cent before the WebView sees it.
pub(super) fn money<'de, D: Deserializer<'de>>(d: D) -> Result<String, D::Error> {
    let raw = Box::<serde_json::value::RawValue>::deserialize(d)?;
    let value = raw.get();
    if !value.contains(['e', 'E'])
        && (value.starts_with('-') || value.as_bytes().first().is_some_and(u8::is_ascii_digit))
    {
        Ok(value.to_owned())
    } else {
        Err(serde::de::Error::custom("expected a JSON decimal"))
    }
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NanoCloudCaseSummaryV1 {
    #[serde(deserialize_with = "money")]
    pub billed: String,
    #[serde(deserialize_with = "money")]
    pub verified_billed: String,
    #[serde(deserialize_with = "money")]
    pub expected: String,
    #[serde(deserialize_with = "money")]
    pub difference: String,
    pub unresolved: u32,
    pub currency: String,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NanoCloudCaseDetailV1 {
    pub card: NanoCloudCaseCardV1,
    pub history: Vec<NanoCloudCaseEventV1>,
    pub files: Vec<NanoCloudCaseFileV1>,
    pub summary: Option<NanoCloudCaseSummaryV1>,
    pub question: Option<String>,
    pub receipt_id: Option<String>,
}

#[derive(Deserialize)]
struct Cases {
    cases: Vec<NanoCloudCaseCardV1>,
}

#[derive(Serialize)]
pub struct NanoCloudCasesAnswerV1 {
    pub protocol: NanoCloudProtocolV1,
    pub fence: NanoCloudHostFenceV1,
    pub cases: Vec<NanoCloudCaseCardV1>,
}

#[derive(Serialize)]
pub struct NanoCloudCaseAnswerV1 {
    pub protocol: NanoCloudProtocolV1,
    pub fence: NanoCloudHostFenceV1,
    pub detail: NanoCloudCaseDetailV1,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum NanoCloudTargetKindV1 {
    Business,
    Context,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct NanoCloudTargetRequestV1 {
    pub fence: NanoCloudHostFenceV1,
    pub kind: NanoCloudTargetKindV1,
    pub id: String,
}

/// Each choice has its own capability. No free-form target, URL or agent id.
#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum NanoCloudAssistantDestinationV1 {
    New,
    Department,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct NanoCloudAssistantRequestV1 {
    pub fence: NanoCloudHostFenceV1,
    pub destination: NanoCloudAssistantDestinationV1,
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum NanoCloudBusinessSectionV1 {
    Knowledge,
    Forms,
    People,
    Usage,
    Devices,
    Audit,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct NanoCloudBusinessSectionRequestV1 {
    pub fence: NanoCloudHostFenceV1,
    pub destination: NanoCloudBusinessSectionV1,
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum NanoCloudCatalogDestinationV1 {
    Skills,
    Tasks,
    Schedule,
    Graphs,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct NanoCloudCatalogRequestV1 {
    pub fence: NanoCloudHostFenceV1,
    pub destination: NanoCloudCatalogDestinationV1,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Launch {
    url: String,
    expires_at: String,
    target: String,
    workspace_id: String,
    profile_id: String,
}

/// Non-serializable ticket for immediate use. SSO enforces expiry and one-time
/// consumption. Do not cache. The native window checks custody on open.
pub struct NanoCloudTargetTicket {
    owner: NanoCloud,
    admitted: Admitted,
    url: Url,
}

impl NanoCloudTargetTicket {
    pub fn current(&self) -> bool {
        self.owner.holds(&self.admitted)
    }

    /// The native window's URL, only while the owner is current.
    pub fn url(&self) -> Option<&Url> {
        self.current().then_some(&self.url)
    }
}

fn desktop_sso(url: &Url) -> bool {
    if url.path() != "/api/hermes/sso/desktop" || url.fragment().is_some() {
        return false;
    }
    let (mut code, mut workspace) = (false, false);
    for (key, value) in url.query_pairs() {
        match key.as_ref() {
            "code" if !code && !value.trim().is_empty() && value.len() <= 256 => code = true,
            "workspace" if !workspace && !value.trim().is_empty() => workspace = true,
            _ => return false,
        }
    }
    code
}

async fn read<T: DeserializeOwned>(reply: Reply) -> Answer<T> {
    match reply {
        Reply::Ok(response) => json_answer(response)
            .await
            .map_err(|error| Code::from_account(error).into()),
        other => {
            json_body(other).await?;
            refuse(Code::UnsupportedServer)
        }
    }
}

impl NanoCloud {
    async fn read_business<T: DeserializeOwned>(
        &self,
        admitted: &Admitted,
        route: &[&str],
    ) -> Answer<T> {
        let url = self.url(&admitted.custody.workspace, route);
        let reply = self
            .fenced(Operation::Business, admitted, |http, token| {
                http.get(url.clone())
                    .bearer_auth(token)
                    .header(ACCEPT, "application/json")
                    .timeout(API_TIMEOUT)
            })
            .await?;
        self.deliver(admitted, read(reply).await)
    }

    /// Current employee's readable cases, never a directory of the workplace.
    ///
    /// # Errors
    /// A stale owner, missing entitlement or invalid server response.
    pub async fn cases(&self, request: NanoCloudFencedRequestV1) -> Answer<NanoCloudCasesAnswerV1> {
        let admitted = self.admit_family(&request.fence, "business", 1)?;
        let mut result: Cases = self
            .read_business(&admitted, &["business", "cases"])
            .await?;
        let mut unique = std::collections::HashSet::new();
        if result
            .cases
            .iter()
            .any(|card| !is_guid(&card.id) || !unique.insert(&card.id))
        {
            return refuse(Code::UnsupportedServer);
        }
        for card in &mut result.cases {
            normalize_card(card);
        }
        Ok(NanoCloudCasesAnswerV1 {
            protocol: NanoCloudProtocolV1,
            fence: admitted.fence,
            cases: result.cases,
        })
    }

    /// The case card, history and report. No file content, notes or actor ids.
    ///
    /// # Errors
    /// As for the list, plus an inaccessible or changed case.
    pub async fn case_detail(
        &self,
        request: NanoCloudCaseRequestV1,
    ) -> Answer<NanoCloudCaseAnswerV1> {
        let admitted = self.admit_family(&request.fence, "business", 1)?;
        if !is_guid(&request.id) {
            return refuse(Code::Invalid);
        }
        let mut detail: NanoCloudCaseDetailV1 = self
            .read_business(&admitted, &["business", "cases", &request.id])
            .await?;
        if detail.card.id != request.id
            || detail.receipt_id.as_ref().is_some_and(|id| !is_guid(id))
            || detail.files.iter().any(|file| {
                !is_guid(&file.id)
                    || file.sha256.len() != 64
                    || !file.sha256.bytes().all(|byte| byte.is_ascii_hexdigit())
            })
        {
            return refuse(Code::UnsupportedServer);
        }
        normalize_card(&mut detail.card);
        Ok(NanoCloudCaseAnswerV1 {
            protocol: NanoCloudProtocolV1,
            fence: admitted.fence,
            detail,
        })
    }

    /// Request an SSO link to precisely one checked target. Never fall back
    /// to a previous window, another workspace, a public URL or a local route.
    ///
    /// # Errors
    /// As for a case read, plus an unconfirmed target or unexpected SSO origin.
    pub async fn target_ticket(
        &self,
        request: NanoCloudTargetRequestV1,
    ) -> Answer<NanoCloudTargetTicket> {
        let (family, prefix) = match request.kind {
            NanoCloudTargetKindV1::Business if is_guid(&request.id) => ("business", "business"),
            NanoCloudTargetKindV1::Context if TransferId::parse(&request.id).is_ok() => {
                ("conversations", "context")
            }
            _ => return refuse(Code::Invalid),
        };
        let admitted = self.admit_family(&request.fence, family, 1)?;
        let target = format!("{prefix}/{}", request.id);
        self.issue_target(admitted, &target).await
    }

    /// Open the workspace's creation form or department library. The web app
    /// owns the form, permissions and all subsequent actions.
    ///
    /// # Errors
    /// A stale owner, missing capability or unconfirmed SSO target.
    pub async fn assistant_ticket(
        &self,
        request: NanoCloudAssistantRequestV1,
    ) -> Answer<NanoCloudTargetTicket> {
        let (family, target) = match request.destination {
            NanoCloudAssistantDestinationV1::New => ("assistantcreate", "assistant/new"),
            NanoCloudAssistantDestinationV1::Department => {
                ("departmentassistants", "business/assistants")
            }
        };
        let admitted = self.admit_family(&request.fence, family, 1)?;
        self.issue_target(admitted, target).await
    }

    /// Open one approved company section. The page owns all reads and mutations.
    ///
    /// # Errors
    /// The owner changed, the section was not offered or the SSO target was not confirmed.
    pub async fn business_section_ticket(
        &self,
        request: NanoCloudBusinessSectionRequestV1,
    ) -> Answer<NanoCloudTargetTicket> {
        use NanoCloudBusinessSectionV1 as Section;
        let (grant, target) = match request.destination {
            Section::Knowledge => ("businessknowledge", "business/knowledge"),
            Section::Forms => ("businessforms", "business/forms"),
            Section::People => ("businesspeople", "business/people"),
            Section::Usage => ("businessusage", "business/usage"),
            Section::Devices => ("businessdevices", "business/devices"),
            Section::Audit => ("businessaudit", "business/audit"),
        };
        let base = self.admit_family(&request.fence, "business", 1)?;
        let admitted = self.deliver(&base, self.admit_family(&request.fence, grant, 1))?;
        self.issue_target(admitted, target).await
    }

    /// Open an existing profile page, never a row, a URL or a write operation.
    ///
    /// # Errors
    /// The account changed, the family is missing or the server did not confirm the target.
    pub async fn catalog_ticket(
        &self,
        request: NanoCloudCatalogRequestV1,
    ) -> Answer<NanoCloudTargetTicket> {
        use NanoCloudCatalogDestinationV1 as Page;
        let (admitted, target) = match request.destination {
            Page::Skills => (
                self.admit_work_catalog(&request.fence, "skills", 1)?,
                "skills",
            ),
            Page::Tasks => (
                self.admit_work_catalog(&request.fence, "automation", 1)?,
                "tasks",
            ),
            Page::Schedule => (
                self.admit_work_catalog(&request.fence, "automation", 1)?,
                "schedule",
            ),
            Page::Graphs => (
                self.admit_work_catalog_any(
                    &request.fence,
                    &[("automation", 2), ("graphpage", 1)],
                )?,
                "graphs",
            ),
        };
        self.issue_target(admitted, target).await
    }

    async fn issue_target(
        &self,
        admitted: Admitted,
        target: &str,
    ) -> Answer<NanoCloudTargetTicket> {
        let url = self.url(&admitted.custody.workspace, &["launch"]);
        let reply = self
            .fenced(Operation::Launch, &admitted, |http, token| {
                http.post(url.clone())
                    .bearer_auth(token)
                    .header(TARGET_HEADER, target)
                    .header(ACCEPT, "application/json")
                    .timeout(API_TIMEOUT)
            })
            .await?;
        let launch: Launch = self.deliver(&admitted, read(reply).await)?;
        let address = site_url(self.account().config(), &launch.url)
            .map_err(|_| NanoCloudErrorV1::from(Code::UnsupportedServer))?;
        if launch.target != target
            || launch.workspace_id != admitted.custody.workspace
            || launch.profile_id != admitted.profile
            || launch.expires_at.is_empty()
            || !desktop_sso(&address)
        {
            return refuse(Code::UnsupportedServer);
        }
        Ok(NanoCloudTargetTicket {
            owner: self.clone(),
            admitted,
            url: address,
        })
    }
}
