//! Profile-scoped cloud catalog. Only typed list rows reach the WebView. An
//! explicit persona is valid on the first turn alone. No browser-supplied
//! route, token, permission or model policy is accepted here.

use reqwest::header::ACCEPT;
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use std::collections::HashSet;
use url::Url;

use super::{
    Admitted, Answer, NanoCloud, NanoCloudErrorCodeV1 as Code, NanoCloudErrorV1,
    NanoCloudFencedRequestV1, NanoCloudHostFenceV1, NanoCloudProtocolV1, NanoCloudRichErrorV1,
    NanoCloudSendAnswerV2, NanoCloudSendRequestV1, NanoCloudSendRichAnswerV1,
    NanoCloudSendRichRequestV1, Operation, json_body, refuse,
};
use crate::net::API_TIMEOUT;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct NanoCloudSkillsRequestV1 {
    pub fence: NanoCloudHostFenceV1,
    pub agent_id: i32,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct NanoCloudSendAgentRequestV1<T> {
    pub agent_id: i32,
    pub turn: T,
}

#[derive(Deserialize, Serialize)]
pub struct NanoCloudAgentV1 {
    pub id: i32,
    pub name: String,
}

#[derive(Deserialize, Serialize)]
pub struct NanoCloudSkillV1 {
    pub name: String,
    pub description: Option<String>,
    pub category: Option<String>,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NanoCloudTaskV1 {
    pub id: i32,
    pub title: String,
    pub state: String,
    pub assigned_agent_name: Option<String>,
    pub created_at_utc: String,
    pub completed_at_utc: Option<String>,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NanoCloudScheduleV1 {
    pub id: String,
    pub name: String,
    pub schedule_kind: String,
    pub interval_minutes: Option<i32>,
    pub cron_expression: Option<String>,
    pub run_at: Option<String>,
    pub enabled: bool,
    pub state: String,
    pub next_run_at: Option<String>,
    pub last_run_at: Option<String>,
}

#[derive(Serialize)]
pub struct NanoCloudCatalogAnswerV1<T> {
    pub protocol: NanoCloudProtocolV1,
    pub fence: NanoCloudHostFenceV1,
    pub items: Vec<T>,
}

/// Isolated from the v1 list so a legacy viewer cannot mislabel a graph
/// schedule as an ordinary runtime job. Only these fields may cross IPC.
#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NanoCloudGraphScheduleV2 {
    source: ScheduleSource,
    id: String,
    draft_id: String,
    draft_revision: i32,
    name: String,
    enabled: bool,
    state: String,
    schedule_kind: GraphCadence,
    interval_minutes: Option<i32>,
    run_at: Option<String>,
    next_run_at: Option<String>,
    last_run_at: Option<String>,
    time_zone: Option<String>,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
enum ScheduleSource {
    Graph,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
enum GraphCadence {
    Once,
    Interval,
}

/// V3 opts in to one nullable fact. Neither a provider status nor its error
/// text can cross the IPC boundary, even if a server includes them.
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NanoCloudScheduleV3 {
    #[serde(flatten)]
    job: NanoCloudScheduleV1,
    last_run_failed: Option<bool>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NanoCloudSchedulesAnswer<T> {
    protocol: u8,
    fence: NanoCloudHostFenceV1,
    items: Vec<T>,
    graph_schedules: Option<Vec<NanoCloudGraphScheduleV2>>,
}

pub type NanoCloudSchedulesAnswerV2 = NanoCloudSchedulesAnswer<NanoCloudScheduleV1>;
pub type NanoCloudSchedulesAnswerV3 = NanoCloudSchedulesAnswer<NanoCloudScheduleV3>;

fn graph_schedules(value: serde_json::Value) -> Option<Vec<NanoCloudGraphScheduleV2>> {
    let rows: Vec<NanoCloudGraphScheduleV2> = serde_json::from_value(value).ok()?;
    let mut ids = HashSet::new();
    for row in &rows {
        if !super::business::is_guid(&row.id)
            || !super::business::is_guid(&row.draft_id)
            || row.draft_revision <= 0
            || row.state.trim().is_empty()
            // Server timestamps are absolute UTC. The renderer verifies
            // calendar validity before formatting in the local time zone.
            || [&row.run_at, &row.next_run_at, &row.last_run_at]
                .into_iter().flatten().any(|at| !at.ends_with('Z'))
            || !ids.insert(&row.id)
            || !matches!(
                (&row.schedule_kind, row.interval_minutes),
                (GraphCadence::Once, None) | (GraphCadence::Interval, Some(1..))
            )
        {
            return None;
        }
    }
    Some(rows)
}

impl NanoCloud {
    pub(super) fn admit_work_catalog(
        &self,
        fence: &NanoCloudHostFenceV1,
        family: &str,
        version: u64,
    ) -> Answer<Admitted> {
        let catalog = self.admit_family(fence, "workcatalog", 1)?;
        self.deliver(&catalog, self.admit_family(fence, family, version))
    }

    async fn catalog_rows<T: DeserializeOwned>(
        &self,
        fence: &NanoCloudHostFenceV1,
        family: &str,
        path: &[&str],
        field: &str,
    ) -> Answer<NanoCloudCatalogAnswerV1<T>> {
        let admitted = self.admit_family(fence, family, 1)?;
        let url = self.url(&admitted.custody.workspace, path);
        let reply = self
            .fenced(Operation::Catalog, &admitted, |http, token| {
                http.get(url.clone())
                    .bearer_auth(token)
                    .header(ACCEPT, "application/json")
                    .timeout(API_TIMEOUT)
            })
            .await?;
        let mut body = self.deliver(&admitted, json_body(reply).await)?;
        let rows = body.get_mut(field).ok_or(Code::UnsupportedServer)?.take();
        let items = serde_json::from_value(rows)
            .map_err(|_| NanoCloudErrorV1::from(Code::UnsupportedServer))?;
        self.deliver(
            &admitted,
            Ok(NanoCloudCatalogAnswerV1 {
                protocol: NanoCloudProtocolV1,
                fence: admitted.fence.clone(),
                items,
            }),
        )
    }

    /// Primary agent (id 0) and active personal agents, in server order.
    ///
    /// # Errors
    /// Missing capability, stale owner, unavailable or malformed catalog.
    pub async fn agents(
        &self,
        request: NanoCloudFencedRequestV1,
    ) -> Answer<NanoCloudCatalogAnswerV1<NanoCloudAgentV1>> {
        let rows = self
            .catalog_rows::<NanoCloudAgentV1>(
                &request.fence,
                "personas",
                &["catalog", "agents"],
                "agents",
            )
            .await?;
        let mut ids = HashSet::new();
        if rows.items.first().is_none_or(|main| main.id != 0)
            || rows
                .items
                .iter()
                .any(|agent| agent.id < 0 || !ids.insert(agent.id) || agent.name.trim().is_empty())
        {
            return refuse(Code::UnsupportedServer);
        }
        Ok(rows)
    }

    /// Allowed skills for this agent, never tool grants.
    ///
    /// # Errors
    /// As for agents, or the selected agent is unavailable.
    pub async fn skills(
        &self,
        request: NanoCloudSkillsRequestV1,
    ) -> Answer<NanoCloudCatalogAnswerV1<NanoCloudSkillV1>> {
        if request.agent_id < 0 {
            return refuse(Code::Invalid);
        }
        if request.agent_id > 0 {
            self.admit_family(&request.fence, "personas", 1)?;
        }
        self.catalog_rows(
            &request.fence,
            "skills",
            &["catalog", "agents", &request.agent_id.to_string(), "skills"],
            "skills",
        )
        .await
    }

    /// Tasks assigned in this profile, excluding business case content.
    ///
    /// # Errors
    /// Missing capability, stale owner, unavailable or malformed task list.
    pub async fn tasks(
        &self,
        request: NanoCloudFencedRequestV1,
    ) -> Answer<NanoCloudCatalogAnswerV1<NanoCloudTaskV1>> {
        self.catalog_rows(&request.fence, "automation", &["catalog", "tasks"], "tasks")
            .await
    }

    /// Scheduled jobs without prompts, output or delivery targets.
    ///
    /// # Errors
    /// Missing capability, stale owner, unavailable or malformed schedule list.
    pub async fn schedules(
        &self,
        request: NanoCloudFencedRequestV1,
    ) -> Answer<NanoCloudCatalogAnswerV1<NanoCloudScheduleV1>> {
        self.catalog_rows(
            &request.fence,
            "automation",
            &["catalog", "schedules"],
            "schedules",
        )
        .await
    }

    /// One authorized read. Legacy runtime jobs and graph rules have
    /// different identities, revision semantics and execution owners.
    ///
    /// # Errors
    /// Missing v2 capability, stale owner or unavailable runtime catalog.
    pub async fn schedules_v2(
        &self,
        request: NanoCloudFencedRequestV1,
    ) -> Answer<NanoCloudSchedulesAnswerV2> {
        let admitted = self.admit_family(&request.fence, "automation", 2)?;
        self.schedule_rows(&admitted, 2, true).await
    }

    /// Read visible schedule facts, including the known outcome of the last
    /// runtime job. A graph grant is never inferred from the catalog grant.
    ///
    /// # Errors
    /// Stale owner, missing work catalog or unavailable schedule list.
    pub async fn schedules_v3(
        &self,
        request: NanoCloudFencedRequestV1,
    ) -> Answer<NanoCloudSchedulesAnswerV3> {
        let admitted = self.admit_work_catalog(&request.fence, "automation", 1)?;
        let graphs = self
            .admit_family(&request.fence, "automation", 2)
            .is_ok_and(|grant| grant.epoch == admitted.epoch);
        self.schedule_rows(&admitted, 3, graphs).await
    }

    async fn schedule_rows<T: DeserializeOwned>(
        &self,
        admitted: &Admitted,
        protocol: u8,
        graphs: bool,
    ) -> Answer<NanoCloudSchedulesAnswer<T>> {
        let mut url = self.url(&admitted.custody.workspace, &["catalog", "schedules"]);
        if protocol == 3 {
            url.set_query(Some("catalog=3"));
        }
        let mut body = self.get_json(Operation::Catalog, admitted, url).await?;
        let result = body
            .get_mut("schedules")
            .and_then(|rows| serde_json::from_value(rows.take()).ok())
            .ok_or_else(|| NanoCloudErrorV1::from(Code::UnsupportedServer))
            .map(|items| NanoCloudSchedulesAnswer {
                protocol,
                fence: admitted.fence.clone(),
                items,
                graph_schedules: if graphs {
                    body.get_mut("graphSchedules")
                        .and_then(|rows| graph_schedules(rows.take()))
                } else {
                    None
                },
            });
        self.deliver(admitted, result)
    }

    // The existing chat route is authoritative for id 0 and every continuation.
    // A separate route means an older server cannot silently select the default.
    pub(super) fn chat_url(
        &self,
        chat: &Admitted,
        agent_id: Option<i32>,
        session_id: Option<&str>,
        operation: &str,
    ) -> Answer<Url> {
        let workspace = &chat.custody.workspace;
        let Some(agent) = agent_id else {
            return Ok(self.url(workspace, &["chat", operation]));
        };
        if agent <= 0 || session_id.is_some() {
            return refuse(Code::Invalid);
        }
        let selection = self.admit_family(&chat.fence, "personas", 1)?;
        if selection.epoch != chat.epoch {
            return refuse(Code::StaleFence);
        }
        Ok(self.url(
            workspace,
            &["catalog", "agents", &agent.to_string(), "chat", operation],
        ))
    }

    /// Open a new cloud chat with an additional agent using the ordinary reader.
    ///
    /// # Errors
    /// As for the ordinary send, plus an invalid or unavailable selection.
    pub async fn send_agent(
        &self,
        request: NanoCloudSendAgentRequestV1<NanoCloudSendRequestV1>,
    ) -> Answer<NanoCloudSendAnswerV2> {
        self.send_to_v2(request.turn, Some(request.agent_id)).await
    }

    /// Same selection with admitted native file handles and the rich upload policy.
    ///
    /// # Errors
    /// As for rich send, plus an invalid or unavailable selection.
    pub async fn send_agent_rich(
        &self,
        request: NanoCloudSendAgentRequestV1<NanoCloudSendRichRequestV1>,
    ) -> Result<NanoCloudSendRichAnswerV1, NanoCloudRichErrorV1> {
        self.send_rich_to(request.turn, Some(request.agent_id))
            .await
    }
}
